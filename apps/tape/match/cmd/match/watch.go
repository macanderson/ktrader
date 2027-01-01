package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/macanderson/ktrader/apps/tape/match"
)

// `match watch` is the matcher as a service: match.Watch with a folder. It writes match.jsonl, waiting.jsonl when there
// is a judge, and state.json, by which `match health` says whether it is well. The state holds counts and times only.

// state is what stands in state.json.
type state struct {
	Started time.Time `json:"started"`
	// Whole and News are when the last whole list of both venues and the last news came without a problem.
	Whole time.Time `json:"whole"`
	News  time.Time `json:"news"`
	// Written is when match.jsonl last changed.
	Written time.Time `json:"written"`
	// Polys, Kalshis: markets that are known. Rows, Refuted: of match.jsonl.
	Polys   int `json:"polys"`
	Kalshis int `json:"kalshis"`
	Rows    int `json:"rows"`
	Refuted int `json:"refuted"`
	// New tokens since the start, without those of the first list: what opened while nothing ran is no measure. Late of
	// them came more than match.OpenWithin after both markets were open, the last one how late and when.
	New       int       `json:"new"`
	Late      int       `json:"late"`
	LongestMs int64     `json:"longest_ms"`
	LateAt    time.Time `json:"late_at"`
	Problem   string    `json:"problem"`
}

const (
	// A whole list takes two minutes, and one that fails is asked for again. The news take seconds, and a minute or two
	// behind refusals.
	wholeIsOld = 3 * match.WholeEvery
	newsAreOld = 5 * time.Minute
)

// take adds one step. first: nothing was listed since the start.
func (s *state) take(b match.Beat) {
	first := s.Whole.IsZero() && s.Written.IsZero() && s.Rows == 0
	if b.Problem != "" {
		s.Problem = b.At.UTC().Format(time.RFC3339) + " " + b.Problem
	} else if b.Step == "whole" {
		s.Whole, s.News, s.Problem = b.At, b.At, ""
	} else if b.Step == "news" {
		s.News = b.At
	}
	if b.Step == "answers" {
		return
	}
	s.Polys, s.Kalshis, s.Rows, s.Refuted = b.Polys, b.Kalshis, b.Rows, b.Refuted
	if b.Written {
		s.Written = b.At
	}
	if first {
		return
	}
	s.New += b.New
	s.Late += b.Late
	if b.New > 0 {
		s.LongestMs = max(s.LongestMs, b.Longest.Milliseconds())
	}
	if b.Late > 0 {
		s.LateAt = b.At
	}
}

func (s state) problems(now time.Time) (all []string) {
	since := func(at time.Time) time.Time {
		if at.Before(s.Started) {
			return s.Started
		}
		return at
	}
	if old := now.Sub(since(s.Whole)); old > wholeIsOld {
		all = append(all, fmt.Sprintf("no whole list of both venues came for %d minutes", int(old.Minutes())))
	}
	// Without a first whole list there are no news.
	if old := now.Sub(since(s.News)); !s.Whole.IsZero() && old > newsAreOld || s.Whole.IsZero() && old > wholeIsOld {
		all = append(all, fmt.Sprintf("no news of both venues came for %d minutes", int(old.Minutes())))
	}
	if !s.Whole.IsZero() && s.Rows == 0 {
		all = append(all, "no market has a twin")
	}
	if len(all) > 0 && s.Problem != "" {
		all = append(all, s.Problem)
	}
	return all
}

func (s state) String() string {
	return fmt.Sprintf("rows=%d taken_back=%d polymarket=%d kalshi=%d new=%d late=%d longest=%ds", s.Rows, s.Refuted, s.Polys, s.Kalshis, s.New, s.Late, s.LongestMs/1000)
}

func watch(ctx context.Context, args []string) error {
	flags := flag.NewFlagSet("watch", flag.ExitOnError)
	dir := flags.String("dir", "", "folder for the list, the stored answers and the state. Keep it over a restart")
	sealedFile := flags.String("sealed", os.Getenv("MATCH_SEALED"), sealedHelp)
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *dir == "" {
		return fmt.Errorf("Name the folder: -dir <folder>.")
	}
	sealed, err := match.ReadSealed(*sealedFile)
	if err != nil {
		return err
	}
	return keep(ctx, *dir, &match.Watch{Sealed: sealed})
}

// keep joins w with its folder and runs it.
func keep(ctx context.Context, dir string, w *match.Watch) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	list := filepath.Join(dir, "match.jsonl")
	w.Before = lastList(list)
	answers, err := openAnswers(dir)
	if err != nil {
		return err
	}
	w.Answers = answers
	if w.Judge, err = judgeOf(w.Sealed); err != nil {
		return err
	}
	w.Write = func(rows []match.Row) error { return match.WriteJSONL(list, rows) }
	w.Waits = func(pairs []match.Pair) {
		if err := writeWaiting(dir, pairs, w.Sealed); err != nil {
			fmt.Println(err)
		}
	}
	// Two goroutines tell: the lists, and the judge. One at a time writes the state.
	says := make(chan match.Beat, 16)
	done := make(chan struct{})
	now := state{Started: time.Now()}
	save := func() {
		if err := match.WriteJSONL(filepath.Join(dir, "state.json"), []state{now}); err != nil {
			fmt.Println(err)
		}
	}
	save()
	go func() {
		defer close(done)
		for b := range says {
			now.take(b)
			save()
			if b.Written || b.Step != "news" || b.Problem != "" {
				fmt.Printf("%s in %ds: changed=%t %s %s\n", b.Step, int(b.Took.Seconds()), b.Written, now, b.Problem)
			}
		}
	}()
	w.Say = func(b match.Beat) { says <- b }
	err = w.Run(ctx)
	close(says)
	<-done
	return err
}

// health says whether `match watch` on this folder is well. Exit 1 and the reasons when it is not.
func health(args []string) error {
	flags := flag.NewFlagSet("health", flag.ExitOnError)
	dir := flags.String("dir", "", "the folder of match watch")
	if err := flags.Parse(args); err != nil {
		return err
	}
	all, err := match.ReadJSONL[state](filepath.Join(*dir, "state.json"))
	if err != nil {
		return fmt.Errorf("match watch has written no state: %w", err)
	}
	if len(all) != 1 {
		return fmt.Errorf("state.json holds %d states and not one", len(all))
	}
	if problems := all[0].problems(time.Now()); len(problems) > 0 {
		return fmt.Errorf("%s", strings.Join(problems, "\n"))
	}
	fmt.Println("ok", all[0])
	return nil
}
