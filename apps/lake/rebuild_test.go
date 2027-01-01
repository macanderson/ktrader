package main

import (
	"context"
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
