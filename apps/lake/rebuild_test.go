package main

import (
	"context"
	"slices"
	"strings"
	"testing"
)

// loseTheDisk takes away all that ClickHouse holds. The bucket stays.
func (w *world) loseTheDisk() {
	w.t.Helper()
	for _, database := range []string{open.database, sealed.database, ownDB, workDB(0)} {
		w.spoil("DROP DATABASE IF EXISTS " + database + " SYNC")
	}
}

func TestRebuildMakesTheFastTablesFromTheBucket(t *testing.T) {
	w := newWorld(t)
	w.first()
	w.load()
	want := w.picture()

	w.loseTheDisk()
	w.rebuild()
	sameLake(t, "after the disk was lost and rebuilt", w.picture(), want)
	if said, err := w.check(); err != nil {
		t.Errorf("the check after a rebuild: %v\n%s", err, said)
	}
	// The loader goes on from there and loads nothing again.
	l := w.loader()
	loads := 0
	l.db.before = func(statement string) error {
		if strings.HasPrefix(statement, "INSERT INTO FUNCTION s3(") {
			loads++
		}
		return nil
	}
	if _, err := everything(context.Background(), l); err != nil {
		t.Fatal(explain(err))
	}
	if loads != 0 {
		t.Errorf("the loader wrote %d Parquet objects after a rebuild, and every file was loaded", loads)
	}
	sameLake(t, "after a rebuild and a start", w.picture(), want)
}

// A loader died in the middle of a file, and then the disk was lost: the bucket holds Parquet
// of a file that `loaded` does not name. A rebuild leaves its rows out, and the next start takes
// the file out whole and loads it again.
func TestRebuildLeavesOutAFileThatDidNotEnd(t *testing.T) {
	w := newWorld(t)
	w.first()
	w.load()
	want := w.picture()

	rows := w.s3.names(lakeBucket + "/v1/loaded/")
	if len(rows) != 3 {
		t.Fatalf("three files are loaded, and `loaded` has %d objects", len(rows))
	}
	var half string
	for _, object := range rows {
		if strings.Contains(object, "trades.b.") {
			half = object
		}
	}
	w.s3.remove(half)
	w.loseTheDisk()
	w.rebuild()
	if n := w.number("SELECT count() FROM lake.loaded"); n != 2 {
		t.Errorf("`loaded` names %d files after the rebuild, wanted 2", n)
	}
	if n := w.rowsOf("_fast")["tape/v1/node=b/date=2030-01-01/hour=00/stream=trades/1893456600000000007.tsv.zst"]; n != 0 {
		t.Errorf("the fast tables hold %d rows of the file that did not end", n)
	}
	w.load()
	sameLake(t, "after a rebuild and a start", w.picture(), want)
}

// The same of a day that only the bucket holds: no fast table takes its rows, and its half file would be read by
// every view for good.
func TestRebuildFindsAFileThatDidNotEndOnADayThatLeftTheFastDisk(t *testing.T) {
	w := newWorld(t)
	w.first()
	w.load()
	w.set.fastDays, w.set.fastBookDays = 2, 2
	w.clock = w.clock.AddDate(0, 0, 7)
	w.load()
	want := w.picture()
	if n := w.number("SELECT count() FROM lake.trades_fast"); n != 0 {
		t.Fatalf("the day was to leave the fast disk, and %d of its trades lie there", n)
	}

	for _, object := range w.s3.names(lakeBucket + "/v1/loaded/") {
		if strings.Contains(object, "trades.b.") {
			w.s3.remove(object)
		}
	}
	w.loseTheDisk()
	w.rebuild()
	if got := w.ask("SELECT DISTINCT src_key FROM lake_load.began"); got != "tape/v1/node=b/date=2030-01-01/hour=00/stream=trades/1893456600000000007.tsv.zst" {
		t.Errorf("a rebuild notes that %q began and did not end", got)
	}
	w.load()
	sameLake(t, "after a rebuild and a start", w.picture(), want)
}

// ClickHouse refuses a statement that writes into more than a hundred days at once.
func TestRebuildOfALakeWithMoreThanAHundredDays(t *testing.T) {
	w := newWorld(t)
	w.first()
	w.load()
	w.spoil("INSERT INTO FUNCTION s3(" + text(w.set.url(lakeBucket, "v1/loaded/date=2030-01-02/hour=00/made-up.parquet")) + ", 'Parquet') " +
		"SELECT concat('tape/v1/node=a/date=', toString(toDate('2030-01-02') + number), '/hour=00/stream=trades/1.tsv.zst') AS src_key, " +
		"etag, lines, blank, rows, unknown_fields, ms, version FROM lake.loaded_fast CROSS JOIN numbers(120) LIMIT 1 BY number")
	w.loseTheDisk()
	w.rebuild()
	if n := w.number("SELECT count() FROM lake.loaded"); n != 123 {
		t.Errorf("`loaded` names %d files after the rebuild, wanted 123", n)
	}
}

// A fast table is never changed under the rows it holds. When ../sql gives other columns, the
// loader does not start and names the command that makes the table anew.
func TestAStartNamesRebuildWhenATableHasOtherColumns(t *testing.T) {
	w := newWorld(t)
	w.first()
	w.load()
	want := w.picture()
	w.spoil("ALTER TABLE lake.quotes_fast DROP COLUMN extra")
	err := w.loader().start(context.Background())
	if err == nil || !strings.Contains(err.Error(), "lake.quotes_fast has other columns") || !strings.Contains(err.Error(), "lake rebuild") {
		t.Fatalf("a start over a table with other columns: %v", err)
	}
	w.rebuild()
	w.load()
	sameLake(t, "after the rebuild", w.picture(), want)
}

// A number that gets more decimals is the one change that a table takes in its place: a rebuild takes the lake away for
// hours, and no row's number changes.
func TestAStartGivesANumberMoreDecimals(t *testing.T) {
	w := newWorld(t)
	w.first()
	w.load()
	want := w.picture()
	w.spoil("ALTER TABLE lake.index_1s_fast MODIFY COLUMN value Nullable(Decimal(38, 8)), MODIFY COLUMN avg_60s Nullable(Decimal(38, 8))")
	w.load()
	sameLake(t, "after a start over fewer decimals", w.picture(), want)
	if got := w.ask("SELECT groupUniqArray(type) FROM system.columns WHERE table = 'index_1s_fast' AND name IN ('value', 'avg_60s')"); got != "['Nullable(Decimal(38, 18))']" {
		t.Errorf("the columns are %s", got)
	}
}

func TestOnlyMoreDecimalsAreTakenInPlace(t *testing.T) {
	const has = "`a` Int64, `b` Nullable(Decimal(38, 8)), `c` Decimal(38, 4)"
	for want, wider := range map[string][]string{
		"`a` Int64, `b` Nullable(Decimal(38, 18)), `c` Decimal(38, 4)":  {"`b` Nullable(Decimal(38, 18))"},
		"`a` Int64, `b` Nullable(Decimal(38, 18)), `c` Decimal(38, 18)": {"`b` Nullable(Decimal(38, 18))", "`c` Decimal(38, 18)"},
		"`a` Int64, `b` Nullable(Decimal(38, 6)), `c` Decimal(38, 4)":   nil,
		"`a` Int64, `b` Decimal(38, 18), `c` Decimal(38, 4)":            nil,
		"`a` UInt64, `b` Nullable(Decimal(38, 18)), `c` Decimal(38, 4)": nil,
		"`a` Int64, `d` Nullable(Decimal(38, 18)), `c` Decimal(38, 4)":  nil,
		"`a` Int64, `b` Nullable(Decimal(38, 18))":                      nil,
	} {
		if got := widened(has, want); !slices.Equal(got, wider) {
			t.Errorf("%s: %q, wanted %q", want, got, wider)
		}
	}
}

// The loader puts a view where a table of the same name would be. It never does that to a
// table that it did not make.
func TestAStartLeavesATableAloneThatHasTheNameOfAView(t *testing.T) {
	w := newWorld(t)
	w.first()
	w.spoil("CREATE DATABASE lake")
	w.spoil("CREATE TABLE lake.quotes (recv_ns Int64) ENGINE = MergeTree ORDER BY recv_ns")
	w.spoil("INSERT INTO lake.quotes VALUES (7)")
	for _, begin := range []func(*loader) error{
		func(l *loader) error { return l.start(context.Background()) },
		func(l *loader) error { return l.rebuild(context.Background()) },
	} {
		err := begin(w.loader())
		if err == nil || !strings.Contains(err.Error(), "lake.quotes is there with the engine MergeTree") {
			t.Fatalf("a start over a table with the name of a view: %v", err)
		}
		if got := w.ask("SELECT recv_ns FROM lake.quotes"); got != "7" {
			t.Fatalf("the table that the loader did not make holds %q, wanted its one row", got)
		}
		if others := w.ask("SELECT name FROM system.tables WHERE database = 'lake' AND name != 'quotes'"); others != "" {
			t.Errorf("the loader made tables beside the one that was in its way: %s", others)
		}
	}
	// A loader that cannot start says so where `lake health` reads it.
	l := w.loader()
	l.tell(context.Background(), "the loader could not start or end a round 3 times in a row: made up")
	var report healthReport
	report.read(context.Background(), w.boss(), w.clock)
	if len(report.Problems) != 1 || !strings.Contains(report.Problems[0], "3 times in a row") {
		t.Errorf("the health of a loader that cannot start: %+v", report)
	}
}
