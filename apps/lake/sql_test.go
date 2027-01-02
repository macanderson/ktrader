package main

import "testing"

// The hash of ../sql as this program was written for it.
const sqlKnown = "d5d8eeff9534b9a9"

func TestAChangeOfTheSQLIsSeen(t *testing.T) {
	if got := sqlHash(); got != sqlKnown {
		t.Errorf(`apps/lake/sql has changed: its hash is %q and this test knows %q.
When a line now gives other rows than before, raise "conversion" of its source in sources.go: the loader then converts every file of it again, newest first. Where the rows of single streams change, "streamConversion" has only their files converted.
When a table has other columns (more decimals of a number are none: widened in tables.go), "lake rebuild" has to run on the server before the loader starts: say so in the pull request.
Then put the new hash here.`, got, sqlKnown)
	}
}
