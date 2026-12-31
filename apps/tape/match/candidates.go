package match

import (
	"sort"
	"time"
)

// Candidates: for what no family rule knows, pairs that close within three days of each other and use similar
// words. A candidate is a question for the judge and nothing more: no row comes from likeness alone.

const (
	// closeWithin is the spec's "same close date within 3 days".
	closeWithin = 3 * 24 * time.Hour
	// alike is the least share of words two markets must have in common, in hundredths.
	// At 50 a pair like "Quillco IPO in 2027?" and "Will Quillco IPO before 2028?" is asked about.
	alike = 50
	// perMarket is how many Kalshi markets are proposed for one Polymarket market: the most alike.
	perMarket = 3
)

// Pair is one question for the judge.
type Pair struct {
	Poly   Poly
	Kalshi Kalshi
	// Alike is the share of words in common, in hundredths.
	Alike int
}

// Key names the pair in the stored answers.
func (p Pair) Key() string { return p.Poly.ConditionID + "|" + p.Kalshi.Ticker }

// filler are words that no question is about.
var filler = map[string]bool{
	"will": true, "the": true, "a": true, "an": true, "of": true, "in": true, "on": true, "at": true, "by": true,
	"be": true, "to": true, "or": true, "and": true, "for": true, "is": true, "who": true, "what": true,
	"which": true, "when": true, "how": true, "before": true, "after": true, "than": true, "this": true,
	"next": true, "any": true, "with": true, "from": true, "s": true, "yes": true, "no": true,
}

func wordSet(texts ...string) map[string]bool {
	set := map[string]bool{}
	for _, text := range texts {
		for _, w := range words(text) {
			if !filler[w] {
				set[w] = true
			}
		}
	}
	return set
}

func polyWords(p Poly) map[string]bool {
	return wordSet(p.EventTitle, p.Question, p.GroupItemTitle)
}

func kalshiWords(k Kalshi) map[string]bool {
	return wordSet(k.EventTitle, k.Title, k.YesSubTitle)
}

// Candidates proposes pairs, the most alike first for each Polymarket market, in the order of the input.
//
// Comparing every market with every other one takes hours with 150,000 on one side and 60,000 on the other.
// So each Polymarket market is looked up by its rarest words only. Two sets that share `alike` percent of their
// words must share one of the rarest len-ceil(len*alike/100)+1 words of either, in any fixed order of rarity
// (the prefix filter of set similarity joins). Nothing is lost by it.
func Candidates(polys []Poly, kalshis []Kalshi) []Pair {
	sets := make([]map[string]bool, len(kalshis))
	uses := map[string][]int{}
	for i, k := range kalshis {
		sets[i] = kalshiWords(k)
		for w := range sets[i] {
			uses[w] = append(uses[w], i)
		}
	}

	var pairs []Pair
	for _, p := range polys {
		if len(p.Outcomes) != 2 || len(p.Assets) != 2 || p.End.IsZero() {
			continue
		}
		mine := polyWords(p)
		rarest := make([]string, 0, len(mine))
		for w := range mine {
			rarest = append(rarest, w)
		}
		sort.Slice(rarest, func(a, b int) bool {
			if len(uses[rarest[a]]) != len(uses[rarest[b]]) {
				return len(uses[rarest[a]]) < len(uses[rarest[b]])
			}
			return rarest[a] < rarest[b]
		})
		lookUp := len(rarest) - (len(rarest)*alike+99)/100 + 1
		seen := map[int]bool{}
		var found []Pair
		for _, w := range rarest[:min(lookUp, len(rarest))] {
			for _, i := range uses[w] {
				if seen[i] {
					continue
				}
				seen[i] = true
				k := kalshis[i]
				gap := p.End.Sub(k.Close)
				if gap < -closeWithin || gap > closeWithin {
					continue
				}
				both := 0
				for w := range mine {
					if sets[i][w] {
						both++
					}
				}
				either := len(mine) + len(sets[i]) - both
				if score := both * 100 / either; score >= alike {
					found = append(found, Pair{Poly: p, Kalshi: k, Alike: score})
				}
			}
		}
		sort.Slice(found, func(a, b int) bool {
			if found[a].Alike != found[b].Alike {
				return found[a].Alike > found[b].Alike
			}
			return found[a].Kalshi.Ticker < found[b].Kalshi.Ticker
		})
		if len(found) > perMarket {
			found = found[:perMarket]
		}
		pairs = append(pairs, found...)
	}
	return pairs
}
