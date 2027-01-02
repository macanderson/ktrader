package match

import (
	"context"
	"fmt"
	"slices"
	"sync"
	"time"
)

// Watch keeps the list fresh without an end. A twin has to be on the tape within a minute of its opening, so its row
// has to be written within OpenWithin of it, or before it. A whole run takes minutes, so Watch does two things:
//
//   - every WholeEvery it reads both venues' whole lists, those of Kalshi that are not open yet too. That alone brings
//     every window of a coin hours before it opens;
//   - every NewsEvery it asks both venues only for the markets that they made since NewsBack ago. That brings what
//     opens seconds after it was made, like the markets of a game.
//
// After each it pairs again by the rules and the stored answers (Input.Quick), over everything that is known, and writes
// the list when a row is another one. So a pair that is taken back, and a second twin that is found late, are on the
// list at once too.
//
// A list that fails takes nothing away: the last one stays, and it is asked for again after RetryAfter. Until each venue
// was read whole once nothing is written, because half a list would take back what the other half would prove.
type Watch struct {
	Source  Source
	Sealed  *SealedList
	Answers *Answers
	// Judge is asked about the candidates of each whole list, beside everything else. Nil asks nobody, and then no
	// candidate is looked for.
	Judge Judge
	// Before is the list that stands in match.jsonl.
	Before []Row
	// Write replaces the list. An error ends Run.
	Write func([]Row) error
	// Say tells what happened, in counts and never in words of a market.
	Say func(Beat)
	// Waits gets the candidates that nobody has answered, after each look for them. May be nil.
	Waits func([]Pair)

	polys   map[string]known[Poly]
	kalshis map[string]known[Kalshi]
	// When each venue's last whole list was begun. Zero: never.
	wholePoly, wholeKalshi time.Time
	// How many answers the last list knew.
	answers int
}

const (
	// OpenWithin is the spec's minute, less the 5 seconds until the recorder reads the list and what Polymarket takes
	// to send the first book.
	OpenWithin = 30 * time.Second
	// WholeEvery is measured from begin to begin.
	WholeEvery = 15 * time.Minute
	NewsEvery  = 10 * time.Second
	// NewsBack is more than either venue takes to show a market that it made.
	NewsBack = 15 * time.Minute
	// RetryAfter is the wait after a whole list that failed. It doubles while they fail, up to WholeEvery.
	RetryAfter = time.Minute
)

// Beat is what one step of Watch did.
type Beat struct {
	// Step is whole, news or answers.
	Step string
	At   time.Time
	// Took is the time from the first question to the written list.
	Took time.Duration
	// Polys and Kalshis are the markets that are known now.
	Polys, Kalshis int
	// Rows, Refuted: of the list as it stands. Written says whether it changed.
	Rows, Refuted int
	Written       bool
	// New tokens of this step, how many of them came more than OpenWithin after both markets were open, and the
	// longest time from the opening to the list. Zero for the first list ever.
	New, Late int
	Longest   time.Duration
	// Problem is why a list did not come. The step then goes on with the one before.
	Problem string
}

// known is a market and when it was last seen.
type known[T any] struct {
	market T
	seen   time.Time
}

// wholeLists is what one pass over both lists gave. A list that failed is nil and says why.
type wholeLists struct {
	began    time.Time
	polys    []Poly
	kalshis  []Kalshi
	problems []string
}

// Run goes on until ctx ends, or until the list cannot be written.
func (w *Watch) Run(ctx context.Context) error {
	if w.Sealed.empty() {
		return fmt.Errorf("the list of the series that are kept shut is missing (ReadSealed)")
	}
	if w.Source.Pace == nil {
		w.Source.Pace = &Pace{}
	}
	w.polys, w.kalshis = map[string]known[Poly]{}, map[string]known[Kalshi]{}
	ctx, stop := context.WithCancel(ctx)
	wholes, lists := make(chan wholeLists), make(chan Input, 1)
	var running sync.WaitGroup
	defer running.Wait()
	defer stop()
	running.Go(func() { w.readWhole(ctx, wholes) })
	if w.Judge != nil {
		running.Go(func() { w.judge(ctx, lists) })
	}
	news := time.NewTicker(NewsEvery)
	defer news.Stop()
	for {
		var err error
		select {
		case <-ctx.Done():
			return nil
		case list := <-wholes:
			if err = w.takeWhole(ctx, list); err == nil && w.Judge != nil && w.ready() {
				// The judge is asked about the newest list only. One that still works on the last gets the next.
				select {
				case lists <- w.input():
				default:
				}
			}
		case <-news.C:
			err = w.takeNews(ctx)
		}
		if err != nil {
			return err
		}
	}
}

// readWhole reads both lists again and again, beside each other.
func (w *Watch) readWhole(ctx context.Context, out chan<- wholeLists) {
	retry := RetryAfter
	for ctx.Err() == nil {
		list := wholeLists{began: time.Now()}
		var both sync.WaitGroup
		var polyErr, kalshiErr error
		both.Go(func() { list.polys, polyErr = w.Source.ListPoly(ctx) })
		both.Go(func() { list.kalshis, kalshiErr = w.Source.ListKalshi(ctx) })
		both.Wait()
		wait := WholeEvery - time.Since(list.began)
		for _, err := range []error{polyErr, kalshiErr} {
			if err != nil {
				list.problems = append(list.problems, err.Error())
				wait = min(wait, retry)
			}
		}
		// A venue that stays down must not have the other one's whole list read all the time.
		if retry = min(2*retry, WholeEvery); len(list.problems) == 0 {
			retry = RetryAfter
		}
		// A list with an error can hold the pages before it.
		if polyErr != nil {
			list.polys = nil
		}
		if kalshiErr != nil {
			list.kalshis = nil
		}
		select {
		case <-ctx.Done():
			return
		case out <- list:
		}
		if (Source{}).pause(ctx, max(wait, time.Second)) != nil {
			return
		}
	}
}

// judge looks for candidates in each whole list and asks about those without an answer. Each answer is stored, and
// the next news takes it up (takeNews).
func (w *Watch) judge(ctx context.Context, lists <-chan Input) {
	for {
		select {
		case <-ctx.Done():
			return
		case in := <-lists:
			in.Judge = w.Judge
			result, err := Run(ctx, in)
			if w.Waits != nil && ctx.Err() == nil {
				w.Waits(result.Waiting)
			}
			if err != nil && ctx.Err() == nil {
				w.Say(Beat{Step: "answers", At: time.Now(), Problem: err.Error()})
			}
		}
	}
}

func (w *Watch) ready() bool { return !w.wholePoly.IsZero() && !w.wholeKalshi.IsZero() }

// takeWhole replaces what is known by a whole list. What news brought after the list was begun stays: the page that
// would have had it may have been read before it was made.
func (w *Watch) takeWhole(ctx context.Context, list wholeLists) error {
	now := time.Now()
	if len(list.polys) > 0 {
		replace(w.polys, list.polys, func(p Poly) string { return p.ConditionID }, list.began)
		w.wholePoly = list.began
	}
	if len(list.kalshis) > 0 {
		replace(w.kalshis, list.kalshis, func(k Kalshi) string { return k.Ticker }, list.began)
		w.wholeKalshi = list.began
	}
	problems := list.problems
	if len(problems) == 0 && (len(list.polys) == 0 || len(list.kalshis) == 0) {
		problems = []string{"a venue's list came empty"}
	}
	return w.write(ctx, Beat{Step: "whole", At: now, Took: now.Sub(list.began), Problem: joined(problems)})
}

// takeNews asks both venues for what they made lately.
func (w *Watch) takeNews(ctx context.Context) error {
	if !w.ready() {
		return nil
	}
	now := time.Now()
	since := now.Add(-NewsBack)
	var polys []Poly
	var kalshis []Kalshi
	var polyErr, kalshiErr error
	var both sync.WaitGroup
	both.Go(func() { polys, polyErr = w.Source.NewPoly(ctx, since) })
	both.Go(func() {
		kalshis, kalshiErr = w.Source.NewKalshi(ctx, since, func(ticker string) bool { _, have := w.kalshis[ticker]; return have })
	})
	both.Wait()
	if ctx.Err() != nil {
		return nil
	}
	var problems []string
	for _, err := range []error{polyErr, kalshiErr} {
		if err != nil {
			problems = append(problems, err.Error())
		}
	}
	// What came before an error is as good as the rest: news only add.
	fresh := len(kalshis) > 0
	for _, p := range polys {
		_, had := w.polys[p.ConditionID]
		fresh = fresh || !had
		if !had {
			w.polys[p.ConditionID] = known[Poly]{p, now}
		}
	}
	for _, k := range kalshis {
		w.kalshis[k.Ticker] = known[Kalshi]{k, now}
	}
	beat := Beat{Step: "news", At: now, Problem: joined(problems)}
	if !fresh && w.Answers.Len() == w.answers {
		beat.Polys, beat.Kalshis = len(w.polys), len(w.kalshis)
		beat.Rows = len(Twins(w.Before))
		beat.Refuted = len(w.Before) - beat.Rows
		beat.Took = time.Since(now)
		w.Say(beat)
		return nil
	}
	return w.write(ctx, beat)
}

// input is everything that is known, in an order that is always the same.
func (w *Watch) input() Input {
	in := Input{Sealed: w.Sealed, Answers: w.Answers, Before: w.Before}
	for _, id := range sortedKeys(w.polys) {
		in.Polys = append(in.Polys, w.polys[id].market)
	}
	for _, ticker := range sortedKeys(w.kalshis) {
		in.Kalshis = append(in.Kalshis, w.kalshis[ticker].market)
	}
	return in
}

// write pairs what is known and replaces the list when a row is another one.
func (w *Watch) write(ctx context.Context, beat Beat) error {
	beat.Polys, beat.Kalshis = len(w.polys), len(w.kalshis)
	defer func() { w.Say(beat) }()
	if !w.ready() {
		return nil
	}
	w.answers = w.Answers.Len()
	in := w.input()
	in.Quick = true
	result, err := Run(ctx, in)
	if ctx.Err() != nil {
		return nil
	}
	if err != nil {
		return err
	}
	rows := append(slices.Clone(result.Rows), result.Refuted...)
	beat.Rows, beat.Refuted = len(result.Rows), len(result.Refuted)
	if beat.Written = w.Before == nil || !slices.Equal(rows, w.Before); beat.Written {
		if err := w.Write(rows); err != nil {
			return err
		}
	}
	done := time.Now()
	if len(w.Before) > 0 {
		fresh, late, longest := Late(w.Before, result.Rows, done.UnixMilli(), OpenWithin.Milliseconds())
		beat.New, beat.Late, beat.Longest = fresh, late, time.Duration(longest)*time.Millisecond
	}
	began := beat.At.Add(-beat.Took)
	beat.Took = done.Sub(began)
	w.Before = rows
	return nil
}

func replace[T any](have map[string]known[T], list []T, key func(T) string, began time.Time) {
	for id, one := range have {
		if one.seen.Before(began) {
			delete(have, id)
		}
	}
	for _, one := range list {
		have[key(one)] = known[T]{one, began}
	}
}

func sortedKeys[T any](all map[string]T) []string {
	keys := make([]string, 0, len(all))
	for key := range all {
		keys = append(keys, key)
	}
	slices.Sort(keys)
	return keys
}

func joined(problems []string) string {
	text := ""
	for i, problem := range problems {
		if i > 0 {
			text += "; "
		}
		text += problem
	}
	return text
}
