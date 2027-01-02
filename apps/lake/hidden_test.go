// What nobody reads until it is sorted again (hidden.go), asked as the door's login `author`.
package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

// opens makes the login `author` and runs the statements of door/door.sql, as door/door.sh does. A table that
// the loader makes later stays shut for it, so this comes after a start.
func (w *world) opens() {
	w.t.Helper()
	said, err := os.ReadFile("door/door.sql")
	if err != nil {
		w.t.Fatal(err)
	}
	for _, statement := range []string{
		"CREATE SETTINGS PROFILE IF NOT EXISTS door SETTINGS readonly = 1, log_comment = '' CHANGEABLE_IN_READONLY, s3_allow_server_credentials_in_user_queries = 1 CONST",
		"CREATE USER IF NOT EXISTS author IDENTIFIED WITH plaintext_password BY 'made-up' SETTINGS PROFILE door",
		"CREATE USER IF NOT EXISTS judge IDENTIFIED WITH plaintext_password BY 'made-up' SETTINGS PROFILE door",
	} {
		w.spoil(statement)
	}
	var rows []struct {
		Statement string `json:"statement"`
	}
	// The made-up rows are of 2030, younger than any hold: these tests ask the tables that are open whole.
	if err := w.boss().rows(context.Background(), "", strings.ReplaceAll(string(said), "{hold:String}", "'1'"), &rows); err != nil {
		w.t.Fatal(explain(err))
	}
	for _, one := range rows {
		w.spoil(strings.TrimSuffix(one.Statement, ";"))
	}
}

// reads gives what a login of the door gets, and `refused` when it gets nothing at all.
func (w *world) reads(login, statement string) string {
	w.t.Helper()
	db := &clickhouse{address: w.set.clickhouseURL, user: login, password: "made-up", name: reads + login,
		settings: map[string]string{"log_comment": "a made-up purpose of these tests"}}
	said, err := db.ask(context.Background(), "", statement+"\nFORMAT TSV", nil)
	var no *refused
	if errors.As(err, &no) {
		return "refused"
	} else if err != nil {
		w.t.Fatal(err)
	}
	return strings.TrimSuffix(string(said), "\n")
}

// days of Polymarket: a file of 1 January with a quote of each market, and the match list four days later.
// The loader is stopped as soon as it has read the list, before it comes to the day again.
type stopAfter struct {
	l    *loader
	when func(statement string) bool
}

func (s stopAfter) round(t *testing.T) {
	t.Helper()
	s.l.db.before = func(statement string) error {
		if s.when(statement) {
			return errKilled
		}
		return nil
	}
	for range 20 {
		if _, err := s.l.round(context.Background()); errors.Is(err, errKilled) {
			return
		} else if err != nil {
			t.Fatal(explain(err))
		}
	}
	t.Fatal("the loader never came to the statement that it was to die before")
}

// From the moment that the match list says so, nobody reads the rows of a shut market's twin: not when the
// loader comes to their day, and not after a loader that died in between.
func TestAShutTwinHidesItsRowsAtOnce(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"poly"}
	w.clock = w.set.since.AddDate(0, 0, 4).Add(10 * time.Minute)
	w.putIn("poly", matchStream, 0, slices.Concat(twinned(0, ofOpen, "KXMADEUP-30JAN01-T1", "same"), twinned(0, ofNobody, "KXMADEUP-30JAN01-T3", "same")))
	turned := w.putIn("poly", "poly-00", 10, []string{quoteOf(10, 0, ofOpen)})
	stays := w.putIn("poly", "poly-01", 10, []string{quoteOf(10, 0, ofNobody)})
	l := w.loader()
	if err := l.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	w.opens()
	for range 20 {
		if worked, err := l.round(context.Background()); err != nil {
			t.Fatal(explain(err))
		} else if !worked {
			break
		}
	}
	// The view, the fast table and the bucket.
	given := func() string {
		t.Helper()
		var said []string
		for _, table := range []string{"poly_quotes", "poly_quotes_fast", "poly_quotes_older"} {
			said = append(said, w.reads("judge", "SELECT count() FROM lake."+table))
		}
		return strings.Join(said, " ")
	}
	if got := given(); got != "2 2 2" {
		t.Fatalf("judge was to read both quotes at first, and gets %s", got)
	}
	ns := testdataStart + uint64(4*24*time.Hour+time.Minute)
	w.putMarket(fmt.Sprintf("poly/v1/date=2030-01-05/hour=00/stream=%s/%d.tsv.zst", matchStream, ns),
		[]string{fmt.Sprintf("%d\t%s", ns, pair(ofOpen.up, ofOpen, "KXSHUT-30JAN01-T9", "same"))})
	w.clock = w.clock.Add(time.Minute)
	stopAfter{l, func(statement string) bool {
		return strings.Contains(statement, "'began'") && strings.Contains(statement, turned.key)
	}}.round(t)
	if got := given(); got != "1 1 1" {
		t.Errorf("after the match list changed judge gets %s quotes, wanted the other market's alone", got)
	}
	if got := w.reads("judge", "SELECT DISTINCT src_key FROM lake.poly_quotes"); got != stays.key {
		t.Errorf("judge reads %q, wanted the file that the list says nothing new of", got)
	}
	// The next loader sorts the file again, and what is open of it can be read again.
	w.load()
	w.sorted(turned, "shut poly_quotes")
	if got := w.number("SELECT count() FROM lake_load.unsorted"); got != 0 {
		t.Errorf("%d files are hidden after every file was sorted again", got)
	}
}

// The same for a new line of the list of what is kept shut, in every source, and after a start that finds one.
func TestANewLineOfTheListHidesItsRowsAtOnce(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"tape", "past", "poly"}
	w.clock = w.set.since.AddDate(0, 0, 4).Add(10 * time.Minute)
	w.put("a", "trades", 10, madeUp(t, "trades", 10, 0))
	w.putIn("rest", "past-trades", 0, []string{pastTrade("KXMADEUP-30JAN01-T1", "1", 10, 0)})
	w.putIn("poly", matchStream, 0, twinned(0, ofOpen, "KXMADEUP-30JAN01-T1", "same"))
	w.putIn("poly", "poly-00", 10, []string{quoteOf(10, 0, ofOpen)})
	w.load()
	w.opens()
	given := func() string {
		return w.reads("judge", "SELECT (SELECT count() > 1 FROM lake.trades), (SELECT count() FROM lake.trades WHERE node = 'rest'), (SELECT count() FROM lake.poly_quotes)")
	}
	if got := given(); got != "1\t1\t1" {
		t.Fatalf("judge was to read every trade and quote at first, and gets %q", got)
	}
	old := w.seal
	path := listFile(t, "series\tfrom\topens_when\tsource\nKXSHUT\t2030-01-01T00:07:30Z\twhen\twho\nKXMADE*\t2029-12-31T00:00:00Z\twhen\twho\n")
	// A loader that runs, which dies before it sorts a file again.
	again := func(statement string) bool { return strings.HasPrefix(statement, "INSERT INTO lake_load.began") }
	l := w.loader()
	if err := l.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	l.sealFile = path
	// The first try to hide them fails. The list is then no news any more, and the next round has to try again.
	l.db.before = func(statement string) error {
		if strings.HasPrefix(statement, "SELECT src_key, version FROM lake.loaded_fast") {
			return errors.New("made up: ClickHouse is away")
		}
		return nil
	}
	if _, err := l.round(context.Background()); err == nil {
		t.Fatal("a round that could not hide the rows passed")
	}
	stopAfter{l, again}.round(t)
	if got := given(); got != "0\t0\t0" {
		t.Errorf("after a new line of the list judge gets %q, wanted nothing", got)
	}
	// The line goes before anything was sorted again: nothing is shut more than it was, and all of it can be read.
	l = w.loader()
	l.seal = old
	if err := l.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	if got := given(); got != "1\t1\t1" {
		t.Errorf("after the line was taken back judge gets %q, wanted every row", got)
	}
	// A start that finds another list.
	var err error
	if w.seal, err = readSeal(path); err != nil {
		t.Fatal(err)
	}
	if err := w.loader().start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	if got := given(); got != "0\t0\t0" {
		t.Errorf("after a start with a new line of the list judge gets %q, wanted nothing", got)
	}
	// Everything is sorted by the longer list. A shorter one opens rows and shuts none: nothing is hidden meanwhile.
	w.load()
	w.putIn("rest", "past-trades", 1, []string{pastTrade("KXOTHER-30JAN01-T1", "2", 10, 0)})
	w.load()
	w.seal = old
	if err := w.loader().start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	if got := w.number("SELECT count() FROM lake_load.unsorted"); got != 0 {
		t.Errorf("a shorter list hides %d files", got)
	}
}

// Only what shuts more hides a file (`shutsMore`), and what nobody noted counts as more.
func TestWhichVersionsOfAFileAreHidden(t *testing.T) {
	line := func(series string, begins bool, day int) sealLine {
		return sealLine{series: series, begins: begins, from: time.Date(2030, 1, day, 0, 0, 0, 0, time.UTC)}
	}
	s := &source{name: "made-up", conversion: 7, sorts: 5, live: true, tables: []table{{name: "rows", series: byTicker}}}
	f := rawFile{source: s, key: "made-up", day: "2030-01-20", ns: uint64(time.Date(2030, 1, 20, 0, 0, 0, 0, time.UTC).UnixNano())}
	noted := []sealLine{line("KXA", false, 5), line("KXB", true, 5)}
	l := &loader{lists: map[string][]string{sealVersion(noted, f): namesOf(noted)}}
	before := "." + sealVersion(noted, f)
	for name, c := range map[string]struct {
		version string
		now     []sealLine
		want    bool
	}{
		"the same list": {"7" + before, noted, false},
		"another conversion that sorted the same": {"5" + before, noted, false},
		"a conversion that sorted less":           {"4" + before, noted, true},
		"and nothing is kept shut":                {"4" + before, nil, false},
		"a version that nobody can read":          {"", noted, true},
		"a list that nobody noted":                {"7.00000000", noted, true},
		"no list at all before":                   {"7.open", noted, true},
		"a line less":                             {"7" + before, noted[:1], false},
		"a later moment":                          {"7" + before, []sealLine{line("KXA", false, 9)}, false},
		"an earlier moment":                       {"7" + before, []sealLine{line("KXA", false, 4)}, true},
		"one series of a wider line":              {"7" + before, []sealLine{line("KXBTC", false, 5)}, false},
		"a narrower line of the same form":        {"7" + before, []sealLine{line("KXBTC", true, 5)}, false},
		"a wider line than the one series":        {"7" + before, []sealLine{line("KXA", true, 5)}, true},
		"another series":                          {"7" + before, []sealLine{line("KXC", false, 5)}, true},
	} {
		l.seal = c.now
		if got := l.shutsMore(f, c.version); got != c.want {
			t.Errorf("%s: hidden %v, wanted %v", name, got, c.want)
		}
	}
}

// refusing gives a loader that started, and whose statements that begin so are refused `times` times after that.
func (w *world) refusing(l *loader, begins string, times int) (left func() int) {
	l.db.before = func(statement string) error {
		if times > 0 && strings.HasPrefix(statement, begins) {
			times--
			return &refused{status: 500, text: "made up", id: "made-up"}
		}
		return nil
	}
	return func() int { return times }
}

const everySeries = "series\tfrom\topens_when\tsource\nKXSHUT\t2030-01-01T00:07:30Z\twhen\twho\n"

// A file that was sorted again can be read, also when the one DELETE that says so was refused at first.
func TestASortedFileIsReadAfterARefusedDelete(t *testing.T) {
	for name, next := range map[string]func(w *world, l *loader) *loader{
		"the same loader goes on": func(_ *world, l *loader) *loader { return l },
		"another one starts": func(w *world, _ *loader) *loader {
			l := w.loader()
			if err := l.start(context.Background()); err != nil {
				w.t.Fatal(explain(err))
			}
			return l
		},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.only = []string{"tape", "poly"}
			w.clock = w.set.since.AddDate(0, 0, 4).Add(10 * time.Minute)
			w.put("a", "trades", 10, madeUp(t, "trades", 10, 0))
			w.putIn("poly", matchStream, 0, twinned(0, ofOpen, "KXMADEUP-30JAN01-T1", "same"))
			w.putIn("poly", "poly-00", 10, []string{quoteOf(10, 0, ofOpen)})
			w.load()
			w.opens()
			given := func() string {
				return w.reads("judge", "SELECT (SELECT count() FROM lake.trades), (SELECT count() FROM lake.poly_quotes)")
			}
			all := given()
			// A line that shuts none of these rows, which nobody knows before they are sorted again.
			w.seal = append(slices.Clone(w.seal), sealLine{series: "KXNOBODY", from: w.set.since})
			l := w.loader()
			if err := l.start(context.Background()); err != nil {
				t.Fatal(explain(err))
			}
			if got := given(); got != "0\t0" {
				t.Fatalf("judge gets %q of files that wait to be sorted again", got)
			}
			left := w.refusing(l, "DELETE FROM lake_load.unsorted", 3)
			for range 20 {
				if _, err := l.round(context.Background()); err != nil && !errors.As(err, new(*refused)) {
					t.Fatal(explain(err))
				}
				if left() == 0 {
					break
				}
			}
			if left() != 0 {
				t.Fatal("the loader never took a file out of lake_load.unsorted")
			}
			l = next(w, l)
			for range 6 {
				w.clock = w.clock.Add(16 * time.Minute)
				if _, err := l.round(context.Background()); err != nil {
					t.Fatal(explain(err))
				}
			}
			if got := given(); got != all {
				t.Errorf("judge gets %q after every file was sorted again, wanted %q", got, all)
			}
			if got := w.number("SELECT count() FROM lake_load.unsorted"); got != 0 {
				t.Errorf("%d files are hidden for good", got)
			}
		})
	}
}

// Rows that a new line shuts are read by nobody while their file is half taken out, or about to be: whichever
// step is refused, whatever the list gets meanwhile, and also for a loader that starts then.
func TestAFileThatIsHalfTakenOutStaysHidden(t *testing.T) {
	for _, begins := range []string{"DELETE FROM lake.`loaded_fast`", "DELETE FROM lake.`trades_fast`", "CREATE OR REPLACE TABLE lake_w0.gone"} {
		t.Run(begins, func(t *testing.T) {
			w := newWorld(t)
			w.clock = w.set.since.AddDate(0, 0, 4).Add(10 * time.Minute)
			w.put("a", "trades", 10, madeUp(t, "trades", 10, 0))
			w.load()
			w.opens()
			given := func(when string) {
				t.Helper()
				for _, table := range []string{"trades", "trades_fast", "trades_older"} {
					if got := w.reads("judge", "SELECT count() FROM lake."+table); got != "0" {
						t.Errorf("%s judge reads %s rows of %s that the list keeps shut", when, got, table)
					}
				}
			}
			l := w.loader()
			if err := l.start(context.Background()); err != nil {
				t.Fatal(explain(err))
			}
			shut := everySeries + "KXMADE*\t2029-12-31T00:00:00Z\twhen\twho\n"
			l.sealFile = listFile(t, shut)
			left := w.refusing(l, begins, 1000)
			turn := func(when string) {
				t.Helper()
				for range 8 {
					if _, err := l.round(context.Background()); err != nil && !errors.As(err, new(*refused)) {
						t.Fatal(explain(err))
					}
					given(when)
				}
			}
			turn("after the refusal")
			if left() == 1000 {
				t.Fatal("the loader never came to the statement that is refused")
			}
			// One more line, of another series.
			l.sealFile = listFile(t, shut+"KXZ\t2029-12-31T00:00:00Z\twhen\twho\n")
			turn("after one more line")
			var err error
			if w.seal, err = readSeal(l.sealFile); err != nil {
				t.Fatal(err)
			}
			l = w.loader()
			w.refusing(l, begins, 1000)
			if err := l.start(context.Background()); err != nil && !errors.As(err, new(*refused)) {
				t.Fatal(explain(err))
			}
			given("after another start")
			w.load()
			given("after it was sorted")
			if got := w.number("SELECT count() FROM lake_load.unsorted"); got != 0 {
				t.Errorf("%d files are hidden after every file was sorted again", got)
			}
			if got := w.number("SELECT count() FROM lake_sealed.trades"); got == 0 {
				t.Error("the rows are not where the shut ones lie")
			}
		})
	}
}

// A file that never was hidden and failed on its way in: what it left is sorted by the list of before.
func TestWhatAHalfLoadedFileLeftIsHiddenByANewLine(t *testing.T) {
	w := newWorld(t)
	w.clock = w.set.since.AddDate(0, 0, 4).Add(10 * time.Minute)
	w.load()
	w.opens()
	l := w.loader()
	if err := l.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	w.put("a", "trades", 10, madeUp(t, "trades", 10, 0))
	stopAfter{l, func(statement string) bool { return strings.HasPrefix(statement, "INSERT INTO lake.loaded_fast") }}.round(t)
	if got := w.reads("judge", "SELECT count() FROM lake.trades"); got == "0" {
		t.Fatal("the file left no row, so this test shows nothing")
	}
	l.sealFile = listFile(t, everySeries+"KXMADE*\t2029-12-31T00:00:00Z\twhen\twho\n")
	w.refusing(l, "DELETE FROM lake.`loaded_fast`", 1000)
	if _, err := l.round(context.Background()); err == nil {
		t.Fatal("a round that could not take the rows away passed")
	}
	if got := w.reads("judge", "SELECT count() FROM lake.trades"); got != "0" {
		t.Errorf("judge reads %s rows of a half loaded file that the list keeps shut", got)
	}
}
