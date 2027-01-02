package main

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"
)

// The hours that are being written come every round, both young days now and then, and the
// days before them one a round, newest first, each again a day later.
func TestARoundTakesTheNewestFirstAndThenTheBacklog(t *testing.T) {
	w := newWorld(t)
	w.first()
	// Four days after the made-up files: they are the backlog's last day.
	start := w.set.since.Add(4*24*time.Hour + 10*time.Minute)
	w.clock = start
	l := w.loader()
	var listed []string
	l.db.before = func(statement string) error {
		if at := strings.Index(statement, "/node=a/date="); at >= 0 && strings.Contains(statement, "'One')") {
			folder := statement[at+len("/node=a/"):]
			listed = append(listed, strings.TrimSuffix(folder[:strings.Index(folder, "**")], "/"))
		}
		return nil
	}
	if err := l.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	round := func(wantWork bool, wantListed ...string) {
		t.Helper()
		listed = nil
		worked, err := l.round(context.Background())
		if err != nil {
			t.Fatal(explain(err))
		}
		if worked != wantWork || strings.Join(listed, " ") != strings.Join(wantListed, " ") {
			t.Errorf("the round worked: %v and listed %v, wanted %v and %v", worked, listed, wantWork, wantListed)
		}
	}
	// The first round lists the two newest hours, then both young days whole, and the newest day of the backlog.
	round(true, "date=2030-01-05/hour=00", "date=2030-01-04/hour=23", "date=2030-01-05", "date=2030-01-04", "date=2030-01-03")
	// From then on the two newest hours, and the backlog goes on a day a round.
	w.clock = start.Add(time.Minute)
	round(true, "date=2030-01-05/hour=00", "date=2030-01-04/hour=23", "date=2030-01-02")
	if n := w.number("SELECT count() FROM lake.loaded"); n != 0 {
		t.Fatalf("%d files are loaded before the backlog has come to their day", n)
	}
	// The day with the files: the round loads them, and lists the day once more to see it done.
	round(true, "date=2030-01-05/hour=00", "date=2030-01-04/hour=23", "date=2030-01-01")
	if n := w.number("SELECT count() FROM lake.loaded"); n != 3 {
		t.Fatalf("%d files are loaded after the backlog's last day, wanted 3", n)
	}
	round(true, "date=2030-01-05/hour=00", "date=2030-01-04/hour=23", "date=2030-01-01")
	// Nothing is left: the loader may sleep.
	round(false, "date=2030-01-05/hour=00", "date=2030-01-04/hour=23")
	// A quarter of an hour later both young days are listed whole again.
	w.clock = start.Add(16 * time.Minute)
	round(false, "date=2030-01-05/hour=00", "date=2030-01-04/hour=23", "date=2030-01-05", "date=2030-01-04")
	// A day later every day of the backlog is listed again: a file can come late.
	w.clock = start.Add(25 * time.Hour)
	round(true, "date=2030-01-06/hour=01", "date=2030-01-06/hour=00", "date=2030-01-06", "date=2030-01-05", "date=2030-01-04")

	var report healthReport
	report.read(context.Background(), w.boss(), w.clock)
	if len(report.Problems) != 0 || report.BehindMinutes != 0 {
		t.Errorf("after rounds that loaded all: %+v", report)
	}
}

// The fast tables hold the newest days. An older day is read from the bucket, through the same view.
// A day that takes long does not keep the newest hour waiting: it goes on for a while in each round, and a file of
// the newest hour is loaded before the next part of it.
func TestAWholeDayIsLoadedInPartsAndTheNewestHourComesBeforeEach(t *testing.T) {
	w := newWorld(t)
	w.clock = w.set.since.Add(9*time.Hour + 30*time.Minute)
	for hour := range 10 {
		w.put("a", "ticker", 60*hour, madeUp(t, "ticker", 60*hour, 0))
	}
	l := w.loader()
	if err := l.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	// Each file takes a little less than a whole day gets in one round, so that two fit.
	l.db.before = func(statement string) error {
		if strings.HasPrefix(statement, "INSERT INTO lake.loaded_fast ") {
			w.clock = w.clock.Add(dayFor - time.Second)
		}
		return nil
	}
	hours := func() string {
		return strings.ReplaceAll(w.ask("SELECT toUInt8(extract(src_key, 'hour=([0-9]+)')) AS hour FROM lake.loaded ORDER BY hour DESC"), "\n", " ")
	}
	round := func(want string) {
		t.Helper()
		worked, err := l.round(context.Background())
		if err != nil {
			t.Fatal(explain(err))
		}
		if got := hours(); got != want || !worked {
			t.Errorf("after the round the hours %q are loaded (work left: %v), wanted %q", got, worked, want)
		}
	}
	round("9 8 7 6")
	late := 60*9 + 20
	w.put("a", "ticker", late, madeUp(t, "ticker", late, 0))
	round("9 9 8 7 6 5 4")
	round("9 9 8 7 6 5 4 3 2")
	round("9 9 8 7 6 5 4 3 2 1 0")
	if said, err := w.check(); err != nil {
		t.Errorf("the check of the day: %v\n%s", err, said)
	}
}

// What the match list says shuts rows of other streams, so its source comes before the tape.
func TestTheSourceWithAMatchListComesFirst(t *testing.T) {
	l := newLoader(settings{nodes: []string{"a"}}, "test")
	var names []string
	for _, s := range l.inOrder() {
		names = append(names, s.name)
	}
	if strings.Join(names, " ") != "poly tape coins reference past" {
		t.Errorf("the sources come in the order %v", names)
	}
}

func TestOldDaysLeaveTheFastDiskAndStayInTheView(t *testing.T) {
	w := newWorld(t)
	w.put("a", "books-00", 0, madeUp(t, "books-00", 0, 0))
	w.put("a", "ticker", 0, madeUp(t, "ticker", 0, 0))
	w.load()
	count := func(table string) uint64 { return w.number("SELECT count() FROM " + table) }
	changes, quotes := count("lake_sealed.book_changes")+count("lake.book_changes"), count("lake.quotes")
	if changes == 0 || quotes == 0 || count("lake.book_changes_fast") != count("lake.book_changes") {
		t.Fatalf("the made-up files were to give book changes and quotes on the fast disk")
	}
	views := func() string {
		return w.ask("SELECT count(), sum(cityHash64(*)) FROM lake.book_changes") + " " + w.ask("SELECT count(), sum(cityHash64(*)) FROM lake.book_full") + " " +
			w.ask("SELECT count(), sum(cityHash64(*)) FROM lake.quotes") + " " + w.ask("SELECT count(), sum(cityHash64(*)) FROM lake.notes")
	}
	before := views()

	// Twenty days later the books' day is older than their 14 days, and the quotes' day is not.
	w.clock = w.clock.Add(20 * 24 * time.Hour)
	w.load()
	if n := count("lake.book_changes_fast") + count("lake.book_full_fast") + count("lake_sealed.book_changes_fast"); n != 0 {
		t.Errorf("%d rows of the books are on the fast disk after 20 days, wanted none", n)
	}
	if n := count("lake.quotes_fast"); n != quotes {
		t.Errorf("%d quotes are on the fast disk after 20 days, wanted all %d", n, quotes)
	}
	if after := views(); after != before {
		t.Errorf("the views give other rows after 20 days:\n  has    %s\n  wanted %s", after, before)
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check of a day that has left the fast disk in part: %v\n%s", err, said)
	}

	// A file of the old day that comes late goes to the bucket only, and the view has its rows.
	late := madeUp(t, "books-00", 5, 0)
	w.put("a", "books-00", 5, late)
	w.load()
	if n := count("lake.book_changes_fast") + count("lake.book_full_fast"); n != 0 {
		t.Errorf("%d rows of a late file of an old day went to the fast disk", n)
	}
	if n := count("lake_sealed.book_changes") + count("lake.book_changes"); n != 2*changes {
		t.Errorf("the view has %d book changes after the late file, wanted %d", n, 2*changes)
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check after a late file: %v\n%s", err, said)
	}

	// After 100 days nothing of the day is on the fast disk, and nothing is lost.
	w.clock = w.clock.Add(80 * 24 * time.Hour)
	w.load()
	if n := count("lake.quotes_fast") + count("lake.notes_fast") + count("lake_sealed.notes_fast"); n != 0 {
		t.Errorf("%d rows are on the fast disk after 100 days, wanted none", n)
	}
	if n := count("lake.quotes"); n != quotes {
		t.Errorf("the view has %d quotes after 100 days, wanted %d", n, quotes)
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check of a day that has left the fast disk: %v\n%s", err, said)
	}
}

// The door's logins read an old day through the view, so through a table with ENGINE = S3 that
// the loader made with the machine's own role. ClickHouse 26.12 allows that only to a login
// whose settings say so, and the logins of the door cannot choose a setting themselves.
func TestALoginOfTheDoorReadsADayThatLeftTheFastDisk(t *testing.T) {
	w := newWorld(t)
	w.put("a", "ticker", 0, madeUp(t, "ticker", 0, 0))
	w.load()
	w.clock = w.clock.Add(100 * 24 * time.Hour)
	w.load()
	quotes := w.number("SELECT count() FROM lake.quotes")
	if quotes == 0 || w.number("SELECT count() FROM lake.quotes_fast") != 0 {
		t.Fatal("the quotes were to be in the bucket only")
	}
	door, err := os.ReadFile("door/door.sh")
	if err != nil {
		t.Fatal(err)
	}
	const setting = "s3_allow_server_credentials_in_user_queries = 1 CONST"
	if !strings.Contains(string(door), setting) {
		t.Errorf("apps/lake/door/door.sh no longer gives its logins %q: they cannot read a day that left the fast disk", setting)
	}
	read := func(login, profile string) (uint64, error) {
		for _, statement := range []string{
			"CREATE SETTINGS PROFILE " + login + " SETTINGS " + profile,
			"CREATE USER " + login + " IDENTIFIED WITH plaintext_password BY 'made-up' SETTINGS PROFILE " + login,
			"GRANT SELECT ON lake.quotes TO " + login, "GRANT SELECT ON lake.quotes_fast TO " + login, "GRANT SELECT ON lake.quotes_older TO " + login,
		} {
			w.spoil(statement)
		}
		var rows []struct {
			N uint64 `json:"n"`
		}
		db := &clickhouse{address: w.set.clickhouseURL, user: login, password: "made-up", name: reads + login}
		if err := db.rows(context.Background(), "", "SELECT count() AS n FROM lake.quotes", &rows); err != nil {
			return 0, err
		}
		return rows[0].N, nil
	}
	if n, err := read("with_it", "readonly = 1, "+setting); err != nil || n != quotes {
		t.Errorf("a login with the door's settings read %d of %d quotes: %v", n, quotes, err)
	}
	if _, err := read("without_it", "readonly = 1"); err == nil || !strings.Contains(err.Error(), "ACCESS_DENIED") {
		t.Errorf("a login without the setting was to be refused, so that this test shows what the setting is for: %v", err)
	}
}

// One file that ClickHouse cannot read: every other file is loaded, of its stream and hour and
// of the days before, and `lake health` names the file.
func TestAFileThatCannotBeReadStopsNothingButItself(t *testing.T) {
	w := newWorld(t)
	zipped := func(lines []string) []byte { return compressed(t, []byte(strings.Join(lines, "\n")+"\n")) }
	for day := range 3 {
		w.putOn(day, "a", "ticker", 0, ".tsv.zst", zipped(madeUp(t, "ticker", 0, 0)))
	}
	whole := zipped(madeUp(t, "trades", 0, 0))
	// Not a file that a crash cut off: those have another name. This one is broken.
	broken := w.putOn(2, "a", "trades", 0, ".tsv.zst", whole[:len(whole)-5])
	w.putOn(2, "a", "trades", 5, ".tsv.zst", zipped(madeUp(t, "trades", 5, 0)))
	w.clock = w.set.since.Add(5*24*time.Hour + 10*time.Minute)
	l := w.loader()
	if err := l.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	for range 12 {
		if _, err := l.round(context.Background()); err != nil {
			t.Fatal(explain(err))
		}
		w.clock = w.clock.Add(time.Minute)
	}
	loaded := w.ask("SELECT replaceRegexpOne(src_key, '^.*(date=[0-9-]+).*(stream=[a-z0-9-]+)/.*$', '\\1 \\2') FROM lake.loaded ORDER BY src_key")
	want := "date=2030-01-01 stream=ticker\ndate=2030-01-02 stream=ticker\ndate=2030-01-03 stream=ticker\ndate=2030-01-03 stream=trades"
	if loaded != want {
		t.Errorf("after 12 rounds these files are loaded:\n%s\nwanted:\n%s", loaded, want)
	}
	if n := w.number("SELECT count() FROM lake.loaded WHERE src_key = " + text(broken.key)); n != 0 {
		t.Error("the broken file counts as loaded")
	}
	// The day of the broken file comes again, now and then, and after three tries health says so.
	for range 3 {
		w.clock = w.clock.Add(retryEvery + time.Minute)
		if _, err := l.round(context.Background()); err != nil {
			t.Fatal(explain(err))
		}
	}
	var report healthReport
	report.read(context.Background(), w.boss(), w.clock)
	if len(report.Problems) != 1 || !strings.Contains(report.Problems[0], "2030-01-03 00 trades failed") {
		t.Errorf("lake health was to name the stream and hour with the file that cannot be read: %+v", report)
	}
	if said, err := w.checkDay(w.set.since.AddDate(0, 0, 2)); err == nil || !strings.Contains(said, "nothing is loaded of the five minutes from 00:00") && !strings.Contains(said, broken.key) {
		t.Errorf("the check of the day with the broken file was to end with 1 and name it: %v\n%s", err, said)
	}
}

// Where one node is picked for the hour, a node whose file cannot be read is not the one.
func TestANodeWhoseFileCannotBeReadIsNotTheHoursNode(t *testing.T) {
	w := newWorld(t)
	whole := compressed(t, []byte(strings.Join(madeUp(t, "ticker", 0, 0), "\n")+"\n"))
	// Node a comes first by its name and would be taken when both are as good.
	w.putAs("a", "ticker", 0, ".tsv.zst", whole[:len(whole)-5])
	w.put("b", "ticker", 0, madeUp(t, "ticker", 0, 1))
	w.put("a", "ticker", 5, madeUp(t, "ticker", 5, 0))
	l := w.loader()
	if err := l.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	for try, wantWork := range []bool{true, false} {
		worked, failures, err := l.pass(context.Background(), scope{day: l.today(), hour: -1})
		if err != nil {
			t.Fatal(explain(err))
		}
		if worked != wantWork || failures != 1 {
			t.Errorf("pass %d worked: %v with %d failures, wanted %v and 1: %v", try+1, worked, failures, wantWork, l.failed)
		}
	}
	// All of node b, and of node a the five minutes that b has no file of.
	if got := w.ask("SELECT concat(node, ' ', toString(count())) FROM lake.quotes GROUP BY node ORDER BY node"); !strings.HasPrefix(got, "a ") || !strings.Contains(got, "\nb ") {
		t.Errorf("the quotes come from these nodes: %q, wanted rows of a and of b", got)
	}
	if n := w.number("SELECT count() FROM lake.loaded"); n != 2 {
		t.Errorf("%d files are loaded, wanted the whole one of each node", n)
	}
}

// The window of the fast tables is made wider after days were loaded that lay outside it: the
// loader fills those days from the bucket, and no view loses a row at any moment.
func TestAWiderFastWindowIsFilledFromTheBucket(t *testing.T) {
	w := newWorld(t)
	w.set.fastBookDays = 0
	w.put("a", "books-00", 0, madeUp(t, "books-00", 0, 0))
	w.put("a", "ticker", 0, madeUp(t, "ticker", 0, 0))
	w.load()
	count := func(table string) uint64 { return w.number("SELECT count() FROM " + table) }
	books := func(part string) uint64 {
		return count("lake.book_changes"+part) + count("lake_sealed.book_changes"+part) + count("lake.book_full"+part) + count("lake_sealed.book_full"+part)
	}
	all := books("")
	if all == 0 || books("_fast") != 0 || books("_older") != all {
		t.Fatalf("the books were to lie in the bucket only: %d rows, %d of them on the fast disk", all, books("_fast"))
	}
	if said, err := w.check(); err != nil {
		t.Fatalf("the check with the books in the bucket only: %v\n%s", err, said)
	}
	w.set.fastBookDays = 14
	// Before the loader has started with the wider window, the check reads what is there.
	if said, err := w.check(); err != nil {
		t.Errorf("the check before the loader has filled the wider window: %v\n%s", err, said)
	}
	w.load()
	if books("") != all || books("_fast") != all {
		t.Errorf("after the window was made wider the views give %d rows of the books and the fast tables %d, wanted %d and %d", books(""), books("_fast"), all, all)
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check after the window was made wider: %v\n%s", err, said)
	}
	wider := w.picture()
	// A third start changes nothing.
	if w.load() {
		t.Error("a start after the window was filled found work")
	}
	sameLake(t, "a third start", w.picture(), wider)
	// The same lake as one that had the wider window from its first day.
	w.empty()
	w.load()
	sameLake(t, "the window was made wider later", wider, w.picture())
	// And narrower again: the rows leave the fast disk and stay in the views.
	w.set.fastBookDays = 0
	w.load()
	if books("") != all || books("_fast") != 0 {
		t.Errorf("after the window was made narrower the views give %d rows of the books and the fast tables %d, wanted %d and 0", books(""), books("_fast"), all)
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check after the window was made narrower: %v\n%s", err, said)
	}
}

// Both recorders are healthy, and a round lists the files while one node's newest is still on
// its way. No file is loaded to be taken out a round later: `began` would name it.
func TestAnHourKeepsItsNodeWhenTheOtherNodesFileIsListedFirst(t *testing.T) {
	w := newWorld(t)
	start := time.Unix(0, int64(testdataStart)).UTC()
	// A start of the loader forgets its notes of what began, so the statements are counted.
	begun := map[string]int{}
	load := func() {
		l := w.loader()
		l.db.before = func(statement string) error {
			if strings.HasPrefix(statement, "INSERT INTO lake_load.began") && strings.Contains(statement, "'began'") {
				for _, node := range []string{"a", "b"} {
					if strings.Contains(statement, "/node="+node+"/") {
						begun[node]++
					}
				}
			}
			return nil
		}
		if _, err := everything(context.Background(), l); err != nil {
			t.Fatal(explain(err))
		}
	}
	for slot := range 4 {
		minute := slot * 5
		// Just after the five minutes ended: their files are put up now.
		w.clock = start.Add(time.Duration(minute+5)*time.Minute + 10*time.Second)
		first, second := "b", "a"
		if slot%2 == 1 {
			first, second = "a", "b"
		}
		w.put(first, "ticker", minute, madeUp(t, "ticker", minute, 0))
		load()
		w.put(second, "ticker", minute, madeUp(t, "ticker", minute, 0))
		load()
	}
	if begun["a"] != 0 || begun["b"] != 4 {
		t.Errorf("four files from each of two healthy nodes: %d loads of node a's files and %d of node b's, wanted 0 and 4: b had the hour's first file", begun["a"], begun["b"])
	}
	if got := w.ask("SELECT uniqExact(src_key), uniqExact(extract(toString(src_key), '/node=([^/]+)/')) FROM lake.loaded"); got != "4\t1" {
		t.Errorf("lake.loaded names %q (files, nodes), wanted 4 files of 1 node", got)
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check: %v\n%s", err, said)
	}
}
