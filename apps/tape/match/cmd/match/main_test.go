package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/macanderson/ktrader/apps/tape/match"
)

// Without the list of the series that are kept shut neither command does anything: nothing is read, and no file
// or folder is made.
func TestWithoutTheListOfSeriesThatAreKeptShutNothingIsWritten(t *testing.T) {
	t.Setenv("MATCH_SEALED", "")
	empty := filepath.Join(t.TempDir(), "sealed.tsv")
	if err := os.WriteFile(empty, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for name, more := range map[string][]string{
		"no list":             nil,
		"a file not there":    {"-sealed", empty + ".missing"},
		"a list with no line": {"-sealed", empty},
	} {
		dir := filepath.Join(t.TempDir(), "out")
		// Files that are not there: a run that gets as far as the lists says so, and asks no venue.
		args := append([]string{"-dir", dir, "-poly-events", empty + ".poly", "-kalshi-events", empty + ".kalshi"}, more...)
		if err := run(context.Background(), args); err == nil || !strings.Contains(err.Error(), "kept shut") {
			t.Errorf("run with %s: %v", name, err)
		}
		if err := check(append([]string{"-dir", dir}, more...)); err == nil || !strings.Contains(err.Error(), "kept shut") {
			t.Errorf("check with %s: %v", name, err)
		}
		if _, err := os.Stat(dir); !os.IsNotExist(err) {
			t.Errorf("%s: the folder was made (%v)", name, err)
		}
	}
}

// madeUpLists writes the saved lists of both venues with n windows of a quarter of an hour, and a list of the series
// that are kept shut with one of them. It returns the flags that name the three files.
func madeUpLists(t *testing.T, n int) map[string]string {
	t.Helper()
	var poly, kalshi strings.Builder
	for i := range n {
		start := time.Unix(1798752600+int64(i)*900, 0).UTC()
		from, to := start.Format(time.RFC3339), start.Add(15*time.Minute).Format(time.RFC3339)
		slug := fmt.Sprintf("eth-updown-15m-%d", start.Unix())
		fmt.Fprintf(&poly, `{"slug":%[1]q,"title":"Ethereum Up or Down","tags":[{"slug":"crypto"}],"markets":[{"conditionId":"0x%[2]d","slug":%[1]q,"question":"Ethereum Up or Down","outcomes":"[\"Up\", \"Down\"]","clobTokenIds":"[\"%[2]d1\", \"%[2]d2\"]","eventStartTime":%[3]q,"endDate":%[4]q}]}`+"\n", slug, i, from, to)
		series := "KXA"
		if i == 0 {
			series = "KXMADEUP15M"
		}
		fmt.Fprintf(&kalshi, `{"event_ticker":"%[1]s-%[2]d","category":"Crypto","title":"ETH 15 min","markets":[{"ticker":"%[1]s-%[2]d-1","title":"ETH price up in next 15 mins?","strike_type":"greater_or_equal","open_time":%[3]q,"close_time":%[4]q,"volume_fp":"10.00"}]}`+"\n", series, i, from, to)
	}
	// The one pair of its family is of a series that is kept shut, so that family cannot be drawn and is not missed.
	poly.WriteString(`{"slug":"made-up-level","title":"Made up","markets":[{"conditionId":"0xl","slug":"made-up-level","question":"Will the price of Bitcoin be above $21,000 on January 2?","outcomes":"[\"Yes\", \"No\"]","clobTokenIds":"[\"71\", \"72\"]","endDate":"2027-01-02T17:00:00Z"}]}` + "\n")
	kalshi.WriteString(`{"event_ticker":"KXMADEUP15M-L","category":"Crypto","title":"Made up","markets":[{"ticker":"KXMADEUP15M-L-1","title":"Bitcoin price on Jan 2, 2027?","rules_primary":"CF Benchmarks","strike_type":"greater","floor_strike":20999.99,"open_time":"2027-01-01T17:00:00Z","close_time":"2027-01-02T17:00:00Z","volume_fp":"10.00"}]}` + "\n")
	dir := t.TempDir()
	flags := map[string]string{}
	for name, text := range map[string]string{
		"poly-events": poly.String(), "kalshi-events": kalshi.String(),
		"sealed": "series\tfrom\topens_when\tsource\nKXMADEUP15M\t2027-01-01T00:00:00Z\tits made-up day has come\tnobody\n",
	} {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		flags["-"+name] = path
	}
	return flags
}

// The whole way: a run, the second agent's answers, the proof. And a sample that stays behind from an older run
// proves nothing about the newer list.
func TestTheProofHoldsForItsOwnListOnly(t *testing.T) {
	t.Setenv("MATCH_MODEL_KEY", "")
	dir := t.TempDir()
	runOn := func(lists map[string]string, more ...string) error {
		args := append([]string{"-dir", dir}, more...)
		for flag, path := range lists {
			args = append(args, flag, path)
		}
		return run(context.Background(), args)
	}
	lists := madeUpLists(t, match.SampleSize+5)
	if err := runOn(lists); err != nil {
		t.Fatal(err)
	}
	prove := func() error { return check([]string{"-dir", dir, "-sealed", lists["-sealed"]}) }
	if err := prove(); err == nil || !strings.Contains(err.Error(), "checked.jsonl") {
		t.Fatalf("without the second agent: %v", err)
	}

	sample, err := match.ReadJSONL[match.Drawn](filepath.Join(dir, "sample.jsonl"))
	if err != nil || len(sample) != match.SampleSize {
		t.Fatalf("%d pairs drawn, error %v", len(sample), err)
	}
	var checks []match.Checked
	for _, d := range sample {
		if strings.HasPrefix(d.Row.KalshiTicker, "KXMADEUP15M") {
			t.Fatal("a pair of a series that is kept shut was drawn")
		}
		checks = append(checks, match.Checked{List: d.List, ConditionID: d.Row.ConditionID, KalshiTicker: d.Row.KalshiTicker, Holds: true, By: "second agent"})
	}
	if err := match.WriteJSONL(filepath.Join(dir, "checked.jsonl"), checks); err != nil {
		t.Fatal(err)
	}
	if err := prove(); err != nil {
		t.Fatalf("its own list: %v", err)
	}

	fewer := madeUpLists(t, match.SampleSize+4)
	if err := runOn(fewer, "-sample", "0"); err != nil {
		t.Fatal(err)
	}
	if err := prove(); err == nil || !strings.Contains(err.Error(), "not drawn from this match.jsonl") {
		t.Fatalf("an old sample beside a newer list: %v", err)
	}
}

// A pair that the never list blocks after it was listed reaches match.jsonl and the tape as `no`, which is what ends
// its recording, and the proof of the list does not count it.
func TestARunTakesBackWhatTheLastListHad(t *testing.T) {
	t.Setenv("MATCH_MODEL_KEY", "")
	dir, lists := t.TempDir(), madeUpLists(t, match.SampleSize+2)
	args := []string{"-dir", dir}
	for flag, path := range lists {
		args = append(args, flag, path)
	}
	kinds := func() map[match.Kind]int {
		if err := run(context.Background(), args); err != nil {
			t.Fatal(err)
		}
		rows, err := match.ReadJSONL[match.Row](filepath.Join(dir, "match.jsonl"))
		if err != nil {
			t.Fatal(err)
		}
		count := map[match.Kind]int{}
		for _, r := range rows {
			count[r.Kind]++
		}
		return count
	}
	first := kinds()
	if first[match.No] != 0 || first[match.Near] == 0 {
		t.Fatalf("the first list: %v", first)
	}

	text, err := os.ReadFile(lists["-poly-events"])
	if err != nil {
		t.Fatal(err)
	}
	// The second window: the first is of a series that is kept shut.
	changed := strings.Replace(string(text), `"conditionId":"0x1","slug":"eth-updown-15m-1798753500","question":"Ethereum Up or Down"`, `"conditionId":"0x1","slug":"eth-updown-15m-1798753500","question":"Hostages freed?"`, 1)
	if changed == string(text) {
		t.Fatal("the made-up list has another form")
	}
	if err := os.WriteFile(lists["-poly-events"], []byte(changed), 0o600); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if now := kinds(); now[match.No] != 2 || now[match.Near] != first[match.Near]-2 {
			t.Fatalf("after the block: %v, before %v", now, first)
		}
	}
	tapes, err := filepath.Glob(filepath.Join(dir, "tape", "*.tsv"))
	if err != nil || len(tapes) != 3 {
		t.Fatalf("%d tapes, error %v", len(tapes), err)
	}
	tape, err := os.ReadFile(tapes[2])
	if err != nil || strings.Count(string(tape), `"kind":"no"`) != 2 {
		t.Errorf("the tape does not say no twice (%v)", err)
	}
	if err := check([]string{"-dir", dir, "-sealed", lists["-sealed"]}); err == nil || !strings.Contains(err.Error(), "checked.jsonl") {
		t.Errorf("the sample has to fit a list with rows of kind no: %v", err)
	}

	// A last list that cannot be read holds up no new one.
	if err := os.WriteFile(filepath.Join(dir, "match.jsonl"), []byte("{half"), 0o600); err != nil {
		t.Fatal(err)
	}
	if now := kinds(); now[match.Near] != first[match.Near]-2 {
		t.Errorf("after a broken list: %v", now)
	}
}
