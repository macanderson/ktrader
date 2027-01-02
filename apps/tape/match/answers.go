package match

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"sync"
)

// Judge says whether a candidate pair is a twin. `model/` has the one that asks a model.
type Judge interface {
	Judge(ctx context.Context, pair Pair) (Verdict, error)
}

// Verdict is a judge's answer to one pair.
type Verdict struct {
	// Kind is same, near or no.
	Kind string `json:"kind"`
	// Differs is one sentence on what can make the two end differently. Empty only for `same` and `no`.
	Differs string `json:"differs"`
	// YesOutcome is the number of the Polymarket outcome that wins exactly when YES wins on Kalshi. -1 for none.
	YesOutcome int `json:"yes_outcome"`
	// Blocked is the judge's own check for a topic of never.go that the words missed.
	Blocked bool `json:"blocked"`
	// By names who answered, like "model:claude-opus-5-6".
	By string `json:"by"`
}

// Valid reports whether the verdict can be used. A judge that answers anything else has to be asked again.
func (v Verdict) Valid(outcomes int) error {
	switch v.Kind {
	case "no":
		return nil
	case "same", "near":
	default:
		return fmt.Errorf("kind %q is not same, near or no", v.Kind)
	}
	if v.Blocked {
		return nil
	}
	if v.YesOutcome < 0 || v.YesOutcome >= outcomes {
		return fmt.Errorf("yes_outcome %d names none of the %d outcomes", v.YesOutcome, outcomes)
	}
	if v.Kind == "near" && v.Differs == "" {
		return fmt.Errorf("near without a word on what differs")
	}
	return nil
}

// rows are the lines of the table that a verdict stands for: none for `no` and for a blocked topic.
func (v Verdict) rows(pair Pair) []Row {
	if v.Blocked || (v.Kind != string(Same) && v.Kind != string(Near)) || v.Valid(len(pair.Poly.Outcomes)) != nil {
		return nil
	}
	why := pair.Poly.Question + " = " + pair.Kalshi.Title
	sides := []side{{outcome: v.YesOutcome, yes: true}}
	// With Yes and No the other token is NO. With two named outcomes a third result may exist, so it is left out.
	if binary(pair.Poly) {
		sides = append(sides, side{outcome: 1 - v.YesOutcome, yes: false})
	}
	var rows []Row
	for _, s := range sides {
		if row, ok := rowOf(pair.Poly, pair.Kalshi, s, Kind(v.Kind), v.Differs, why, v.By, "model"); ok {
			rows = append(rows, row)
		}
	}
	return rows
}

// Answers keeps every verdict in a file, one JSON line each, so that no pair is asked about twice.
// A nil *Answers keeps nothing and knows nothing.
type Answers struct {
	// Unread counts the lines of the file that were no answer. Their pairs are asked again.
	Unread int

	mu    sync.Mutex
	path  string
	known map[string]Verdict
}

type answerLine struct {
	ConditionID  string  `json:"condition_id"`
	KalshiTicker string  `json:"kalshi_ticker"`
	Verdict      Verdict `json:"verdict"`
}

// OpenAnswers reads the file, which may be missing.
//
// A line that cannot be read stops nothing: its pair is asked again, and Unread counts it. A write that broke
// off leaves half a line at the end of the file. That half is cut off here, so that the next answer starts on a
// line of its own. A whole last line that lost only its line end gets it back.
func OpenAnswers(path string) (*Answers, error) {
	a := &Answers{path: path, known: map[string]Verdict{}}
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return a, nil
	}
	if err != nil {
		return nil, err
	}
	if len(data) > 0 && data[len(data)-1] != '\n' {
		whole := bytes.LastIndexByte(data, '\n') + 1
		if _, ok := readAnswer(data[whole:]); ok {
			data = append(data, '\n')
			if err := appendTo(path, []byte{'\n'}); err != nil {
				return nil, err
			}
		} else {
			a.Unread++
			data = data[:whole]
			if err := os.Truncate(path, int64(whole)); err != nil {
				return nil, err
			}
		}
	}
	for _, text := range bytes.Split(data, []byte{'\n'}) {
		if len(bytes.TrimSpace(text)) == 0 {
			continue
		}
		line, ok := readAnswer(text)
		if !ok {
			a.Unread++
			continue
		}
		a.known[line.ConditionID+"|"+line.KalshiTicker] = line.Verdict
	}
	return a, nil
}

// readAnswer reads one line. ok is false for anything that is not a whole answer to a named pair.
func readAnswer(text []byte) (line answerLine, ok bool) {
	if json.Unmarshal(text, &line) != nil || line.ConditionID == "" || line.KalshiTicker == "" || line.Verdict.Kind == "" {
		return answerLine{}, false
	}
	return line, true
}

// appendTo adds to the file and waits until the disk has it: an answer was paid for.
func appendTo(path string, text []byte) error {
	file, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := file.Write(text); err != nil {
		file.Close()
		return err
	}
	if err := file.Sync(); err != nil {
		file.Close()
		return err
	}
	return file.Close()
}

// Get returns the stored verdict of a pair.
func (a *Answers) Get(pair Pair) (Verdict, bool) {
	if a == nil {
		return Verdict{}, false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	v, ok := a.known[pair.Key()]
	return v, ok
}

// Len is how many pairs have an answer.
func (a *Answers) Len() int {
	if a == nil {
		return 0
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	return len(a.known)
}

// pairs are the pairs with an answer of which both markets are given, in the order of the markets.
func (a *Answers) pairs(polys []Poly, kalshis []Kalshi) []Pair {
	if a.Len() == 0 {
		return nil
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	twins := map[string][]string{}
	for key := range a.known {
		condition, ticker, _ := strings.Cut(key, "|")
		twins[condition] = append(twins[condition], ticker)
	}
	byTicker := make(map[string]Kalshi, len(kalshis))
	for _, k := range kalshis {
		byTicker[k.Ticker] = k
	}
	var found []Pair
	for _, p := range polys {
		slices.Sort(twins[p.ConditionID])
		for _, ticker := range twins[p.ConditionID] {
			if k, listed := byTicker[ticker]; listed {
				found = append(found, Pair{Poly: p, Kalshi: k})
			}
		}
	}
	return found
}

// Put stores a verdict at once, so a run that breaks off has paid for nothing twice.
func (a *Answers) Put(pair Pair, v Verdict) error {
	if a == nil {
		return nil
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	line, err := json.Marshal(answerLine{ConditionID: pair.Poly.ConditionID, KalshiTicker: pair.Kalshi.Ticker, Verdict: v})
	if err != nil {
		return err
	}
	if err := appendTo(a.path, append(line, '\n')); err != nil {
		return err
	}
	a.known[pair.Key()] = v
	return nil
}
