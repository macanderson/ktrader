// Package match says which Polymarket markets have a twin on Kalshi.
//
// Three steps, in this order (`README.md` has the map of the files):
//
//  1. never.go keeps violent and offensive topics out, on both sides, before anything else.
//  2. The family rules (updown.go, level.go, game.go, temp.go) pair what needs no judgement.
//  3. candidates.go proposes pairs for the rest, and a Judge says `same`, `near` or `no`.
//     Each answer is stored (answers.go) and never asked for twice.
//
// The package reads names, rules and times of markets and nothing else: no price is decoded,
// so no row here can hold a price of a market that is kept shut (sealed.go). It places no order.
package match

import (
	"context"
	"fmt"
	"sort"
	"time"
)

// Kind is how close a twin is.
type Kind string

const (
	// Same: both markets are decided by the same fact.
	Same Kind = "same"
	// Near: the same question, decided by another source, index or station. Row.Differs says how.
	Near Kind = "near"
)

// Poly is one market of Polymarket with what its event says about it.
type Poly struct {
	EventSlug  string
	EventTitle string
	// Tags are the slugs of the event's tags.
	Tags []string

	ConditionID    string
	Slug           string
	Question       string
	Description    string
	GroupItemTitle string
	// Outcomes and Assets have the same order: Assets[i] is the token of Outcomes[i].
	Outcomes []string
	Assets   []string
	// Opened is since when Polymarket takes orders on the market (`startDate`). Zero where it names none.
	Opened time.Time
	// Start is the start of what the market is about (`eventStartTime`): a window, a day. Zero where Polymarket names none.
	Start time.Time
	// End is Polymarket's `endDate`: the end of a window, but the planned start of a game and noon of a
	// temperature's day. Trading does not stop there, so no row ends there (`span`).
	End time.Time
	// SportsType is Polymarket's `sportsMarketType`: moneyline, spreads, totals and many more.
	SportsType string
	// Line is the spread or the total as Polymarket writes it, like "-4.5". Empty without one.
	Line string
}

// Kalshi is one market of Kalshi with what its event says about it.
type Kalshi struct {
	Ticker        string
	EventTicker   string
	Category      string
	EventTitle    string
	EventSubTitle string
	// Competition and Scope are the event's `product_metadata`: the league, and Game, Spread or Total.
	Competition string
	Scope       string

	Title       string
	YesSubTitle string
	Rules       string
	// StrikeType is greater, greater_or_equal, less, less_or_equal, between, structured or custom.
	StrikeType string
	// Floor and Cap are the strikes as Kalshi writes them, like "20999.99". Empty without one.
	Floor string
	Cap   string
	// City is `custom_strike.City` of a weather market.
	City  string
	Open  time.Time
	Close time.Time
	// Volume and Volume24h count contracts, as Kalshi writes them ("793.50"). They are no prices.
	Volume    string
	Volume24h string
}

// Row is one line of the table `match`: this Polymarket token says what this side of this Kalshi market says.
// The first nine fields are the table's columns. The last three have no column and land in its `extra`.
type Row struct {
	ConditionID  string `json:"condition_id"`
	AssetID      string `json:"asset_id"`
	KalshiTicker string `json:"kalshi_ticker"`
	Kind         Kind   `json:"kind"`
	// Differs is one sentence on what can make the two end differently. Never empty for `near`.
	Differs string `json:"differs"`
	// Why names what both markets say, so a reader can check the pair without the lists.
	Why string `json:"why"`
	// CheckedBy is `rule:<family>` or `model:<name>`.
	CheckedBy string `json:"checked_by"`
	// FromTS and ToTS are milliseconds since 1970: the time in which both markets can be open, and never less (`span`).
	FromTS int64 `json:"from_ts"`
	ToTS   int64 `json:"to_ts"`

	// KalshiSide is `yes` when the token wins with YES on Kalshi, `no` when it wins with NO.
	KalshiSide string `json:"kalshi_side"`
	// Family is updown, level, game, temp or model.
	Family string `json:"family"`
	// Outcome is Polymarket's name of the token, like "Up".
	Outcome string `json:"outcome"`
}

// Families lists every value of Row.Family, in the order a sample is drawn.
var Families = []string{"updown", "level", "game", "temp", "model"}

// side says that a Polymarket outcome wins exactly when one side of a Kalshi market wins.
type side struct {
	outcome int
	yes     bool
}

// rule pairs the markets of one family. Both sides name a bucket, and only markets of one bucket are compared.
type rule struct {
	family string
	kind   Kind
	kalshi func(Kalshi) (bucket string, ok bool)
	poly   func(Poly) (bucket string, ok bool)
	// pair returns nothing when the two do not say the same.
	pair func(Poly, Kalshi) (sides []side, why string)
	// differs is the sentence for Row.Differs.
	differs func(Poly, Kalshi) string
}

// rulesFor are the family rules in their order. The game rule is made for each run: it has to know every team
// that either venue lists (`teamsOf` in game.go).
func rulesFor(polys []Poly, kalshis []Kalshi) []rule {
	return []rule{updown, level, gameRule(teamsOf(polys, kalshis)), temp}
}

// Input is one run's material.
type Input struct {
	Polys   []Poly
	Kalshis []Kalshi
	// Sealed are the series that are kept shut. Run refuses to work without the list.
	Sealed *SealedList
	// Answers holds what a judge said before. Nil keeps nothing.
	Answers *Answers
	// Judge is asked about candidates that have no answer yet. Nil asks nobody: they come back in Result.Waiting.
	Judge Judge
	// Before is the last run's match.jsonl. Nil for a first run: then nothing can be taken back.
	Before []Row
	// Quick looks for no candidates, which takes most of a run's time, and asks no judge. Of the pairs that are no
	// rule's it takes those that have a stored answer, so the rows are as whole as those of any run.
	Quick bool
}

// Result is what one run found.
type Result struct {
	// Rows is the whole list as far as it is known, also when Run returns an error: every row of a rule and
	// of every stored answer. `match run` writes it as the whole list, so it may never be a part of one.
	Rows []Row
	// Refuted are rows of kind `no`: pairs of Input.Before that the matcher takes back (refuted.go). They are no
	// twins and stand in match.jsonl behind Rows, for the recorder and the lake.
	Refuted []Row
	// Blocked counts Polymarket markets that never.go kept out.
	Blocked int
	// Failed counts candidates on which the judge gave an error or an answer that Verdict.Valid refuses.
	// They are in Waiting and are asked again in the next run.
	Failed int
	// Undecided counts the Polymarket tokens that a judge gave several twins, with no row for any of them (`oneTwin`).
	Undecided int
	// Waiting are candidates that nobody has judged yet.
	Waiting []Pair
	// Asked counts the questions this run put to the judge.
	Asked int
}

// judgeGivesUpAfter failures in a row end the asking: the provider is down or the key is wrong, and the rest would fail too.
const judgeGivesUpAfter = 5

// Run finds every twin. The same input gives the same rows in the same order.
//
// Without the list of the series that are kept shut it finds nothing and says so. Any other error means that not every candidate could be asked: the judge failed judgeGivesUpAfter times in a row, the
// run was told to stop, or an answer could not be stored. The asking ends there and nothing else does: the
// candidates behind that point still get the rows of their stored answers, and the others wait.
func Run(ctx context.Context, in Input) (Result, error) {
	var out Result
	if in.Sealed.empty() {
		return out, fmt.Errorf("the list of the series that are kept shut is missing (ReadSealed)")
	}
	polys := make([]Poly, 0, len(in.Polys))
	for _, p := range in.Polys {
		if _, blocked := BlockedPoly(p); blocked {
			out.Blocked++
			continue
		}
		polys = append(polys, p)
	}
	kalshis := make([]Kalshi, 0, len(in.Kalshis))
	// asked are the Kalshi markets that a judge may be asked about: the words of one that is kept shut go to nobody (sealed.go).
	asked := make([]Kalshi, 0, len(in.Kalshis))
	for _, k := range in.Kalshis {
		if _, blocked := BlockedKalshi(k); blocked {
			continue
		}
		kalshis = append(kalshis, k)
		if !in.Sealed.Has(k.Ticker) {
			asked = append(asked, k)
		}
	}

	rows, rest := byRules(polys, kalshis)
	out.Rows = rows

	var judged []Row
	var stopped error
	failedInARow := 0
	pairs := Candidates
	if in.Quick {
		pairs, in.Judge = in.Answers.pairs, nil
	}
	for _, pair := range pairs(rest, asked) {
		verdict, known := in.Answers.Get(pair)
		if !known {
			if stopped == nil {
				stopped = ctx.Err()
			}
			if in.Judge == nil || stopped != nil {
				out.Waiting = append(out.Waiting, pair)
				continue
			}
			var err error
			if verdict, err = in.Judge.Judge(ctx, pair); err == nil {
				// A wrong answer is not stored: stored once, it would never be asked for again.
				err = verdict.Valid(len(pair.Poly.Outcomes))
			}
			if err != nil {
				// One pair that the judge cannot answer must not hold up the others on every run. It waits.
				out.Waiting = append(out.Waiting, pair)
				if stopped = ctx.Err(); stopped != nil {
					continue
				}
				out.Failed++
				if failedInARow++; failedInARow >= judgeGivesUpAfter {
					stopped = fmt.Errorf("the judge failed %d times in a row, the last time on %s: %w", failedInARow, pair.Key(), err)
				}
				continue
			}
			failedInARow = 0
			out.Asked++
			// An answer that could not be stored still counts in this run. Nobody is asked after it: each
			// further answer would be paid for again in the next run.
			stopped = in.Answers.Put(pair, verdict)
		}
		judged = append(judged, verdict.rows(pair)...)
	}
	known := decided{rest: map[string]bool{}, waiting: map[string]bool{}, judged: map[string]bool{}}
	for _, p := range rest {
		known.rest[p.ConditionID] = true
	}
	for _, pair := range out.Waiting {
		known.waiting[pair.Key()] = true
	}
	for _, r := range judged {
		known.judged[r.AssetID+"|"+r.KalshiTicker] = true
	}
	judged, out.Undecided = oneTwin(judged)
	out.Rows = append(out.Rows, judged...)
	sortRows(out.Rows)
	out.Refuted = refuted(in.Before, out.Rows, in, known)
	return out, stopped
}

// byRules returns the rows of every family rule, and the Polymarket markets that no rule claimed.
// A market that a rule knows as its own never goes to the judge, also when Kalshi has no twin for it:
// thousands of five-minute windows are not a question for a model.
func byRules(polys []Poly, kalshis []Kalshi) (rows []Row, rest []Poly) {
	claimed := make([]bool, len(polys))
	for _, r := range rulesFor(polys, kalshis) {
		buckets := map[string][]int{}
		for i, k := range kalshis {
			if bucket, ok := r.kalshi(k); ok {
				buckets[bucket] = append(buckets[bucket], i)
			}
		}
		for i, p := range polys {
			if claimed[i] {
				continue
			}
			bucket, ok := r.poly(p)
			if !ok {
				continue
			}
			claimed[i] = true
			var found []Row
			twins := map[string]int{}
			for _, at := range buckets[bucket] {
				k := kalshis[at]
				sides, why := r.pair(p, k)
				for _, s := range sides {
					if row, ok := rowOf(p, k, s, r.kind, r.differs(p, k), why, "rule:"+r.family, r.family); ok {
						found = append(found, row)
						twins[row.AssetID]++
					}
				}
			}
			// A token has one twin. Two mean that the rule cannot tell two Kalshi markets apart, like the two
			// games of a doubleheader, and a guess is worse than no row.
			for _, row := range found {
				if twins[row.AssetID] == 1 {
					rows = append(rows, row)
				}
			}
		}
	}
	for i, p := range polys {
		if !claimed[i] {
			rest = append(rest, p)
		}
	}
	return rows, rest
}

// oneTwin keeps one twin for each token, as byRules does. A judge sees one pair at a time, so it can find several
// Kalshi markets for one token, and a join over the list would count that token's prices once for each. If
// exactly one of them is `same`, that is the twin and the `near` ones go. Otherwise it is a guess, and a guess is
// worse than no row. undecided counts the tokens that are left without one.
//
// A candidate that still waits is no twin yet: a row can go when its answer comes, and the list is whole anew on
// every run.
func oneTwin(rows []Row) (kept []Row, undecided int) {
	type count struct{ all, same int }
	twins := map[string]count{}
	for _, row := range rows {
		c := twins[row.AssetID]
		c.all++
		if row.Kind == Same {
			c.same++
		}
		twins[row.AssetID] = c
	}
	for _, row := range rows {
		if c := twins[row.AssetID]; c.all == 1 || (c.same == 1 && row.Kind == Same) {
			kept = append(kept, row)
		}
	}
	for _, c := range twins {
		if c.all > 1 && c.same != 1 {
			undecided++
		}
	}
	return kept, undecided
}

// span is the time in which a pair can be open on both venues: from the later open to Kalshi's planned close.
//
// Polymarket names no moment at which its market stops trading. Its `endDate` is the planned start of a game and
// noon of a temperature's day, and both trade on until the result is in. So no row ends at `endDate`: a span
// that is too long costs nothing, one that is too short cuts a game out of every join. Either market can end
// before `to`, by its result, and each venue says so in its own stream.
//
// ok is false when Polymarket's market opened after Kalshi's closes: the two are never open together.
func span(p Poly, k Kalshi) (from, to time.Time, ok bool) {
	from, to = k.Open, k.Close
	if p.Opened.After(from) {
		from = p.Opened
	}
	return from, to, !from.After(to)
}

// rowOf makes the row of one token. ok is false when the two markets are never open together (`span`).
func rowOf(p Poly, k Kalshi, s side, kind Kind, differs, why, by, family string) (row Row, ok bool) {
	from, to, ok := span(p, k)
	if !ok {
		return Row{}, false
	}
	kalshiSide := "no"
	if s.yes {
		kalshiSide = "yes"
	}
	return Row{
		ConditionID:  p.ConditionID,
		AssetID:      p.Assets[s.outcome],
		KalshiTicker: k.Ticker,
		Kind:         kind,
		Differs:      differs,
		Why:          why,
		CheckedBy:    by,
		FromTS:       from.UnixMilli(),
		ToTS:         to.UnixMilli(),
		KalshiSide:   kalshiSide,
		Family:       family,
		Outcome:      p.Outcomes[s.outcome],
	}, true
}

func sortRows(rows []Row) {
	sort.SliceStable(rows, func(a, b int) bool {
		x, y := rows[a], rows[b]
		if x.KalshiTicker != y.KalshiTicker {
			return x.KalshiTicker < y.KalshiTicker
		}
		if x.ConditionID != y.ConditionID {
			return x.ConditionID < y.ConditionID
		}
		return x.AssetID < y.AssetID
	})
}

// AssetIDs are the Polymarket tokens of the twins among the rows, each once, sorted: what the recorder of Polymarket subscribes to.
func AssetIDs(rows []Row) []string {
	seen := map[string]bool{}
	var ids []string
	for _, r := range Twins(rows) {
		if !seen[r.AssetID] {
			seen[r.AssetID] = true
			ids = append(ids, r.AssetID)
		}
	}
	sort.Strings(ids)
	return ids
}

// binary reports whether the outcomes are Yes and No, in that order.
func binary(p Poly) bool {
	return len(p.Outcomes) == 2 && len(p.Assets) == 2 && p.Outcomes[0] == "Yes" && p.Outcomes[1] == "No"
}

// yesNo pairs Yes with YES and No with NO.
var yesNo = []side{{outcome: 0, yes: true}, {outcome: 1, yes: false}}
