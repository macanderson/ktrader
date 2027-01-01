package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A made-up list in the form of the real one, which is a file of macanderson/ktrader-data and
// stands nowhere in this repository.
const madeUpList = `# A comment, and an empty line after it.

series	from	opens_when	source
KXMADEUP15M	2028-03-01T00:00:00Z	a made-up test has run	a made-up plan
KXMADEUPB*	2028-03-01T00:00:00Z	a made-up test has run	the same made-up plan
KXMADEUPFX15M	2028-06-30T21:00:00Z	another made-up plan has read its last look	another made-up plan
`

// A ticker, a moment and whether the made-up list shuts a row of that market at that moment.
var madeUpCases = []struct {
	ticker, moment string
	shut           bool
}{
	{"KXMADEUP15M-28FEB292345-45", "2028-02-29T23:59:59.999Z", false},
	{"KXMADEUP15M-28MAR010015-15", "2028-03-01T00:00:00.000Z", true},
	{"KXMADEUP15M-30JAN010015-15", "2030-01-01T00:00:01.000Z", true},
	// A series that is one letter shorter or longer than a line without `*` is another series.
	{"KXMADEUP15-28MAR010015-15", "2028-03-01T00:00:00.000Z", false},
	{"KXMADEUP15MX-28MAR010015-15", "2028-03-01T00:00:00.000Z", false},
	{"KXMADEUPA15M-28MAR010015-15", "2028-03-01T00:00:00.000Z", false},
	// A line with `*`: every series that begins so, the beginning itself too.
	{"KXMADEUPBD-28FEB2923-T99999.99", "2028-02-29T23:00:00.000Z", false},
	{"KXMADEUPBD-28MAR0101-T99999.99", "2028-03-01T00:30:00.000Z", true},
	{"KXMADEUPBMAXY-30-B200000", "2030-01-01T00:00:00.000Z", true},
	{"KXMADEUPB", "2028-03-01T00:00:00.000Z", true},
	{"KXMADEUP-28MAR0101", "2028-03-01T00:30:00.000Z", false},
	{"KXMADEUP-30JAN01-T1", "2030-01-01T00:00:01.000Z", false},
	{"KXMADEUPFX15M-28JUN301600-00", "2028-06-30T20:59:59.999Z", false},
	{"KXMADEUPFX15M-28JUN301615-15", "2028-06-30T21:00:00.000Z", true},
	{"KXMADEUPFX15M-30JAN051530-30", "2030-01-05T20:20:00.000Z", true},
	{"KXMADEUPFX-30JAN0517-T1.05", "2030-01-05T20:20:00.000Z", false},
}

func listFile(t *testing.T, text string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "sealed.tsv")
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestTheListOfWhatIsKeptShutIsAFile(t *testing.T) {
	lines, err := readSeal(listFile(t, madeUpList))
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, line := range lines {
		got = append(got, fmt.Sprintf("%s %v %s", line.series, line.begins, line.from.Format(time.RFC3339)))
	}
	want := "KXMADEUP15M false 2028-03-01T00:00:00Z, KXMADEUPB true 2028-03-01T00:00:00Z, KXMADEUPFX15M false 2028-06-30T21:00:00Z"
	if strings.Join(got, ", ") != want {
		t.Errorf("the list was read as %v, wanted %s", got, want)
	}
	head := "series\tfrom\topens_when\tsource\n"
	for name, text := range map[string]string{
		"no line names the columns":   "KXMADEUPSECRET\t2028-03-01T00:00:00Z\twhen\twho\n",
		"a line without its columns":  head + "KXMADEUPSECRET\t2028-03-01T00:00:00Z\n",
		"a moment without its second": head + "KXMADEUPSECRET\t2028-03-01T00:00Z\twhen\twho\n",
		"a moment that is no day":     head + "KXMADEUPSECRET\t2028-13-41T00:00:00Z\twhen\twho\n",
		"a name that is no series":    head + "kxmadeupsecret\t2028-03-01T00:00:00Z\twhen\twho\n",
		"a star in the middle":        head + "KXMADEUP*SECRET\t2028-03-01T00:00:00Z\twhen\twho\n",
		"nothing but the columns":     "# Every line has opened.\n" + head,
		"an empty file":               "",
	} {
		lines, err := readSeal(listFile(t, text))
		if err == nil {
			t.Errorf("%s: read as a list of %d lines. No list is never \"nothing is kept shut\"", name, len(lines))
			continue
		}
		// A line of the real list may not stand in a log: the error names its number.
		if strings.Contains(strings.ToUpper(err.Error()), "SECRET") {
			t.Errorf("%s: the error repeats the line: %v", name, err)
		}
	}
	if _, err := readSeal(filepath.Join(t.TempDir(), "not-there.tsv")); err == nil {
		t.Error("a file that is not there was read as a list")
	}
}

// The rule itself, as ClickHouse runs it, on every case of the made-up list.
func TestTheListShutsByNameByBeginningAndByMoment(t *testing.T) {
	w := newWorld(t)
	lines, err := readSeal(listFile(t, madeUpList))
	if err != nil {
		t.Fatal(err)
	}
	var rows []string
	for i, c := range madeUpCases {
		moment, err := time.Parse(time.RFC3339Nano, c.moment)
		if err != nil {
			t.Fatal(err)
		}
		rows = append(rows, fmt.Sprintf("(%d, %s, %d, %d)", i, text(c.ticker), moment.UnixMilli(), moment.UnixNano()))
	}
	const series = "splitByChar('-', ticker)[1]"
	verdicts := func(how, columns string, live bool) []string {
		t.Helper()
		said := w.ask(fmt.Sprintf("SELECT toUInt8(%s) FROM (SELECT n, ticker, %s FROM values('n UInt32, ticker String, told_ms Int64, told_ns UInt64', %s)) ORDER BY n",
			shut(lines, series, live), columns, strings.Join(rows, ", ")))
		got := strings.Split(said, "\n")
		if len(got) != len(madeUpCases) {
			t.Fatalf("%s: %d answers for %d cases", how, len(got), len(madeUpCases))
		}
		return got
	}
	for how, columns := range map[string]string{
		"the source sent the moment":         "told_ms AS ts_ms, told_ns AS recv_ns",
		"the source sent no moment":          "toInt64(0) AS ts_ms, told_ns AS recv_ns",
		"fetched long after the moment":      "told_ms AS ts_ms, toUInt64(4102444800000000000) AS recv_ns",
		"received then, with a wrong moment": "toInt64(1) AS ts_ms, told_ns AS recv_ns",
	} {
		live := how == "received then, with a wrong moment"
		for i, got := range verdicts(how, columns, live) {
			if want := map[bool]string{true: "1", false: "0"}[madeUpCases[i].shut]; got != want {
				t.Errorf("%s: %s at %s is shut: %s, wanted %s", how, madeUpCases[i].ticker, madeUpCases[i].moment, got, want)
			}
		}
	}
	// What was recorded while it happened is shut by the time of its receipt too.
	for i, got := range verdicts("received in 2100", "told_ms AS ts_ms, toUInt64(4102444800000000000) AS recv_ns", true) {
		series, _, _ := strings.Cut(madeUpCases[i].ticker, "-")
		named := series == "KXMADEUP15M" || series == "KXMADEUPFX15M" || strings.HasPrefix(series, "KXMADEUPB")
		if want := map[bool]string{true: "1", false: "0"}[named]; got != want {
			t.Errorf("a row of %s that was received in 2100 is shut: %s, wanted %s", madeUpCases[i].ticker, got, want)
		}
	}
}

// Trades of series that a line with `*` names, that a whole name names, and that only look alike.
func TestRowsOfEverySeriesThatBeginsSoAreKeptShut(t *testing.T) {
	w := newWorld(t)
	from := time.Unix(0, int64(testdataStart)).Add(-time.Hour)
	w.seal = []sealLine{{series: "KXSHUTB", begins: true, from: from}, {series: "KXSHUTLEAD", from: from}}
	want := map[string]bool{"KXSHUTB": true, "KXSHUTBD": true, "KXSHUTBMAXY": true, "KXSHUTLEAD": true, "KXSHUTLEADX": false, "KXSHUT": false, "KXSHUTA": false}
	minute := 0
	for _, series := range []string{"KXSHUT", "KXSHUTA", "KXSHUTB", "KXSHUTBD", "KXSHUTBMAXY", "KXSHUTLEAD", "KXSHUTLEADX"} {
		w.put("a", "trades", minute, madeUp(t, "trades", minute, 0, "KXMADEUP", series))
		minute += 5
	}
	w.load()
	for series, shut := range want {
		where := fmt.Sprintf(" WHERE splitByChar('-', ticker)[1] = %s", text(series))
		inOpen, inShut := w.number("SELECT count() FROM lake.trades"+where), w.number("SELECT count() FROM lake_sealed.trades"+where)
		if inOpen+inShut == 0 || (shut && inOpen != 0) || (!shut && inShut != 0) {
			t.Errorf("%s: %d trades are open and %d are kept shut, and the list shuts it: %v", series, inOpen, inShut, shut)
		}
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check: %v\n%s", err, said)
	}
}

// asTheServer sets what /usr/local/bin/lake sets on the server, for the made-up world.
func (w *world) asTheServer(sealed string) {
	for name, value := range map[string]string{
		"CLICKHOUSE_URL": w.set.clickhouseURL, "CLICKHOUSE_USER": w.set.user, "CLICKHOUSE_PASSWORD": w.set.password,
		"LAKE_BUCKET": lakeBucket, "TAPE_BUCKET": rawBucket, "REGION": "made-up", "LAKE_S3": w.s3.URL, "LAKE_SINCE": "2030-01-01",
		"LAKE_SEALED": sealed,
	} {
		w.t.Setenv(name, value)
	}
}

// No list is never "nothing is kept shut": nothing is loaded, and `lake health` says why.
func TestNothingRunsWithoutTheList(t *testing.T) {
	w := newWorld(t)
	w.first()
	for name, sealed := range map[string]string{
		"a file that is not there": filepath.Join(t.TempDir(), "not-there.tsv"),
		"a list without a line":    listFile(t, "series\tfrom\topens_when\tsource\n"),
	} {
		w.asTheServer(sealed)
		for _, args := range [][]string{{"load"}, {"rebuild"}, {"check", "2030-01-01"}} {
			err := command(context.Background(), args, io.Discard)
			if code, said := exit(context.Background(), err); code != 78 || !strings.Contains(said, "LAKE_SEALED") {
				t.Errorf("%s: lake %s ended with %d and %q, wanted 78 and the setting's name", name, strings.Join(args, " "), code, said)
			}
		}
		if n := len(w.s3.names(lakeBucket + "/")); n != 0 {
			t.Errorf("%s: %d objects were written to the lake", name, n)
		}
		var report healthReport
		report.read(context.Background(), w.boss(), time.Now())
		if len(report.Problems) != 1 || !strings.Contains(report.Problems[0], "LAKE_SEALED") {
			t.Errorf("%s: lake health was to say that the loader has no list: %+v", name, report)
		}
	}
	// And with a list the same command runs.
	w.asTheServer(listFile(t, madeUpList))
	var out strings.Builder
	if err := command(context.Background(), []string{"check", "2030-01-01"}, &out); err == nil || !strings.Contains(err.Error(), "no tables yet") {
		t.Errorf("with a list the check was to run and find a lake without tables: %v\n%s", err, out.String())
	}
}

// A loader that runs reads the list again every round: a new line moves what is loaded.
func TestALoaderThatRunsTakesANewLineOfTheList(t *testing.T) {
	w := newWorld(t)
	w.first()
	path := listFile(t, "series\tfrom\topens_when\tsource\nKXSHUT\t2030-01-01T00:07:30Z\twhen\twho\n")
	l := w.loader()
	var err error
	if l.seal, err = readSeal(path); err != nil {
		t.Fatal(err)
	}
	l.sealFile = path
	if err := l.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	rounds := func() {
		t.Helper()
		for range 10 {
			worked, err := l.round(context.Background())
			if err != nil {
				t.Fatal(explain(err))
			}
			if !worked {
				return
			}
		}
		t.Fatal("the loader finds work again and again")
	}
	rounds()
	quotes := w.number("SELECT count() FROM lake.quotes")
	if quotes == 0 || w.number("SELECT count() FROM lake_sealed.quotes") != 0 {
		t.Fatal("the made-up quotes were all to be open")
	}
	if err := os.WriteFile(path, []byte("series\tfrom\topens_when\tsource\nKXSHUT\t2030-01-01T00:07:30Z\twhen\twho\nKXMADE*\t2029-12-31T00:00:00Z\twhen\twho\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	rounds()
	if open, shut := w.number("SELECT count() FROM lake.quotes"), w.number("SELECT count() FROM lake_sealed.quotes"); open != 0 || shut != quotes {
		t.Errorf("after the new line %d quotes are open and %d are kept shut, wanted 0 and %d", open, shut, quotes)
	}
	// A list that is gone ends the round, and nothing is taken for open.
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if _, err := l.round(context.Background()); err == nil {
		t.Error("a round ran without the list's file")
	}
}
