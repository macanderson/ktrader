package match

import (
	"fmt"
	"math/rand/v2"
	"sort"
	"strings"
)

// The proof of the rules: a sample over all families that a second agent checks, and the share of Kalshi's
// traded volume that has a twin. The spec's "Done when" for this package is Tally.Problems.

const (
	// SampleSize is how many pairs the second agent checks.
	SampleSize = 300
	// sameMustHold is the least share of `same` pairs, in hundredths, that the second agent has to confirm.
	sameMustHold = 98
)

// Drawn is one pair of the sample with the words of both markets, so that it can be checked without the lists.
// It holds no price.
type Drawn struct {
	Row               Row      `json:"row"`
	PolyEvent         string   `json:"poly_event"`
	PolyQuestion      string   `json:"poly_question"`
	PolyOutcomes      []string `json:"poly_outcomes"`
	PolyDescription   string   `json:"poly_description"`
	PolyTags          []string `json:"poly_tags"`
	KalshiEvent       string   `json:"kalshi_event"`
	KalshiTitle       string   `json:"kalshi_title"`
	KalshiYesSubTitle string   `json:"kalshi_yes_sub_title"`
	KalshiRules       string   `json:"kalshi_rules"`
}

// Sample draws up to n pairs, in turn from each family, so that no family crowds the others out. A pair is a
// Polymarket market and a Kalshi market: of its rows the one for YES is drawn. The seed makes the draw repeatable.
func Sample(rows []Row, n int, seed uint64) []Row {
	byFamily := map[string][]Row{}
	seen := map[string]int{}
	for _, r := range rows {
		key := r.Family + "|" + r.ConditionID + "|" + r.KalshiTicker
		if at, ok := seen[key]; ok {
			if r.KalshiSide == "yes" {
				byFamily[r.Family][at] = r
			}
			continue
		}
		seen[key] = len(byFamily[r.Family])
		byFamily[r.Family] = append(byFamily[r.Family], r)
	}
	for i, family := range Families {
		pairs := byFamily[family]
		rand.New(rand.NewPCG(seed, uint64(i))).Shuffle(len(pairs), func(a, b int) { pairs[a], pairs[b] = pairs[b], pairs[a] })
	}
	var drawn []Row
	for round := 0; len(drawn) < n; round++ {
		took := false
		for _, family := range Families {
			if round < len(byFamily[family]) && len(drawn) < n {
				drawn = append(drawn, byFamily[family][round])
				took = true
			}
		}
		if !took {
			break
		}
	}
	return drawn
}

// Describe adds the words of both markets to the drawn rows.
func Describe(drawn []Row, polys []Poly, kalshis []Kalshi) []Drawn {
	poly := map[string]Poly{}
	for _, p := range polys {
		poly[p.ConditionID] = p
	}
	kalshi := map[string]Kalshi{}
	for _, k := range kalshis {
		kalshi[k.Ticker] = k
	}
	out := make([]Drawn, 0, len(drawn))
	for _, r := range drawn {
		p, k := poly[r.ConditionID], kalshi[r.KalshiTicker]
		out = append(out, Drawn{
			Row: r, PolyEvent: p.EventTitle, PolyQuestion: p.Question, PolyOutcomes: p.Outcomes, PolyDescription: p.Description, PolyTags: p.Tags,
			KalshiEvent: k.EventTitle, KalshiTitle: k.Title, KalshiYesSubTitle: k.YesSubTitle, KalshiRules: k.Rules,
		})
	}
	return out
}

// Checked is the second agent's answer to one drawn pair.
type Checked struct {
	ConditionID  string `json:"condition_id"`
	KalshiTicker string `json:"kalshi_ticker"`
	// Holds: the token wins exactly when the named side wins on Kalshi, and for `near` Differs names what differs.
	Holds bool `json:"holds"`
	// Blocked: the pair is about a topic of never.go.
	Blocked bool   `json:"blocked"`
	Note    string `json:"note"`
	// By names the checker. It may not be the agent that wrote the rules.
	By string `json:"by"`
}

// Tally counts a checked sample.
type Tally struct {
	Pairs     int
	Unchecked int
	Blocked   int
	Same      int
	SameHold  int
	Near      int
	NearHold  int
	// Families counts the drawn pairs of each family.
	Families map[string]int
}

// Score counts what the second agent found.
func Score(sample []Row, checks []Checked) Tally {
	answer := map[string]Checked{}
	for _, c := range checks {
		answer[c.ConditionID+"|"+c.KalshiTicker] = c
	}
	t := Tally{Families: map[string]int{}}
	for _, r := range sample {
		t.Pairs++
		t.Families[r.Family]++
		c, ok := answer[r.ConditionID+"|"+r.KalshiTicker]
		if !ok {
			t.Unchecked++
			continue
		}
		if c.Blocked {
			t.Blocked++
		}
		switch r.Kind {
		case Same:
			t.Same++
			if c.Holds {
				t.SameHold++
			}
		case Near:
			t.Near++
			if c.Holds {
				t.NearHold++
			}
		}
	}
	return t
}

// Problems lists what keeps the sample from proving the rules. Empty means the proof holds.
// A family is missing only when the rows have it and the sample does not: `have` are the families of all rows.
func (t Tally) Problems(want int, have []string) []string {
	var problems []string
	if t.Pairs < want {
		problems = append(problems, fmt.Sprintf("The sample has %d pairs, not %d. Draw it again once more markets are matched.", t.Pairs, want))
	}
	var missing []string
	for _, family := range have {
		if t.Families[family] == 0 {
			missing = append(missing, family)
		}
	}
	sort.Strings(missing)
	if len(missing) > 0 {
		problems = append(problems, "No pair was drawn from: "+strings.Join(missing, ", ")+".")
	}
	if t.Unchecked > 0 {
		problems = append(problems, fmt.Sprintf("%d pairs have no answer from the second agent.", t.Unchecked))
	}
	if t.Blocked > 0 {
		problems = append(problems, fmt.Sprintf("%d pairs are about a blocked topic. Add the word or the tag to never.go.", t.Blocked))
	}
	if t.SameHold*100 < t.Same*sameMustHold {
		problems = append(problems, fmt.Sprintf("Only %d of %d `same` pairs hold, under %d%%. Fix the rule that the notes name, or make it `near`.", t.SameHold, t.Same, sameMustHold))
	}
	return problems
}

// Share is how much of Kalshi's traded volume has a twin on Polymarket, in hundredths of a contract.
type Share struct {
	Markets     int
	TwinMarkets int
	All         int64
	Twin        int64
}

// BasisPoints is Twin of All in hundredths of a percent.
func (s Share) BasisPoints() int64 {
	if s.All == 0 {
		return 0
	}
	return s.Twin * 10000 / s.All
}

// VolumeShare adds up the volume of the listed markets and of those that a row names. `volume` picks the count,
// like Kalshi.Volume24h. Markets for which leftOut holds are not counted on either side: a plan can keep their
// numbers shut.
func VolumeShare(kalshis []Kalshi, rows []Row, volume func(Kalshi) string, leftOut func(Kalshi) bool) Share {
	twin := map[string]bool{}
	for _, r := range rows {
		twin[r.KalshiTicker] = true
	}
	var s Share
	for _, k := range kalshis {
		if leftOut != nil && leftOut(k) {
			continue
		}
		n, _ := hundredths(volume(k))
		s.Markets++
		s.All += n
		if twin[k.Ticker] {
			s.TwinMarkets++
			s.Twin += n
		}
	}
	return s
}
