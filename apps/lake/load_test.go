package main

import (
	"fmt"
	"strings"
	"testing"
)

func TestEveryLineIsOneRowOnce(t *testing.T) {
	w := newWorld(t)
	lines := w.corpus()
	if !w.load() {
		t.Fatal("the loader found nothing to do in a bucket full of files")
	}
	// One node for each stream and hour, and both for trades.
	loaded := strings.Split(w.ask("SELECT src_key FROM lake.loaded ORDER BY src_key"), "\n")
	if len(loaded) != len(lines) {
		t.Errorf("%d files are loaded, wanted %d", len(loaded), len(lines))
	}
	for _, key := range loaded {
		if _, wanted := lines[key]; !wanted {
			t.Errorf("%s is loaded, and the other node's file was to be taken", key)
		}
	}
	for _, part := range []string{"_fast", "_older", ""} {
		rows := w.rowsOf(part)
		for key, want := range lines {
			if rows[key] != want {
				t.Errorf("%s has %d lines that are not empty and %d rows in the tables' part %q", key, want, rows[key], part)
			}
		}
		if len(rows) != len(lines) {
			t.Errorf("the tables' part %q holds rows of %d files, wanted %d", part, len(rows), len(lines))
		}
	}
	for key, want := range lines {
		if got, want := w.ask("SELECT lines - blank, rows FROM lake.loaded WHERE src_key = "+text(key)), fmt.Sprintf("%d\t%d", want, want); got != want {
			t.Errorf("`loaded` says %q of %s, wanted %q", got, key, want)
		}
	}
	before := w.picture()
	if !strings.Contains(before, "began and not ended\t0\n") {
		t.Errorf("a file began and did not end:\n%s", before)
	}
	// The fast part, the bucket and the view hold the same rows of every table.
	rows := map[string]string{}
	for _, line := range strings.Split(before, "\n") {
		if table, rest, found := strings.Cut(line, "\t"); found {
			rows[table] = rest
		}
	}
	for table, fast := range rows {
		table, isFast := strings.CutSuffix(table, "_fast")
		if isFast && (rows[table+"_older"] != fast || rows[table] != fast) {
			t.Errorf("%s: the fast table has %q, the Parquet %q and the view %q (rows, a hash of them, lines)", table, fast, rows[table+"_older"], rows[table])
		}
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check of a day that is loaded whole: %v\n%s", err, said)
	}
	// A second start finds nothing to do and changes nothing.
	if w.load() {
		t.Error("a second start found work")
	}
	if after := w.picture(); after != before {
		t.Errorf("a second start changed the lake.\nbefore:\n%s\nafter:\n%s", before, after)
	}
}
