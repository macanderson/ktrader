// The loader against a real ClickHouse and a made-up S3. Every line in here is made up: the
// frames of ../testdata, moved in time and renamed. It needs the `clickhouse` program of
// sql/clickhouse-version.txt, in PATH or named by CLICKHOUSE. CI installs it.
package main

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/klauspost/compress/zstd"
)

const (
	rawBucket  = "made-up-raw"
	lakeBucket = "made-up-lake"
	// Where every source but the tape has its files.
	marketBucket = "made-up-market"
	// What our own bots wrote down.
	documentsBucket = "made-up-documents"
	// The first line of every file in ../testdata was received then: 1 January 2030, 00:00 UTC.
	testdataStart = uint64(1893456000000000000)
)

// The made-up market that the tests keep shut, from seven and a half minutes into the hour on.
var madeUpSeal = []sealLine{{series: "KXSHUT", from: time.Unix(0, int64(testdataStart)).Add(450 * time.Second)}}

// The loader's log is for the server's journal. A test that fails says what it needs itself.
func TestMain(m *testing.M) {
	flag.Parse()
	if !testing.Verbose() {
		log.SetOutput(io.Discard)
	}
	os.Exit(m.Run())
}

type world struct {
	t     *testing.T
	s3    *madeUpS3
	set   settings
	clock time.Time
	seal  []sealLine
	count int
	// The sources that `loader` works with. nil: all of them, as the program does. A start makes
	// seven times as many tables then, so a test of one source names it.
	only []string
}

func newWorld(t *testing.T) *world {
	t.Helper()
	s3 := newMadeUpS3(t)
	address := startClickHouse(t, s3.URL)
	return &world{t: t, s3: s3, seal: madeUpSeal, only: []string{"tape"},
		clock: time.Unix(0, int64(testdataStart)).UTC().Add(2*time.Hour + 10*time.Minute),
		set: settings{clickhouseURL: address, user: "loader", password: "made-up", lakeBucket: lakeBucket, tapeBucket: rawBucket, marketBucket: marketBucket, documentsBucket: documentsBucket,
			region: "made-up", s3: s3.URL, nodes: []string{"a", "b"}, since: time.Unix(0, int64(testdataStart)).UTC().Truncate(24 * time.Hour),
			pastSince: time.Unix(0, int64(testdataStart)).UTC().Truncate(24 * time.Hour),
			botsSince: time.Unix(0, int64(testdataStart)).UTC().Truncate(24 * time.Hour),
			workers:   1, fastDays: 92, fastBookDays: 14}}
}

// loader gives a new loader, as a new start of the program is one.
func (w *world) loader() *loader {
	w.count++
	l := newLoader(w.set, fmt.Sprintf("test-%d", w.count))
	l.now = func() time.Time { return w.clock }
	l.seal = w.seal
	if w.only != nil {
		l.sources = slices.DeleteFunc(l.sources, func(s *source) bool { return !slices.Contains(w.only, s.name) })
	}
	return l
}

// everything does what `lake load` does until nothing is left: a start, then every day from
// today back to the first, again and again. It gives back whether anything was done.
func everything(ctx context.Context, l *loader) (worked bool, err error) {
	if err := l.start(ctx); err != nil {
		return false, err
	}
	for range 10 {
		again := false
		first := l.set.since
		if l.set.pastSince.Before(first) {
			first = l.set.pastSince
		}
		for day := l.today(); !day.Before(first); day = day.AddDate(0, 0, -1) {
			did, failures, err := l.pass(ctx, scope{day: day, hour: -1})
			if err != nil {
				return worked, err
			}
			if failures > 0 {
				return worked, fmt.Errorf("%d streams and hours failed: %v", failures, l.failed)
			}
			again = again || did
		}
		if !again {
			return worked, l.report(ctx)
		}
		worked = true
	}
	return worked, errors.New("the loader finds work again and again")
}

func (w *world) load() bool {
	w.t.Helper()
	worked, err := everything(context.Background(), w.loader())
	if err != nil {
		w.t.Fatal(explain(err))
	}
	return worked
}

// explain adds what ClickHouse said. Only the tests print it: every row here is made up.
func explain(err error) string {
	var no *refused
	if errors.As(err, &no) {
		return err.Error() + "\n" + no.text
	}
	return err.Error()
}

var linePrefix = regexp.MustCompile(`^(\d{19})\t`)

// madeUp gives the frames of ../testdata for a stream, moved so that the first one is received
// `minute` minutes and `second` seconds into 1 January 2030, with replacements in their text.
func madeUp(t *testing.T, stream string, minute, second int, replace ...string) []string {
	t.Helper()
	files, err := filepath.Glob("testdata/tape/v1/node=*/date=2030-01-01/hour=00/stream=" + stream + "/*.tsv")
	if err != nil || len(files) != 1 {
		t.Fatalf("one made-up file for the stream %s, found %v %v", stream, files, err)
	}
	body, err := os.ReadFile(files[0])
	if err != nil {
		t.Fatal(err)
	}
	move := uint64(time.Duration(minute)*time.Minute + time.Duration(second)*time.Second)
	var lines []string
	for _, line := range strings.Split(strings.TrimSuffix(string(body), "\n"), "\n") {
		if at := linePrefix.FindStringSubmatch(line); at != nil {
			ns, _ := strconv.ParseUint(at[1], 10, 64)
			line = strconv.FormatUint(ns+move, 10) + line[19:]
		}
		lines = append(lines, strings.NewReplacer(replace...).Replace(line))
	}
	return lines
}

func note(minute, second int, event string) string {
	at := testdataStart + uint64(time.Duration(minute)*time.Minute+time.Duration(second)*time.Second)
	return fmt.Sprintf("%d\t{\"type\":\"tape\",\"event\":%q}", at, event)
}

func compressed(t *testing.T, body []byte) []byte {
	t.Helper()
	var out bytes.Buffer
	encoder, err := zstd.NewWriter(&out)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := encoder.Write(body); err != nil {
		t.Fatal(err)
	}
	if err := encoder.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// put writes a raw file as a recorder does: compressed, named by the time of its first line.
// `lines` are given as the testdata has them, empty ones included.
func (w *world) put(node, stream string, minute int, lines []string) rawFile {
	w.t.Helper()
	return w.putAs(node, stream, minute, ".tsv.zst", compressed(w.t, []byte(strings.Join(lines, "\n")+"\n")))
}

func (w *world) putAs(node, stream string, minute int, end string, body []byte) rawFile {
	w.t.Helper()
	return w.putOn(0, node, stream, minute, end, body)
}

// putOn writes a raw file into the folder of the day that lies `days` after 1 January 2030.
func (w *world) putOn(days int, node, stream string, minute int, end string, body []byte) rawFile {
	w.t.Helper()
	ns := testdataStart + uint64(time.Duration(days)*24*time.Hour+time.Duration(minute)*time.Minute) + 7
	at := time.Unix(0, int64(ns)).UTC()
	key := fmt.Sprintf("tape/v1/node=%s/date=%s/hour=%02d/stream=%s/%d%s", node, at.Format(time.DateOnly), at.Hour(), stream, ns, end)
	w.s3.put(rawBucket+"/"+key, body)
	f, ok := sources(w.set)[0].parse(key)
	if !ok {
		w.t.Fatalf("the source cannot read the made-up key %s", key)
	}
	return f
}

func filled(lines []string) (n uint64) {
	for _, line := range lines {
		if line != "" {
			n++
		}
	}
	return n
}

// Each boss asks under a name of its own. ClickHouse can answer a question and still have it on its
// list of running ones for a moment, and then refuses the next one that comes with the same id.
var bosses atomic.Uint64

func (w *world) boss() *clickhouse {
	return &clickhouse{address: w.set.clickhouseURL, user: "boss", password: "boss", name: fmt.Sprintf("boss-%d", bosses.Add(1)), settings: loaderSettings}
}

// ask gives the answer of a SELECT as text: tab-separated, one row a line.
func (w *world) ask(statement string) string {
	w.t.Helper()
	said, err := w.boss().ask(context.Background(), "", statement+"\nFORMAT TSV", nil)
	if err != nil {
		w.t.Fatal(explain(err))
	}
	return strings.TrimSuffix(string(said), "\n")
}

func (w *world) number(statement string) uint64 {
	w.t.Helper()
	n, err := strconv.ParseUint(w.ask(statement), 10, 64)
	if err != nil {
		w.t.Fatalf("%s gave no number: %v", statement, err)
	}
	return n
}

// picture says everything that the lake holds, in a form that is the same for the same rows:
// every table's rows of the world's sources in the fast part and in the bucket, `loaded` without its times, and the
// names of all Parquet objects. Two lakes with the same picture hold the same rows, once each.
func (w *world) picture() string {
	w.t.Helper()
	var tables []string
	for _, t := range w.loader().tables() {
		for _, k := range kinds {
			for _, part := range []string{"_fast", "_older", allRows(t)} {
				tables = append(tables, fmt.Sprintf("SELECT '%[1]s.%[2]s' AS name, count() AS rows, sum(cityHash64(*)) AS hash, uniqExact(src_key, src_line) AS lines FROM %[1]s.`%[2]s`", k.database, t.name+part))
			}
			if t.same != "" {
				tables = append(tables, fmt.Sprintf("SELECT '%[1]s.%[2]s, one row of each' AS name, count() AS rows, sum(cityHash64(*)) AS hash, uniqExact(src_key, src_line) AS lines FROM %[1]s.`%[2]s`", k.database, t.name))
			}
		}
	}
	out := []string{w.ask("SELECT * FROM (" + strings.Join(tables, " UNION ALL ") + ") ORDER BY name")}
	for _, part := range []string{"_fast", "_older", ""} {
		out = append(out, "loaded"+part+"\n"+w.ask("SELECT src_key, etag, lines, blank, rows, unknown_fields, version FROM lake."+name("loaded"+part)+" ORDER BY src_key"))
	}
	out = append(out, "began and not ended\t"+w.ask("SELECT count() FROM (SELECT src_key FROM lake_load.began GROUP BY src_key HAVING argMax(state, at) = 'began')"))
	out = append(out, "hidden until they are sorted again\t"+w.ask("SELECT count() FROM lake_load.unsorted WHERE src_key != ''"))
	out = append(out, w.s3.names(lakeBucket+"/")...)
	return strings.Join(out, "\n")
}

// allRows is the end of the name of the view that has every row of a table.
func allRows(t table) string {
	if t.same != "" {
		return heard
	}
	return ""
}

// rowsOf gives how many rows the tables hold of each raw file, all tables and both kinds
// together, in one part of them: "_fast", "_older", or "" for the views with every row.
func (w *world) rowsOf(part string) map[string]uint64 {
	w.t.Helper()
	var tables []string
	for _, t := range w.loader().tables() {
		for _, k := range kinds {
			end := part
			if part == "" {
				end = allRows(t)
			}
			tables = append(tables, fmt.Sprintf("SELECT toString(src_key) AS src_key FROM %s.%s", k.database, name(t.name+end)))
		}
	}
	rows := map[string]uint64{}
	for _, line := range strings.Split(w.ask("SELECT src_key, count() FROM ("+strings.Join(tables, " UNION ALL ")+") GROUP BY src_key"), "\n") {
		if key, n, found := strings.Cut(line, "\t"); found {
			rows[key], _ = strconv.ParseUint(n, 10, 64)
		}
	}
	return rows
}

func (w *world) check() (said string, err error) { return w.checkDay(w.set.since) }

func (w *world) checkDay(day time.Time) (said string, err error) {
	var out bytes.Buffer
	l := w.loader()
	l.db.name = reads + "test"
	err = l.check(context.Background(), day, &out)
	return out.String(), err
}

// corpus puts a small made-up hour into the bucket: every stream of ../testdata on node a, two
// of them on node b too, trades on both, and rows of the market that is kept shut.
// `lines`: for every file that has to be loaded, its lines that are not empty.
func (w *world) corpus() (lines map[string]uint64) {
	w.t.Helper()
	lines = map[string]uint64{}
	add := func(loaded bool, node, stream string, minute int, body []string) {
		f := w.put(node, stream, minute, body)
		if loaded {
			lines[f.key] = filled(body)
		}
	}
	for _, stream := range []string{"index", "index-5hz", "life", "life-combos", "life-cover", "perps", "perps-books", "ticker"} {
		add(true, "a", stream, 0, madeUp(w.t, stream, 0, 0))
	}
	// Both nodes have the same breaks in `ticker`: the first name is taken.
	add(false, "b", "ticker", 0, madeUp(w.t, "ticker", 0, 1))
	// The made-up books hold a `gap` and a `disconnected`. Node a has two such files and node b
	// one, so b is the hour's node, and a's file is taken where b has none.
	add(false, "a", "books-00", 0, madeUp(w.t, "books-00", 0, 0))
	add(true, "b", "books-00", 0, madeUp(w.t, "books-00", 0, 1))
	// Trades are loaded from every node.
	add(true, "a", "trades", 0, madeUp(w.t, "trades", 0, 0))
	add(true, "b", "trades", 0, madeUp(w.t, "trades", 0, 1))
	// The market KXSHUT before the moment that shuts it, and after.
	add(true, "a", "trades", 5, madeUp(w.t, "trades", 5, 0, "KXMADEUP", "KXSHUT"))
	for _, stream := range []string{"trades", "ticker", "books-00", "life"} {
		add(true, "a", stream, 10, madeUp(w.t, stream, 10, 0, "KXMADEUP", "KXSHUT"))
	}
	return lines
}

// empty makes the lake as it is before the first start: no table and no object. One note of
// the loader stays, `lake_load.shape`: it says what ../sql gives and nothing about the lake.
func (w *world) empty() {
	w.t.Helper()
	statements := []string{"DROP DATABASE IF EXISTS " + open.database + " SYNC", "DROP DATABASE IF EXISTS " + sealed.database + " SYNC", "DROP DATABASE IF EXISTS " + workDB(0) + " SYNC"}
	for _, table := range []string{"began", "seen", "pass", "fast_from", "markets", "unsorted", "lists", "frames", "under_frames", "poly_items", "past_frames", "raw_lines"} {
		statements = append(statements, "DROP TABLE IF EXISTS "+ownDB+"."+table+" SYNC")
	}
	for _, statement := range statements {
		if err := w.boss().run(context.Background(), statement); err != nil && !unknownTable(err) {
			w.t.Fatal(explain(err))
		}
	}
	for _, object := range w.s3.names(lakeBucket + "/") {
		w.s3.remove(object)
	}
}

// killedAt starts a loader that dies before its statement number `at`: that statement and all
// after it never reach ClickHouse. It gives back how many statements the loader sent, and
// whether it died.
func (w *world) killedAt(at int) (sent int, died bool) {
	w.t.Helper()
	l := w.loader()
	l.db.before = func(string) error {
		if sent+1 >= at {
			return errKilled
		}
		sent++
		return nil
	}
	_, err := everything(context.Background(), l)
	if err != nil && !errors.Is(err, errKilled) {
		w.t.Fatalf("a loader that was to die before statement %d: %s", at, explain(err))
	}
	return sent, err != nil
}
