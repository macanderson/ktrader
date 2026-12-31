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
// so no row here can hold a price of a sealed market. It places no order.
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
	// Start is zero where Polymarket names none.
	Start time.Time
	End   time.Time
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
	// FromTS and ToTS are milliseconds since 1970: while both markets are open.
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

var rules = []rule{updown, level, game, temp}

// Input is one run's material.
type Input struct {
	Polys   []Poly
	Kalshis []Kalshi
	// Answers holds what a judge said before. Nil keeps nothing.
	Answers *Answers
	// Judge is asked about candidates that have no answer yet. Nil asks nobody: they come back in Result.Waiting.
	Judge Judge
}

// Result is what one run found.
type Result struct {
	Rows []Row
	// Blocked counts Polymarket markets that never.go kept out.
	Blocked int
	// Failed counts candidates on which the judge gave an error or an answer that Verdict.Valid refuses.
	// They are in Waiting and are asked again in the next run.
	Failed int
	// Waiting are candidates that nobody has judged yet.
	Waiting []Pair
	// Asked counts the questions this run put to the judge.
	Asked int
}

// judgeGivesUpAfter failures in a row end a run: the provider is down or the key is wrong, and the rest would fail too.
const judgeGivesUpAfter = 5

// Run finds every twin. The same input gives the same rows in the same order.
func Run(ctx context.Context, in Input) (Result, error) {
	var out Result
	polys := make([]Poly, 0, len(in.Polys))
	for _, p := range in.Polys {
		if _, blocked := BlockedPoly(p); blocked {
			out.Blocked++
			continue
		}
		polys = append(polys, p)
	}
	kalshis := make([]Kalshi, 0, len(in.Kalshis))
	for _, k := range in.Kalshis {
		if _, blocked := BlockedKalshi(k); !blocked {
			kalshis = append(kalshis, k)
		}
	}

	rows, rest := byRules(polys, kalshis)
	out.Rows = rows

	failedInARow := 0
	for _, pair := range Candidates(rest, kalshis) {
		if err := ctx.Err(); err != nil {
			sortRows(out.Rows)
			return out, err
		}
		verdict, known := in.Answers.Get(pair)
		if !known {
			if in.Judge == nil {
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
				out.Failed++
				if failedInARow++; failedInARow >= judgeGivesUpAfter {
					sortRows(out.Rows)
					return out, fmt.Errorf("the judge failed %d times in a row, the last time on %s: %w", failedInARow, pair.Key(), err)
				}
				continue
			}
			failedInARow = 0
			out.Asked++
			if err := in.Answers.Put(pair, verdict); err != nil {
				sortRows(out.Rows)
				return out, err
			}
		}
		out.Rows = append(out.Rows, verdict.rows(pair)...)
	}
	sortRows(out.Rows)
	return out, nil
}

// byRules returns the rows of every family rule, and the Polymarket markets that no rule claimed.
// A market that a rule knows as its own never goes to the judge, also when Kalshi has no twin for it:
// thousands of five-minute windows are not a question for a model.
func byRules(polys []Poly, kalshis []Kalshi) (rows []Row, rest []Poly) {
	claimed := make([]bool, len(polys))
	for _, r := range rules {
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
					row := rowOf(p, k, s, r.kind, r.differs(p, k), why, "rule:"+r.family, r.family)
					found = append(found, row)
					twins[row.AssetID]++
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

func rowOf(p Poly, k Kalshi, s side, kind Kind, differs, why, by, family string) Row {
	from, to := k.Open, k.Close
	if p.Start.After(from) {
		from = p.Start
	}
	if !p.End.IsZero() && p.End.Before(to) {
		to = p.End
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
	}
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

// AssetIDs are the Polymarket tokens of the rows, each once, sorted: what the recorder of Polymarket subscribes to.
func AssetIDs(rows []Row) []string {
	seen := map[string]bool{}
	var ids []string
	for _, r := range rows {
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
