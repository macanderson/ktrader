package match

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"slices"
	"sort"
	"strings"
)

// The proof of the rules: a sample over all families that a second agent checks, and the share of Kalshi's
// traded volume that has a twin. The spec's "Done when" for this package is Tally.Problems.

const (
	// SampleSize is how many pairs the second agent checks.
	SampleSize = 300
	// mustHold is the least share of the `same` pairs, in hundredths, that the second agent has to confirm: the
	// spec's number. The `near` pairs are held to it too: a `near` row with the sides the wrong way round spoils
	// a study as a wrong `same` row does.
	mustHold = 98
)

// Drawn is one pair of the sample with the words of both markets, so that it can be checked without the lists.
// It holds no price, and of a market that is kept shut (sealed.go) no word at all: Describe sees to that.
type Drawn struct {
	// List is the ListHash of the rows that the pair was drawn from, and Seed the seed of the draw: they tie the
	// sample to its list (`Tied`). Empty in waiting.jsonl, which is no sample.
	List              string   `json:"list,omitempty"`
	Seed              uint64   `json:"seed,omitempty"`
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
// A pair of a market that is kept shut is never drawn: its words are numbers (sealed.go), and the same rule pairs
// the open markets of its family.
func Sample(rows []Row, n int, seed uint64, sealed *SealedList) []Row {
	byFamily := map[string][]Row{}
	seen := map[string]int{}
	for _, r := range rows {
		if sealed.Has(r.KalshiTicker) {
			continue
		}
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

// Describe adds the words of both markets to the drawn rows. A row of a market that is kept shut gets none.
func Describe(drawn []Row, polys []Poly, kalshis []Kalshi, sealed *SealedList) []Drawn {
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
		if sealed.Has(r.KalshiTicker) {
			out = append(out, Drawn{Row: r})
			continue
		}
		p, k := poly[r.ConditionID], kalshi[r.KalshiTicker]
		out = append(out, Drawn{
			Row: r, PolyEvent: p.EventTitle, PolyQuestion: p.Question, PolyOutcomes: p.Outcomes, PolyDescription: p.Description, PolyTags: p.Tags,
			KalshiEvent: k.EventTitle, KalshiTitle: k.Title, KalshiYesSubTitle: k.YesSubTitle, KalshiRules: k.Rules,
		})
	}
	return out
}

// Draw is the sample as it goes into sample.jsonl: the drawn pairs with their words, tied to the list.
func Draw(rows []Row, n int, seed uint64, polys []Poly, kalshis []Kalshi, sealed *SealedList) ([]Drawn, error) {
	list, err := ListHash(rows)
	if err != nil {
		return nil, err
	}
	drawn := Describe(Sample(rows, n, seed, sealed), polys, kalshis, sealed)
	for i := range drawn {
		drawn[i].List, drawn[i].Seed = list, seed
	}
	return drawn, nil
}

// ListHash names a list by its rows: two lists with the same name are the same list.
func ListHash(rows []Row) (string, error) {
	hash := sha256.New()
	encoder := json.NewEncoder(hash)
	for _, row := range rows {
		if err := encoder.Encode(row); err != nil {
			return "", err
		}
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

// Tied returns the drawn rows when the sample is the draw from exactly these rows. A sample of an older list, one
// that was chosen by hand and one with a changed row prove nothing about this list.
func Tied(sample []Drawn, all []Row, sealed *SealedList) (rows []Row, list string, err error) {
	if list, err = ListHash(all); err != nil {
		return nil, "", err
	}
	for _, d := range sample {
		if d.List != list {
			return nil, "", fmt.Errorf("sample.jsonl was not drawn from this match.jsonl, so it proves nothing about it. Run `match run` again and check the new sample")
		}
		rows = append(rows, d.Row)
	}
	if len(sample) > 0 && !slices.Equal(rows, Sample(all, len(rows), sample[0].Seed, sealed)) {
		return nil, "", fmt.Errorf("sample.jsonl is not what seed %d draws from match.jsonl. Run `match run` again and check the new sample", sample[0].Seed)
	}
	return rows, list, nil
}

// Checked is the second agent's answer to one drawn pair.
type Checked struct {
	// List is copied from the drawn pair. An answer to a pair of another list does not count: the same two markets
	// can stand there with another kind or the other side.
	List         string `json:"list"`
	ConditionID  string `json:"condition_id"`
	KalshiTicker string `json:"kalshi_ticker"`
	// Holds: the token wins exactly when the named side wins on Kalshi, and for `near` Differs names what differs.
	Holds bool `json:"holds"`
	// Blocked: the pair is about a topic of never.go.
	Blocked bool   `json:"blocked"`
	Note    string `json:"note"`
	// By names the checker. It may not be the agent that wrote the rules. No code can know that, so `match check`
	// prints the names.
	By string `json:"by"`
}

// Tally counts a checked sample.
type Tally struct {
	Pairs     int
	Unchecked int
	// Stale counts the answers that were given to another list.
	Stale int
	// Unsigned counts answers whose `by` is empty: nobody stands for them.
	Unsigned int
	Blocked  int
	Same     int
	SameHold int
	Near     int
	NearHold int
	// Families counts the drawn pairs of each family.
	Families map[string]int
	// Signed counts the answers of each name in `by`.
	Signed map[string]int
}

// Score counts what the second agent found in the sample of the list that `list` names (`Tied`).
func Score(sample []Row, list string, checks []Checked) Tally {
	t := Tally{Families: map[string]int{}, Signed: map[string]int{}}
	answer := map[string]Checked{}
	for _, c := range checks {
		if c.List != list {
			t.Stale++
			continue
		}
		answer[c.ConditionID+"|"+c.KalshiTicker] = c
	}
	for _, r := range sample {
		t.Pairs++
		t.Families[r.Family]++
		c, ok := answer[r.ConditionID+"|"+r.KalshiTicker]
		if !ok {
			t.Unchecked++
			continue
		}
		if by := strings.TrimSpace(c.By); by == "" {
			t.Unsigned++
		} else {
			t.Signed[by]++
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
		if t.Stale > 0 {
			problems = append(problems, fmt.Sprintf("%d answers do not carry the `list` of this sample and do not count.", t.Stale))
		}
	}
	if t.Blocked > 0 {
		problems = append(problems, fmt.Sprintf("%d pairs are about a blocked topic. Add the word or the tag to never.go.", t.Blocked))
	}
	if t.Unsigned > 0 {
		problems = append(problems, fmt.Sprintf("%d answers name nobody in `by`. The second agent signs each line.", t.Unsigned))
	}
	if t.SameHold*100 < t.Same*mustHold {
		problems = append(problems, fmt.Sprintf("Only %d of %d `same` pairs hold, under %d%%. Fix the rule that the notes name, or make it `near`.", t.SameHold, t.Same, mustHold))
	}
	if t.NearHold*100 < t.Near*mustHold {
		problems = append(problems, fmt.Sprintf("Only %d of %d `near` pairs hold, under %d%%: the token does not win with the named side, or `differs` does not say what differs. Fix the rule that the notes name.", t.NearHold, t.Near, mustHold))
	}
	return problems
}

// Share is how much of Kalshi's traded volume has a twin on Polymarket, in hundredths of a contract.
type Share struct {
	Markets     int
	TwinMarkets int
	All         int64
	Twin        int64
	// Unread counts markets whose volume is not a number of hundredths. They are in Markets and in neither sum,
	// so a share with Unread above 0 is too small by what they traded.
	Unread int
	// LeftOut counts the series of the listed markets that are in neither sum, each once.
	LeftOut int
}

// BasisPoints is Twin of All in hundredths of a percent, rounded to the nearest.
func (s Share) BasisPoints() int64 {
	if s.All == 0 {
		return 0
	}
	return (s.Twin*10000 + s.All/2) / s.All
}

// String is the share as `match run` prints it: "70.00% (7000.50 of 10000.00 contracts, 2 of 4 markets)".
// Nothing is cut off: the contracts keep their hundredths.
func (s Share) String() string {
	text := fmt.Sprintf("%d.%02d%% (%s of %s contracts, %d of %d markets)", s.BasisPoints()/100, s.BasisPoints()%100, contracts(s.Twin), contracts(s.All), s.TwinMarkets, s.Markets)
	if s.Unread > 0 {
		text += fmt.Sprintf(". The volume of %d markets could not be read and is in neither sum", s.Unread)
	}
	return text
}

// contracts writes hundredths of a contract as contracts.
func contracts(hundredths int64) string {
	return fmt.Sprintf("%d.%02d", hundredths/100, hundredths%100)
}

// VolumeShare adds up the volume of the listed markets and of those that a row names. `volume` picks the count,
// like Kalshi.Volume24h. A market that is kept shut (sealed.go) is counted on neither side, and neither is one
// of a series in leftOut.
func VolumeShare(kalshis []Kalshi, rows []Row, volume func(Kalshi) string, sealed *SealedList, leftOut map[string]bool) Share {
	twin := map[string]bool{}
	for _, r := range rows {
		twin[r.KalshiTicker] = true
	}
	var s Share
	out := map[string]bool{}
	for _, k := range kalshis {
		if series := SeriesOf(k.Ticker); sealed.Has(k.Ticker) || leftOut[series] {
			out[series] = true
			continue
		}
		s.Markets++
		n, ok := hundredths(volume(k))
		// A market that never traded can come without a volume. Anything else that is no number is said.
		if !ok || n < 0 {
			if strings.TrimSpace(volume(k)) != "" {
				s.Unread++
			}
			continue
		}
		s.All += n
		if twin[k.Ticker] {
			s.TwinMarkets++
			s.Twin += n
		}
	}
	s.LeftOut = len(out)
	return s
}
