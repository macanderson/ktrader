package match

import (
	"context"
	"errors"
	"fmt"
	"os"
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
	first, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Answers: answers, Judge: judge})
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
	second, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Answers: again, Judge: failIfAsked{t}})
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
			result, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Answers: answers, Judge: judge})
			if err != nil || len(result.Rows) != 0 {
				t.Fatalf("%s: rows %v, error %v", name, sides(result.Rows), err)
			}
		}
		if len(judge.asked) != 1 {
			t.Fatalf("%s: asked %d times, want once", name, len(judge.asked))
		}
	}
}

func TestAWrongAnswerIsNotStoredAndThePairWaits(t *testing.T) {
	polys, kalshis := ipoPair()
	for name, verdict := range map[string]Verdict{
		"an unknown kind":              {Kind: "maybe"},
		"near without what differs":    {Kind: "near", YesOutcome: 0},
		"an outcome that is not there": {Kind: "same", YesOutcome: 2},
	} {
		answers, _ := OpenAnswers(filepath.Join(t.TempDir(), "answers.jsonl"))
		result, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Answers: answers, Judge: &fixedJudge{verdict: verdict}})
		if err != nil || len(result.Rows) != 0 || result.Failed != 1 || result.Asked != 0 || len(result.Waiting) != 1 {
			t.Fatalf("%s: %d rows, %d failed, %d asked, %d wait, error %v", name, len(result.Rows), result.Failed, result.Asked, len(result.Waiting), err)
		}
		if _, known := answers.Get(Pair{Poly: polys[0], Kalshi: kalshis[0]}); known {
			t.Fatalf("%s was stored and would never be asked for again", name)
		}
	}
}

// failingJudge fails on the pairs it is told to, and says `same` to the others.
type failingJudge struct {
	fails func(n int) bool
	asked int
}

func (j *failingJudge) Judge(_ context.Context, _ Pair) (Verdict, error) {
	j.asked++
	if j.fails(j.asked) {
		return Verdict{}, errors.New("the stand-in is down")
	}
	return Verdict{Kind: "same", YesOutcome: 0, By: "model:stand-in"}, nil
}

func manyPairs(n int) ([]Poly, []Kalshi) {
	var polys []Poly
	var kalshis []Kalshi
	for i := range n {
		// Two words of its own keep each market the only candidate of its twin.
		question := fmt.Sprintf("Will Quillco%d buy Marlow%d before July 2027?", 100+i, 100+i)
		polys = append(polys, yesNoPoly(fmt.Sprintf("0x%02d", i), fmt.Sprintf("quillco-%d", i), question, "2027-07-01T04:00:00Z"))
		kalshis = append(kalshis, Kalshi{Ticker: fmt.Sprintf("KXQ-%02d", i), EventTitle: question, Title: question, Close: at("2027-07-01T03:59:00Z")})
	}
	return polys, kalshis
}

func TestOnePairTheJudgeCannotAnswerDoesNotHoldUpTheOthers(t *testing.T) {
	polys, kalshis := manyPairs(8)
	judge := &failingJudge{fails: func(n int) bool { return n == 2 }}
	result, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Judge: judge})
	if err != nil {
		t.Fatal(err)
	}
	if result.Failed != 1 || len(result.Waiting) != 1 || result.Asked != judge.asked-1 || len(result.Rows) != 2*result.Asked {
		t.Fatalf("%d failed, %d wait, %d asked of %d, %d rows", result.Failed, len(result.Waiting), result.Asked, judge.asked, len(result.Rows))
	}
}

func TestAJudgeThatKeepsFailingEndsTheRun(t *testing.T) {
	polys, kalshis := manyPairs(12)
	judge := &failingJudge{fails: func(n int) bool { return n > 1 }}
	result, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Judge: judge})
	if err == nil || !strings.Contains(err.Error(), "5 times in a row") || judge.asked != 1+judgeGivesUpAfter {
		t.Fatalf("error %v after %d questions", err, judge.asked)
	}
	// What was found before is kept.
	if len(result.Rows) != 2 || result.Asked != 1 {
		t.Fatalf("%d rows, %d asked", len(result.Rows), result.Asked)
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

// alwaysDown is a judge whose provider is down.
type alwaysDown struct{ asked int }

func (j *alwaysDown) Judge(context.Context, Pair) (Verdict, error) {
	j.asked++
	return Verdict{}, errors.New("the stand-in is down")
}

// `match run` writes Result.Rows as the whole list, and the recorder of Polymarket subscribes to exactly that.
// So a judge that is down, or a stop signal, ends the asking and nothing else: every stored answer keeps its rows.
func TestAJudgeThatIsDownOrAStopSignalLosesNoStoredAnswer(t *testing.T) {
	polys, kalshis := manyPairs(8)
	answers, err := OpenAnswers(filepath.Join(t.TempDir(), "answers.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	// The answers of the last three markets stand behind everything that has to be asked first.
	for i := 5; i < 8; i++ {
		if err := answers.Put(Pair{Poly: polys[i], Kalshi: kalshis[i]}, Verdict{Kind: "same", YesOutcome: 0, By: "model:stand-in"}); err != nil {
			t.Fatal(err)
		}
	}
	whole, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Answers: answers})
	if err != nil || len(whole.Rows) != 6 {
		t.Fatalf("without a judge: %d rows, error %v", len(whole.Rows), err)
	}

	down := &alwaysDown{}
	result, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Answers: answers, Judge: down})
	if err == nil || !strings.Contains(err.Error(), "5 times in a row") || down.asked != judgeGivesUpAfter {
		t.Fatalf("error %v after %d questions", err, down.asked)
	}
	if !equal(sides(result.Rows), sides(whole.Rows)) {
		t.Fatalf("a judge that is down: rows %v, want %v", sides(result.Rows), sides(whole.Rows))
	}
	if len(result.Waiting) != len(whole.Waiting) || result.Failed != judgeGivesUpAfter {
		t.Fatalf("%d wait, want %d: what nobody answered is asked in the next run. %d failed", len(result.Waiting), len(whole.Waiting), result.Failed)
	}

	stopped, stop := context.WithCancel(context.Background())
	stop()
	result, err = Run(stopped, Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Answers: answers, Judge: failIfAsked{t}})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("error %v, want the stop", err)
	}
	if !equal(sides(result.Rows), sides(whole.Rows)) || len(result.Waiting) != len(whole.Waiting) || result.Failed != 0 {
		t.Fatalf("a stop signal: rows %v, want %v. %d wait, %d failed", sides(result.Rows), sides(whole.Rows), len(result.Waiting), result.Failed)
	}
}

// "In a row": an answer between two failures starts the count anew, so a judge that fails on every second
// pair is never given up on.
func TestFailuresCountOnlyInARow(t *testing.T) {
	polys, kalshis := manyPairs(12)
	judge := &failingJudge{fails: func(n int) bool { return n%2 == 0 }}
	result, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Judge: judge})
	if err != nil {
		t.Fatalf("%v after %d questions", err, judge.asked)
	}
	if result.Failed != judge.asked/2 || result.Failed <= judgeGivesUpAfter || result.Asked != judge.asked-result.Failed {
		t.Fatalf("%d failed and %d answered of %d", result.Failed, result.Asked, judge.asked)
	}
}

// A write that broke off leaves half a line at the end. It must not stop every later run: the half is taken
// out, its pair is asked again, and the next answer starts on a line of its own.
func TestHalfALineInTheStoredAnswersIsTakenOutAndAskedAgain(t *testing.T) {
	polys, kalshis := manyPairs(2)
	first, second := Pair{Poly: polys[0], Kalshi: kalshis[0]}, Pair{Poly: polys[1], Kalshi: kalshis[1]}
	same := Verdict{Kind: "same", YesOutcome: 0, By: "model:stand-in"}
	path := filepath.Join(t.TempDir(), "answers.jsonl")
	answers, err := OpenAnswers(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := answers.Put(first, same); err != nil {
		t.Fatal(err)
	}
	whole, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, append(whole, []byte(`{"condition_id":"0x01","kalshi_ti`)...), 0o600); err != nil {
		t.Fatal(err)
	}

	again, err := OpenAnswers(path)
	if err != nil {
		t.Fatalf("half a line stops the run: %v", err)
	}
	if _, known := again.Get(first); !known {
		t.Fatal("the whole line before the half one is lost")
	}
	if _, known := again.Get(second); known {
		t.Fatal("half a line is no answer")
	}
	if err := again.Put(second, same); err != nil {
		t.Fatal(err)
	}
	third, err := OpenAnswers(path)
	if err != nil {
		t.Fatalf("the answer after the half line cannot be read: %v", err)
	}
	if _, known := third.Get(second); !known {
		t.Fatal("the answer after the half line is lost")
	}

	// A whole line that lost only its line end is an answer, and the next one must not be glued to it.
	if err := os.WriteFile(path, whole[:len(whole)-1], 0o600); err != nil {
		t.Fatal(err)
	}
	mended, err := OpenAnswers(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, known := mended.Get(first); !known {
		t.Fatal("a whole line without its line end is an answer")
	}
	if err := mended.Put(second, same); err != nil {
		t.Fatal(err)
	}
	last, err := OpenAnswers(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, known := last.Get(first); !known {
		t.Fatal("the first answer is lost")
	}
	if _, known := last.Get(second); !known {
		t.Fatal("the second answer is lost")
	}
}

// The words of a market that is kept shut go to no judge and into no file of candidates, also when a rule did
// not know the market as its own.
func TestAMarketThatIsKeptShutIsNoQuestionForAJudge(t *testing.T) {
	polys, kalshis := ipoPair()
	if waiting := run(t, polys, kalshis).Waiting; len(waiting) != 1 {
		t.Fatalf("%d candidates for the open market, want 1", len(waiting))
	}
	kalshis[0].Ticker = "KXMADEUP15M-27JUL010359-59"
	result, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Judge: failIfAsked{t}})
	if err != nil || len(result.Rows) != 0 || len(result.Waiting) != 0 || result.Asked != 0 {
		t.Fatalf("%d rows, %d wait, %d asked, error %v", len(result.Rows), len(result.Waiting), result.Asked, err)
	}
}

// judgeBy answers by the Kalshi ticker.
type judgeBy map[string]Verdict

func (j judgeBy) Judge(_ context.Context, pair Pair) (Verdict, error) {
	return j[pair.Kalshi.Ticker], nil
}

// A judge sees one pair at a time. A token still has one twin, as with the rules, or a join would count its
// prices twice.
func TestATokenHasOneTwinFromTheJudgeToo(t *testing.T) {
	polys, kalshis := ipoPair()
	second := kalshis[0]
	second.Ticker = "KXQB-27JUL"
	kalshis = append(kalshis, second)
	same := Verdict{Kind: "same", YesOutcome: 0, By: "model:stand-in"}
	near := Verdict{Kind: "near", YesOutcome: 0, Differs: "Made up.", By: "model:stand-in"}
	other := Verdict{Kind: "same", YesOutcome: 1, By: "model:stand-in"}
	for name, c := range map[string]struct {
		judge     judgeBy
		want      []string
		undecided int
	}{
		"two that are the same": {judgeBy{"KXQ-27JUL": same, "KXQB-27JUL": same}, nil, 2},
		"two that are near":     {judgeBy{"KXQ-27JUL": near, "KXQB-27JUL": near}, nil, 2},
		"the exact one wins":    {judgeBy{"KXQ-27JUL": near, "KXQB-27JUL": same}, []string{"0xi-no KXQB-27JUL no", "0xi-yes KXQB-27JUL yes"}, 0},
		"a no is no twin":       {judgeBy{"KXQ-27JUL": near, "KXQB-27JUL": {Kind: "no", YesOutcome: -1}}, []string{"0xi-no KXQ-27JUL no", "0xi-yes KXQ-27JUL yes"}, 0},
	} {
		result, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Judge: c.judge})
		if err != nil || result.Asked != 2 {
			t.Fatalf("%s: %d asked, error %v", name, result.Asked, err)
		}
		if got := sides(result.Rows); !equal(got, c.want) || result.Undecided != c.undecided {
			t.Errorf("%s: rows %v, want %v. %d undecided, want %d", name, got, c.want, result.Undecided, c.undecided)
		}
	}
	// Two outcomes with a name of their own are two tokens, and each has its twin.
	polys[0].Outcomes = []string{"Quill", "Marlow"}
	result, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Judge: judgeBy{"KXQ-27JUL": same, "KXQB-27JUL": other}})
	if got, want := sides(result.Rows), []string{"0xi-yes KXQ-27JUL yes", "0xi-no KXQB-27JUL yes"}; err != nil || !equal(got, want) {
		t.Errorf("two named outcomes: rows %v, want %v, error %v", got, want, err)
	}
}

// Each further answer would be paid for again, so an answer that cannot be stored ends the asking.
func TestAnAnswerThatCannotBeStoredEndsTheAsking(t *testing.T) {
	polys, kalshis := manyPairs(4)
	answers, err := OpenAnswers(filepath.Join(t.TempDir(), "no such folder", "answers.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	judge := &fixedJudge{verdict: Verdict{Kind: "same", YesOutcome: 0, By: "model:stand-in"}}
	result, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Answers: answers, Judge: judge})
	if !errors.Is(err, os.ErrNotExist) || len(judge.asked) != 1 || len(result.Rows) != 2 || len(result.Waiting) != 3 {
		t.Fatalf("error %v, %d asked, %d rows, %d wait", err, len(judge.asked), len(result.Rows), len(result.Waiting))
	}
}

func TestALineInTheMiddleThatIsNoAnswerIsCounted(t *testing.T) {
	path := filepath.Join(t.TempDir(), "answers.jsonl")
	line := `{"condition_id":"0x%d","kalshi_ticker":"KXQ-1","verdict":{"kind":"no","yes_outcome":-1}}` + "\n"
	if err := os.WriteFile(path, []byte(fmt.Sprintf(line, 1)+"not an answer\n"+fmt.Sprintf(line, 2)), 0o600); err != nil {
		t.Fatal(err)
	}
	answers, err := OpenAnswers(path)
	if err != nil || answers.Unread != 1 || len(answers.known) != 2 {
		t.Fatalf("%d unread, %d known, error %v", answers.Unread, len(answers.known), err)
	}
}

// stoppedJudge is told to stop while it is asked.
type stoppedJudge struct{ stop context.CancelFunc }

func (j stoppedJudge) Judge(ctx context.Context, _ Pair) (Verdict, error) {
	j.stop()
	return Verdict{}, ctx.Err()
}

func TestAStopSignalDuringAQuestionIsNoFailureOfTheJudge(t *testing.T) {
	polys, kalshis := manyPairs(3)
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	result, err := Run(ctx, Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Judge: stoppedJudge{stop}})
	if !errors.Is(err, context.Canceled) || result.Failed != 0 || len(result.Waiting) != 3 {
		t.Fatalf("error %v, %d failed, %d wait", err, result.Failed, len(result.Waiting))
	}
}
