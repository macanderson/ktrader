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
	// At 50 a pair like "Kraken IPO in 2027?" and "Will Kraken IPO before 2028?" is asked about.
	alike = 50
	// perMarket is how many Kalshi markets are proposed for one Polymarket market: the most alike.
	perMarket = 3
	// Common words say nothing. A word is not looked up when more than one in commonOneIn of Kalshi's markets
	// use it, and more than commonAtLeast do: in a short list every word is common.
	commonOneIn   = 20
	commonAtLeast = 25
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
func Candidates(polys []Poly, kalshis []Kalshi) []Pair {
	sets := make([]map[string]bool, len(kalshis))
	uses := map[string][]int{}
	for i, k := range kalshis {
		sets[i] = kalshiWords(k)
		for w := range sets[i] {
			uses[w] = append(uses[w], i)
		}
	}
	tooCommon := max(len(kalshis)/commonOneIn, commonAtLeast)

	var pairs []Pair
	for _, p := range polys {
		if len(p.Outcomes) != 2 || len(p.Assets) != 2 || p.End.IsZero() {
			continue
		}
		mine := polyWords(p)
		shared := map[int]int{}
		for w := range mine {
			if at := uses[w]; len(at) <= tooCommon {
				for _, i := range at {
					shared[i]++
				}
			}
		}
		var found []Pair
		for i := range shared {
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
