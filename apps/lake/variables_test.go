// The questions of the variables (packages/live/src/variables/lake) on a lake that the loader filled, asked as the
// login that the nightly job has. They name the files that they read by `lakeKey`, so a change of that name has to
// fail here. sql/variables.test.mjs has what the rows look like.
package main

import (
	"fmt"
	"maps"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

// A question about ten minutes costs the same however many days the lake has: it lists nothing and opens the files of
// those minutes alone. The view `lake.book_changes` opens every file of the books, because none lies on the fast disk.
func TestTheVariablesOpenTheFilesOfTheirMinutesAlone(t *testing.T) {
	w := newWorld(t)
	w.set.fastBookDays = 0
	const day = 24 * 60
	for days := range 3 {
		for _, minute := range []int{0, 5, 10, 15, 60} {
			at := days*day + minute
			for stream, node := range map[string]string{"books-00": "a", "index": "a", "trades": "b"} {
				w.put(node, stream, at, madeUp(t, stream, at, 0))
			}
		}
	}
	w.putAs("a", "trades", day+5, ".cut.tsv.zst", compressed(t, []byte(strings.Join(madeUp(t, "trades", day+5, 1), "\n")+"\n")))
	w.clock = w.clock.Add(3 * 24 * time.Hour)
	w.load()
	w.opens()

	from := testdataStart + uint64(24*time.Hour+5*time.Minute)
	until := from + uint64(10*time.Minute)
	ask := func(file, asset string) (rows []string, read []string) {
		said, err := os.ReadFile("../../packages/live/src/variables/lake/" + file)
		if err != nil {
			t.Fatal(err)
		}
		question := strings.NewReplacer("{asset:String}", text(asset), "{from_ns:UInt64}", fmt.Sprintf("toUInt64(%d)", from),
			"{until_ns:UInt64}", fmt.Sprintf("toUInt64(%d)", until)).Replace(string(said))
		w.s3.mu.Lock()
		w.s3.read = map[string]bool{}
		w.s3.mu.Unlock()
		answer := w.reads("judge", "SELECT table, src_key, src_line FROM (\n"+question+"\n) ORDER BY ALL")
		w.s3.mu.Lock()
		defer w.s3.mu.Unlock()
		return strings.Split(answer, "\n"), slices.Sorted(maps.Keys(w.s3.read))
	}
	for _, c := range []struct {
		file, asset string
		tables      []string
	}{
		{"market-rows.sql", "KXMADEUP", []string{"book_changes", "book_full", "trades", "notes"}},
		{"index-rows.sql", "MADEUP_RTI", []string{"index_1s"}},
	} {
		var wanted []string
		for _, table := range c.tables {
			of := map[string]string{
				"trades":   "trades_heard WHERE trade_id != '' AND startsWith(ticker, 'KXMADEUP-')",
				"notes":    "notes WHERE (stream = 'trades' OR startsWith(stream, 'books-')) AND event IN ('connected', 'disconnected', 'gap', 'subscribed')",
				"index_1s": "index_1s WHERE index_id = 'MADEUP_RTI'",
			}[table]
			if of == "" {
				of = table + " WHERE startsWith(ticker, 'KXMADEUP-')"
			}
			rows := w.ask(fmt.Sprintf("SELECT '%s', src_key, src_line FROM lake.%s AND recv_ns >= %d AND recv_ns < %d", table, of, from, until))
			if rows == "" {
				t.Fatalf("the made-up lake has no row of %s in these minutes", table)
			}
			wanted = append(wanted, strings.Split(rows, "\n")...)
		}
		rows, read := ask(c.file, c.asset)
		slices.Sort(wanted)
		slices.Sort(rows)
		if !slices.Equal(rows, wanted) {
			t.Errorf("%s gives %d rows and the views %d:\n%s\n\n%s", c.file, len(rows), len(wanted), strings.Join(rows, "\n"), strings.Join(wanted, "\n"))
		}
		for _, name := range read {
			if !strings.Contains(name, "/date=2030-01-02/hour=00/") || strings.Contains(name, fmt.Sprint("a.", testdataStart+uint64(24*time.Hour)+7)) {
				t.Errorf("%s asked the bucket for %s", c.file, name)
			}
		}
		if len(read) == 0 {
			t.Errorf("%s read nothing from the bucket", c.file)
		}
		t.Logf("%s: %d objects asked for, of %d", c.file, len(read), len(w.s3.names(lakeBucket+"/v1/")))
	}
}
