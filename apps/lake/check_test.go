package main

import (
	"bytes"
	"context"
	"errors"
	"regexp"
	"strings"
	"testing"
	"time"
)

// settingsOf hands the world's settings to the program as the server's launcher does, with a
// made-up list of what is kept shut.
func (w *world) settingsOf(t *testing.T) {
	for name, value := range map[string]string{
		"LAKE_SEALED":    listFile(t, madeUpList),
		"CLICKHOUSE_URL": w.set.clickhouseURL, "CLICKHOUSE_USER": w.set.user, "CLICKHOUSE_PASSWORD": w.set.password,
		"LAKE_BUCKET": lakeBucket, "TAPE_BUCKET": rawBucket, "MARKET_BUCKET": marketBucket, "DOCUMENTS_BUCKET": documentsBucket, "LAKE_BOTS_SINCE": "2030-01-01", "REGION": "made-up", "LAKE_S3": w.s3.URL,
		"LAKE_SINCE": "2030-01-01", "LAKE_PAST_SINCE": "2030-01-01", "LAKE_WORKERS": "1", "LAKE_NODES": "", "LAKE_FAST_DAYS": "", "LAKE_FAST_BOOK_DAYS": "",
	} {
		t.Setenv(name, value)
	}
}

// listOf writes lines as a list of what is kept shut, in the form of the real one.
func listOf(lines []sealLine) string {
	text := "series\tfrom\topens_when\tsource\n"
	for _, line := range lines {
		series := line.series
		if line.begins {
			series += "*"
		}
		text += series + "\t" + line.from.UTC().Format("2006-01-02T15:04:05Z") + "\ta made-up test has run\ta made-up plan\n"
	}
	return text
}

func (w *world) rebuild() {
	w.t.Helper()
	if err := w.loader().rebuild(context.Background()); err != nil {
		w.t.Fatal(explain(err))
	}
}

func (w *world) spoil(statement string) {
	w.t.Helper()
	if err := w.boss().run(context.Background(), statement); err != nil {
		w.t.Fatal(explain(err))
	}
}

func TestCheckEndsWithOneWhenLinesAndRowsDiffer(t *testing.T) {
	w := newWorld(t)
	// As the program has them.
	w.only = nil
	w.first()
	w.load()
	w.settingsOf(t)
	// The list that the world's loader had: the check sorts every row by its list once more.
	t.Setenv("LAKE_SEALED", listFile(t, listOf(w.seal)))
	// The program itself, as `lake check 2030-01-01` runs it.
	program := func() (code int, said string) {
		var out bytes.Buffer
		code, _ = exit(context.Background(), command(context.Background(), []string{"check", "2030-01-01"}, &out))
		return code, out.String()
	}
	same := func(when string) {
		t.Helper()
		if code, said := program(); code != 0 || !strings.Contains(said, "nothing differs") {
			t.Fatalf("%s: the check ended with %d:\n%s", when, code, said)
		}
	}
	differ := func(when, names string) {
		t.Helper()
		code, said := program()
		if code != 1 {
			t.Errorf("%s: the check ended with %d, wanted 1:\n%s", when, code, said)
		}
		if !strings.Contains(said, names) {
			t.Errorf("%s: the check was to say %q:\n%s", when, names, said)
		}
		if !strings.Contains(said, "streams and hours differ") {
			t.Errorf("%s: the check was to end with how many streams and hours differ:\n%s", when, said)
		}
	}
	same("a day that is loaded whole")
	if said := func() string { _, said := program(); return said }(); !strings.Contains(said, "3 files of 2 streams and hours, 35 lines that are not empty, 35 rows") {
		t.Errorf("the check was to count 3 files, 35 lines and 35 rows:\n%s", said)
	}
	want := w.picture()

	w.spoil("ALTER TABLE lake.trades_fast DELETE WHERE src_line = (SELECT min(src_line) FROM lake.trades_fast) SETTINGS mutations_sync = 2")
	differ("a row is gone from a fast table", "2030-01-01 00 trades: ")
	w.rebuild()
	same("after a rebuild")

	w.spoil("INSERT INTO lake.quotes_fast SELECT * FROM lake.quotes_fast")
	differ("rows are twice in a fast table", "lake.quotes has 4 rows of tape/v1/node=a/date=2030-01-01/hour=00/stream=ticker/1893456000000000007.tsv.zst in Parquet and 8 in the fast table")
	w.rebuild()
	same("after a second rebuild")
	sameLake(t, "after two rebuilds", w.picture(), want)

	objects := w.s3.names(lakeBucket + "/v1-sealed/trades/")
	if len(objects) != 1 {
		t.Fatalf("one Parquet object of the trades that are kept shut, found %v", objects)
	}
	body, _ := w.s3.get(objects[0])
	w.s3.remove(objects[0])
	differ("a Parquet object is gone", "lake_sealed.trades has 0 rows of tape/v1/node=b/date=2030-01-01/hour=00/stream=trades/1893456600000000007.tsv.zst in Parquet and 6 in the fast table")
	w.s3.put(objects[0], body)
	same("the object is back")

	twice := strings.TrimSuffix(objects[0], ".parquet") + ".again.parquet"
	w.s3.put(twice, body)
	differ("a Parquet object is there twice", "has 15 lines that are not empty and 21 rows")
	w.s3.remove(twice)
	same("the second object is gone")

	late := w.put("a", "ticker", 20, madeUp(t, "ticker", 20, 0))
	differ("a raw file is not loaded", "nothing is loaded of the five minutes from 00:20, and "+late.key+" is there")
	w.load()
	same("the file is loaded")

	changed := w.put("a", "ticker", 20, append(madeUp(t, "ticker", 20, 0), "", note(20, 30, "connected")))
	differ("a raw file changed after it was loaded", changed.key+" has changed since it was loaded")
	w.load()
	same("the changed file is loaded")

	w.spoil("DELETE FROM lake.loaded_fast WHERE src_key = " + text(changed.key))
	differ("`loaded` lost a file", "of "+changed.key+", which `loaded` does not name")

	for args, want := range map[string]int{"check": 2, "check yesterday": 2, "": 2, "load now": 2, "check 2030-01-02": 1} {
		var out bytes.Buffer
		err := command(context.Background(), strings.Fields(args), &out)
		if code, _ := exit(context.Background(), err); code != want {
			t.Errorf("`lake %s` ended with %d, wanted %d: %v", args, code, want, err)
		}
	}
	t.Setenv("REGION", "")
	var setting wrongSetting
	err := command(context.Background(), []string{"check", "2030-01-01"}, &bytes.Buffer{})
	if code, said := exit(context.Background(), err); code != 78 || !errors.As(err, &setting) || !strings.Contains(said, "REGION") {
		t.Errorf("a missing setting ended with %d and %q, wanted 78 and its name", code, said)
	}
}

// What the sums of a day do not show: a part of a line that is there twice while another is missing, the same five
// minutes from two nodes, and a file that an older program or another list has converted.
func TestCheckSeesWhatTheSumsDoNotShow(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"tape", "coins"}
	w.first()
	w.putTestdata("under_testdata")
	w.load()
	day := w.set.since
	differ := func(when string, day time.Time, want string) {
		t.Helper()
		if said, err := w.checkDay(day); !errors.Is(err, differs) || !strings.Contains(said, want) {
			t.Errorf("%s: the check was to say %q: %v\n%s", when, want, err, said)
		}
	}
	same := func(when string, day time.Time) {
		t.Helper()
		if said, err := w.checkDay(day); err != nil {
			t.Fatalf("%s: %v\n%s", when, err, said)
		}
	}
	same("a day that is loaded whole", day)

	version := w.ask("SELECT any(version) FROM lake.loaded_fast WHERE src_key LIKE '%stream=ticker%'")
	change := func(version string) {
		w.spoil("ALTER TABLE lake.loaded_fast UPDATE version = " + text(version) + " WHERE src_key LIKE '%stream=ticker%' SETTINGS mutations_sync = 2")
	}
	change("1.open")
	differ("an older program converted a file", day, ` is of conversion "1", and today's is 4`)
	change(version)
	same("the version is right again", day)

	// Both nodes have a file of the same five minutes, and somebody loaded the second one too.
	both := w.put("b", "ticker", 0, madeUp(t, "ticker", 0, 0))
	same("a file of the other node is not loaded", day)
	w.spoil("INSERT INTO lake.loaded_fast SELECT " + text(both.key) + " AS src_key, " + text(both.etag) + ", lines, blank, rows, unknown_fields, ms, version FROM lake.loaded_fast WHERE src_key LIKE '%stream=ticker%' LIMIT 1")
	differ("two nodes of the same five minutes", day, "the same five minutes are loaded from two nodes: ")
	w.spoil("DELETE FROM lake.loaded_fast WHERE src_key = " + text(both.key))

	// One level of a book in place of another: as many rows of as many lines as before.
	where := strings.Split(w.ask("SELECT src_key, src_line FROM lake.under_book_fast GROUP BY src_key, src_line HAVING uniqExact(part, level, side) > 1 ORDER BY ALL LIMIT 1"), "\t")
	coins := func(key string) string {
		for _, s := range w.loader().sources {
			if f, ok := s.parse(key); ok {
				return lakeBucket + "/" + f.lakeKey(open.folder, "under_book")
			}
		}
		return ""
	}(where[0])
	bookDay, err := time.Parse(time.DateOnly, where[0][strings.Index(where[0], "date=")+5:][:10])
	if err != nil {
		t.Fatal(err)
	}
	same("the day of the books", bookDay)
	w.spoil("CREATE TABLE lake_load.spoilt ENGINE = MergeTree ORDER BY src_line AS SELECT * FROM lake.under_book_fast WHERE src_key = " + text(where[0]))
	one := "SELECT (part, level, side) FROM lake_load.spoilt WHERE src_line = " + where[1] + " ORDER BY ALL LIMIT 1"
	line := "src_line = " + where[1]
	w.spoil("CREATE TABLE lake_load.again ENGINE = MergeTree ORDER BY src_line AS SELECT * FROM lake_load.spoilt WHERE " + line + " AND (part, level, side) = (" + one + ")")
	w.spoil("DELETE FROM lake_load.spoilt WHERE " + line + " AND (part, level, side) = (" + strings.Replace(one, "LIMIT 1", "LIMIT 1 OFFSET 1", 1) + ")")
	w.spoil("INSERT INTO lake_load.spoilt SELECT * FROM lake_load.again")
	w.s3.remove(coins)
	w.spoil("INSERT INTO FUNCTION s3(" + text(w.set.url(lakeBucket, strings.TrimPrefix(coins, lakeBucket+"/"))) + ", 'Parquet') SELECT * FROM lake_load.spoilt")
	differ("a part twice and another missing", bookDay, "lake.under_book has 1 rows of "+where[0]+" twice in Parquet")
	differ("a part twice and another missing", bookDay, "lake.under_book has other parts of the lines of "+where[0]+" in Parquet than in the fast table")
}

// The check sorts every row of the day by the list once more and counts what lies on the wrong
// side: a lake that was loaded with another list, or by a loader with another rule.
func TestCheckCountsRowsOnTheWrongSideOfTheList(t *testing.T) {
	w := newWorld(t)
	w.corpus()
	w.load()
	if said, err := w.check(); err != nil {
		t.Fatalf("the check of a lake that is loaded with its list: %v\n%s", err, said)
	}
	loadedWith := w.seal
	// A list with one more line, before the loader has moved the rows.
	w.seal = append([]sealLine{{series: "KXMADEUP", from: time.Unix(0, int64(testdataStart))}}, loadedWith...)
	said, err := w.check()
	if !errors.Is(err, differs) || !strings.Contains(said, "lake.`trades_older` holds ") || !strings.Contains(said, "lake.`trades_fast` holds ") || !strings.Contains(said, "that the list keeps shut") {
		t.Errorf("the check with a list that shuts more than the lake was loaded with: %v\n%s", err, said)
	}
	// Counts and names of tables, and never a row.
	for _, line := range strings.Split(strings.TrimSpace(said), "\n") {
		if !regexp.MustCompile("^(lake|lake_sealed)\\.`[a-z_0-9]+` holds [0-9]+ rows of 2030-01-01 that the list (keeps shut|does not shut)$|^2030-01-01: 0 of 10 streams and hours differ$").MatchString(line) {
			t.Errorf("the check prints a line of another form: %q", line)
		}
	}
	// A list that shuts another series: the rows of the shut side are there for nothing.
	w.seal = []sealLine{{series: "KXELSE", from: loadedWith[0].from}}
	said, err = w.check()
	if !errors.Is(err, differs) || !strings.Contains(said, "lake_sealed.`trades_older` holds ") || !strings.Contains(said, "that the list does not shut") {
		t.Errorf("the check with a list that shuts less than the lake was loaded with: %v\n%s", err, said)
	}
}
