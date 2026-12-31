package match

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
)

// fixedJudge answers every pair with one verdict and counts the questions.
type fixedJudge struct {
	verdict Verdict
	asked   []string
}

func (j *fixedJudge) Judge(_ context.Context, pair Pair) (Verdict, error) {
	j.asked = append(j.asked, pair.Key())
	return j.verdict, nil
}

func ipoPair() ([]Poly, []Kalshi) {
	poly := yesNoPoly("0xi", "quillco-ipo", "Will Quillco IPO before July 2027?", "2027-07-01T04:00:00Z")
	kalshi := Kalshi{Ticker: "KXQ-27JUL", EventTitle: "Quillco IPO", Title: "Will Quillco IPO before July 2027?", Open: at("2026-06-01T00:00:00Z"), Close: at("2027-07-01T03:59:00Z")}
	return []Poly{poly}, []Kalshi{kalshi}
}

func TestCandidatesNeedSimilarWordsAndACloseWithinThreeDays(t *testing.T) {
	polys, kalshis := ipoPair()
	late := kalshis[0]
	late.Ticker, late.Close = "KXQ-LATE", at("2027-07-04T04:01:00Z")
	other := Kalshi{Ticker: "KXO-27JUL", EventTitle: "Marlow merger", Title: "Will Marlow merge before July 2027?", Close: at("2027-07-01T03:59:00Z")}
	pairs := Candidates(polys, []Kalshi{kalshis[0], late, other})
	if len(pairs) != 1 || pairs[0].Kalshi.Ticker != "KXQ-27JUL" {
		t.Fatalf("candidates %v, want the one that closes within 3 days and uses the same words", pairs)
	}
}

func TestAnAnswerIsStoredAndNeverAskedTwice(t *testing.T) {
	polys, kalshis := ipoPair()
	path := filepath.Join(t.TempDir(), "answers.jsonl")
	answers, err := OpenAnswers(path)
	if err != nil {
		t.Fatal(err)
	}
	judge := &fixedJudge{verdict: Verdict{Kind: "near", Differs: "Polymarket counts a direct listing, Kalshi does not.", YesOutcome: 0, By: "model:stand-in"}}
	first, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Answers: answers, Judge: judge})
	if err != nil {
		t.Fatal(err)
	}
	if got, want := sides(first.Rows), []string{"0xi-no KXQ-27JUL no", "0xi-yes KXQ-27JUL yes"}; !equal(got, want) || first.Asked != 1 {
		t.Fatalf("rows %v, asked %d", got, first.Asked)
	}
	if row := first.Rows[0]; row.Kind != Near || row.CheckedBy != "model:stand-in" || row.Family != "model" || !strings.Contains(row.Differs, "direct listing") {
		t.Fatalf("the row has to carry the judge's words: %+v", row)
	}

	// A new process reads the file and asks nobody.
	again, err := OpenAnswers(path)
	if err != nil {
		t.Fatal(err)
	}
	second, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Answers: again, Judge: failIfAsked{t}})
	if err != nil {
		t.Fatal(err)
	}
	if !equal(sides(second.Rows), sides(first.Rows)) || second.Asked != 0 {
		t.Fatalf("rows %v, asked %d", sides(second.Rows), second.Asked)
	}
}

func TestANoAndTheJudgesOwnBlockGiveNoRowAndAreStoredToo(t *testing.T) {
	polys, kalshis := ipoPair()
	for name, verdict := range map[string]Verdict{
		"no":      {Kind: "no", YesOutcome: -1, By: "model:stand-in"},
		"blocked": {Kind: "same", YesOutcome: 0, Blocked: true, By: "model:stand-in"},
	} {
		answers, _ := OpenAnswers(filepath.Join(t.TempDir(), "answers.jsonl"))
		judge := &fixedJudge{verdict: verdict}
		for range 2 {
			result, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Answers: answers, Judge: judge})
			if err != nil || len(result.Rows) != 0 {
				t.Fatalf("%s: rows %v, error %v", name, sides(result.Rows), err)
			}
		}
		if len(judge.asked) != 1 {
			t.Fatalf("%s: asked %d times, want once", name, len(judge.asked))
		}
	}
}

func TestAWrongAnswerIsAnErrorAndIsNotStored(t *testing.T) {
	polys, kalshis := ipoPair()
	for name, verdict := range map[string]Verdict{
		"an unknown kind":              {Kind: "maybe"},
		"near without what differs":    {Kind: "near", YesOutcome: 0},
		"an outcome that is not there": {Kind: "same", YesOutcome: 2},
	} {
		answers, _ := OpenAnswers(filepath.Join(t.TempDir(), "answers.jsonl"))
		if _, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Answers: answers, Judge: &fixedJudge{verdict: verdict}}); err == nil {
			t.Fatalf("%s has to be an error", name)
		}
		if _, known := answers.Get(Pair{Poly: polys[0], Kalshi: kalshis[0]}); known {
			t.Fatalf("%s was stored and would never be asked for again", name)
		}
	}
}

func TestWithoutAJudgeCandidatesWait(t *testing.T) {
	polys, kalshis := ipoPair()
	result := run(t, polys, kalshis)
	if len(result.Rows) != 0 || len(result.Waiting) != 1 || result.Waiting[0].Key() != "0xi|KXQ-27JUL" {
		t.Fatalf("rows %v, waiting %v: likeness alone makes no row", sides(result.Rows), result.Waiting)
	}
}

// The rarest words are a shortcut and may lose nothing: every pair that is alike enough is found, also when
// the words they share are the common ones.
func TestLookingUpByTheRarestWordsLosesNoPair(t *testing.T) {
	closes := "2027-07-01T00:00:00Z"
	var kalshis []Kalshi
	for i := range 40 {
		title := fmt.Sprintf("Will Marlow open store number %d in Easton?", i)
		kalshis = append(kalshis, Kalshi{Ticker: fmt.Sprintf("KXM-%02d", i), EventTitle: title, Title: title, Close: at(closes)})
	}
	// Six of its seven words are in all forty markets. Only "7" tells it apart, and "tomorrow" is nowhere.
	poly := yesNoPoly("0xm", "marlow-7", "Will Marlow open store number 7 in Easton tomorrow?", closes)
	pairs := Candidates([]Poly{poly}, kalshis)
	if len(pairs) != perMarket || pairs[0].Kalshi.Ticker != "KXM-07" || pairs[0].Alike <= pairs[1].Alike {
		t.Fatalf("%d candidates, the first is %s", len(pairs), pairs[0].Kalshi.Ticker)
	}
	slow := 0
	for _, k := range kalshis {
		both := 0
		for w := range polyWords(poly) {
			if kalshiWords(k)[w] {
				both++
			}
		}
		if both*100/(len(polyWords(poly))+len(kalshiWords(k))-both) >= alike {
			slow++
		}
	}
	if slow != 40 {
		t.Fatalf("%d of 40 are alike enough when every pair is compared", slow)
	}
}
