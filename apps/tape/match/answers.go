package match

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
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
	rows := []Row{rowOf(pair.Poly, pair.Kalshi, side{outcome: v.YesOutcome, yes: true}, Kind(v.Kind), v.Differs, why, v.By, "model")}
	// With Yes and No the other token is NO. With two named outcomes a third result may exist, so it is left out.
	if binary(pair.Poly) {
		rows = append(rows, rowOf(pair.Poly, pair.Kalshi, side{outcome: 1 - v.YesOutcome, yes: false}, Kind(v.Kind), v.Differs, why, v.By, "model"))
	}
	return rows
}

// Answers keeps every verdict in a file, one JSON line each, so that no pair is asked about twice.
// A nil *Answers keeps nothing and knows nothing.
type Answers struct {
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
func OpenAnswers(path string) (*Answers, error) {
	a := &Answers{path: path, known: map[string]Verdict{}}
	file, err := os.Open(path)
	if os.IsNotExist(err) {
		return a, nil
	}
	if err != nil {
		return nil, err
	}
	defer file.Close()
	lines := bufio.NewScanner(file)
	lines.Buffer(make([]byte, 1<<20), 1<<24)
	for lines.Scan() {
		if len(lines.Bytes()) == 0 {
			continue
		}
		var line answerLine
		if err := json.Unmarshal(lines.Bytes(), &line); err != nil {
			return nil, fmt.Errorf("%s: %w. Take the broken line out: it is asked again", path, err)
		}
		a.known[line.ConditionID+"|"+line.KalshiTicker] = line.Verdict
	}
	return a, lines.Err()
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
	file, err := os.OpenFile(a.path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := file.Write(append(line, '\n')); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	a.known[pair.Key()] = v
	return nil
}
