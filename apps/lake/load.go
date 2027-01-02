// A raw file's way into the lake, and what a start finds of a loader that was killed.
//
// The steps for one file, in this order (the contract: Parquet, then the fast table, then `loaded`):
//
//	1 began    a row in lake_load.began: "rows of this file may lie anywhere from now on"
//	2 clean    only for a file that has a row in `loaded`: see `clean`
//	3 stage    its lines into this worker's `raw_lines`
//	4 convert  ../sql makes a table of rows for each table the stream feeds, each row marked open or shut
//	5 count    every line that is not empty has its rows, each once, in one table (`count`).
//	           Else the file is not loaded
//	6 Parquet  one object for each table and kind that has rows
//	7 fast     the same rows into the fast tables, when the file's day lies on the fast disk
//	8 loaded   its row as Parquet, then in lake.loaded_fast. A file that was hidden until now
//	           (hidden.go) can be read
//	9 ended    a row in lake_load.began
//
// What holds at every moment, and makes a kill at any point harmless:
//
//   - A row in `loaded` with a file's etag and version means: its rows are in Parquet and in the
//     fast tables, all of them, once. Step 2 takes that row away before anything else.
//   - A file that began and has no row in `loaded` may have left rows anywhere. `recover` takes
//     them all away before any file is loaded, at every start and before every round.
//   - A statement can go on in ClickHouse after the loader that sent it is dead. A start ends
//     those first (`endLeftovers`), by the name `writes` in their query id. A DELETE goes on all
//     the same: the start waits until it is done (`settle`).
//
// Never two loaders at once: the second would end the first one's statements.
package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"sort"
	"strings"
	"sync"
	"time"
)

type loader struct {
	set     settings
	db      *clickhouse
	now     func() time.Time
	sources []*source
	// The list of what is kept shut, and the file it is read from again every round. A test
	// sets the list and names no file.
	seal     []sealLine
	sealFile string
	// Table to its columns, as ClickHouse writes them in a CREATE.
	columns map[string]string
	// The UTC day whose fast window this loader works with, and the day for which the views
	// were made: window.go.
	day, drawn time.Time

	// What `lake load` remembers from round to round: pass.go.
	mu      sync.Mutex
	failing map[string]int
	failed  map[string]string
	checked map[string]time.Time
	// By unit: its files and node when it was last looked through for what another node has (fill.go).
	looked map[string]looked
	warm   time.Time
	// By the source's name: how far it is, and whether its `first` stream is loaded whole.
	newest map[string]newest
	ready  map[string]bool
	// The same: rows of that stream came or went, and the days that hang on them are not found yet.
	moved map[string]bool
	// The last pass left something of its day for the next round.
	cut bool
	// The files of lake_load.unsorted, and the lists of lake_load.lists by name: hidden.go.
	// `grown`: there is another list of what is kept shut, and `hide` has not been through since.
	grown  bool
	hidden map[string]bool
	lists  map[string][]string
	// By the name of a source of the past: the days that it has files of, and when that was asked.
	past   map[string][]time.Time
	pastAt map[string]time.Time
}

// version names all that decides a file's rows beside its lines: the SQL, the list of what is kept
// shut and, where rows are shut as Kalshi's twins are, what `match` says of the ids in the file
// (`said`: twins.go, `twinsOf`). A file that is loaded with another version is converted again.
func (l *loader) version(f rawFile, said map[string]string) string {
	version := fmt.Sprintf("%d.%s", f.source.conversion, sealVersion(l.seal, f))
	if !f.source.twins() || version == fmt.Sprintf("%d.open", f.source.conversion) {
		return version
	}
	if twins := said[f.key]; twins != "" {
		return version + "." + twins
	}
	return version + "." + noTwins
}

// endLeftovers ends the statements that an earlier loader left running.
func (l *loader) endLeftovers(ctx context.Context) error {
	err := l.db.run(ctx, fmt.Sprintf("KILL QUERY WHERE startsWith(query_id, %s) AND NOT startsWith(query_id, %s) SYNC", text(writes), text(l.db.name+"-")))
	var no *refused
	if errors.As(err, &no) && strings.Contains(no.text, "(NOTHING_TO_KILL)") {
		// ClickHouse 26.12 calls it an error when no statement is left. It is what is wanted.
		return nil
	}
	return err
}

// settle waits until ClickHouse has done every DELETE that an earlier loader asked for. A DELETE
// is a mutation: it goes on when the statement that waited for it is ended, and until it is done
// the row that it takes away is still read. `recover` would take a file for whole by such a row.
// The loader itself waits for each of its DELETEs, so only a start finds one.
func (l *loader) settle(ctx context.Context) error {
	for waited := time.Duration(0); ; waited += settleEvery {
		var left []struct {
			N uint64 `json:"n"`
		}
		if err := l.db.rows(ctx, "", fmt.Sprintf("SELECT count() AS n FROM system.mutations WHERE database IN (%s, %s) AND NOT is_done",
			text(open.database), text(sealed.database)), &left); err != nil {
			return err
		}
		if left[0].N == 0 {
			return nil
		}
		if waited >= settleWithin {
			// Not the reason's text: it can hold a value of a row.
			return fmt.Errorf("%d DELETEs of an earlier loader are not done after %s. system.mutations says why in latest_fail_reason", left[0].N, settleWithin)
		}
		if err := sleep(ctx, settleEvery); err != nil {
			return err
		}
	}
}

const (
	settleEvery = 200 * time.Millisecond
	// Then the start fails, and `lake load` tries again: after three times `lake health` says so.
	settleWithin = 5 * time.Minute
)

func (l *loader) mark(ctx context.Context, f rawFile, state string) error {
	return l.db.run(ctx, fmt.Sprintf("INSERT INTO lake_load.began SELECT %s, %s, now64(9)", text(f.key), text(state)))
}

// fileOf finds the source that a key belongs to.
func (l *loader) fileOf(key string) (rawFile, bool) {
	for _, s := range l.sources {
		if f, ok := s.parse(key); ok {
			return f, true
		}
	}
	return rawFile{}, false
}

// beganSQL is a SELECT of `src_key`: the files that began and did not end.
const beganSQL = "SELECT src_key FROM lake_load.began GROUP BY src_key HAVING argMax(state, at) = 'began' ORDER BY src_key"

// recover takes away what files left that began and did not end.
func (l *loader) recover(ctx context.Context) error {
	var began []struct {
		Key string `json:"src_key"`
	}
	if err := l.db.rows(ctx, "", beganSQL, &began); err != nil {
		return err
	}
	for _, one := range began {
		f, ok := l.fileOf(one.Key)
		if !ok {
			return fmt.Errorf("lake_load.began names %q, which is no raw file of any source: somebody has to look", one.Key)
		}
		var loaded []struct {
			Version string `json:"version"`
		}
		if err := l.db.rows(ctx, "", fmt.Sprintf("SELECT version FROM lake.loaded_fast WHERE _partition_id = %s AND src_key = %s", text(f.partition()), text(f.key)), &loaded); err != nil {
			return err
		}
		// With a row in `loaded` the file is whole: the loader died or was refused after step 8, or before step 2.
		// Only after step 8 it is sorted as it has to be today. Before step 2 it stays hidden if it was.
		sorted := true
		if len(loaded) == 0 {
			log.Printf("%s began and did not end: its rows are taken away", f.key)
			if err := l.clean(ctx, workDB(0), f); err != nil {
				return err
			}
		} else {
			var said map[string]string
			if f.source.twins() {
				var err error
				if said, err = l.twinsOf(ctx, "src_key = "+text(f.key)); err != nil {
					return err
				}
			}
			version, _, _ := strings.Cut(loaded[0].Version, fillMark)
			sorted = version == l.version(f, said)
		}
		if sorted {
			if err := l.show(ctx, f); err != nil {
				return err
			}
		}
		if err := l.mark(ctx, f, "ended"); err != nil {
			return err
		}
	}
	return nil
}

// clean takes a file out of the lake: its row in `loaded` first, then its rows in the fast
// tables, then its Parquet objects. It asks for the tables that the file's stream feeds today:
// a stream that is moved to other tables needs its old rows taken out by hand.
func (l *loader) clean(ctx context.Context, work string, f rawFile) error {
	statements := []string{deleteRows(open.database, "loaded_fast", f)}
	if f.source.twins() {
		statements = append(statements, deleteRows(ownDB, "markets", f))
	}
	objects := []string{f.lakeKey(open.folder, "loaded")}
	for _, table := range f.source.feeds(f.stream) {
		for _, k := range kinds {
			statements = append(statements, deleteRows(k.database, table+"_fast", f))
			objects = append(objects, f.lakeKey(k.folder, table))
		}
	}
	for _, key := range objects {
		// ClickHouse deletes an object only as the file of a table. Deleting one that is not
		// there succeeds.
		statements = append(statements,
			fmt.Sprintf("CREATE OR REPLACE TABLE %s.gone (nothing UInt8) ENGINE = S3(%s, 'Parquet')", work, text(l.set.url(l.set.lakeBucket, key))),
			fmt.Sprintf("TRUNCATE TABLE %s.gone", work))
	}
	for _, statement := range statements {
		if err := l.db.run(ctx, statement); err != nil {
			return err
		}
	}
	return nil
}

func deleteRows(database, table string, f rawFile) string {
	return fmt.Sprintf("DELETE FROM %s.%s IN PARTITION ID %s WHERE src_key = %s", database, name(table), text(f.partition()), text(f.key))
}

// unload takes a file out that is loaded and not wanted any more.
func (l *loader) unload(ctx context.Context, work string, f rawFile) error {
	if err := l.mark(ctx, f, "began"); err != nil {
		return err
	}
	if err := l.clean(ctx, work, f); err != nil {
		return err
	}
	if err := l.show(ctx, f); err != nil {
		return err
	}
	return l.mark(ctx, f, "ended")
}

// fileCount is what a raw file holds: all lines, the empty ones, and the recorder's notes that
// say it lost something or was away (`breakEvents`).
type fileCount struct {
	Lines  uint64 `json:"lines"`
	Blank  uint64 `json:"blank"`
	Breaks uint64 `json:"breaks"`
}

var countSQL = `SELECT count() AS lines, countIf(line = '') AS blank,
    countIf(position(line, '"type":"tape"') > 0
        AND JSONExtractString(substring(line, position(line, '\t') + 1), 'type') = 'tape'
        AND JSONExtractString(substring(line, position(line, '\t') + 1), 'event') IN (` + texts(breakEvents) + `)) AS breaks
FROM `

// readRaw is the raw file as a table of ClickHouse with the column `line`.
func (l *loader) readRaw(f rawFile) string {
	return fmt.Sprintf("s3(%s, 'LineAsString', 'line String', 'auto')", text(l.set.url(f.source.bucket, f.key)))
}

// countRaw reads a raw file and counts. Nothing is written.
func (l *loader) countRaw(ctx context.Context, f rawFile) (fileCount, error) {
	if f.cut {
		lines, err := l.cutLines(ctx, f)
		return countLines(lines), err
	}
	var counts []fileCount
	if err := l.db.rows(ctx, "", countSQL+l.readRaw(f), &counts); err != nil {
		return fileCount{}, err
	}
	return counts[0], nil
}

// see counts a file's notes for plan.go and remembers them.
func (l *loader) see(ctx context.Context, f rawFile) (uint64, error) {
	count, err := l.countRaw(ctx, f)
	if err != nil {
		return 0, err
	}
	return count.Breaks, l.remember(ctx, f, count)
}

func (l *loader) remember(ctx context.Context, f rawFile, count fileCount) error {
	return l.db.run(ctx, fmt.Sprintf("INSERT INTO lake_load.seen (src_key, etag, lines, blank, breaks, rule) SELECT %s, %s, %d, %d, %d, %d",
		text(f.key), text(f.etag), count.Lines, count.Blank, count.Breaks, breakRule))
}

// stage puts a file's lines into the worker's `raw_lines`, numbered from 1, empty ones included.
func (l *loader) stage(ctx context.Context, work string, f rawFile) (fileCount, error) {
	if err := l.db.run(ctx, "TRUNCATE TABLE "+work+".raw_lines"); err != nil {
		return fileCount{}, err
	}
	if f.cut {
		lines, err := l.cutLines(ctx, f)
		if err != nil {
			return fileCount{}, err
		}
		if _, err := l.db.ask(ctx, "", "INSERT INTO "+work+".raw_lines FORMAT RowBinary", strings.NewReader(string(asRows(f, lines)))); err != nil {
			return fileCount{}, err
		}
	} else if err := l.db.run(ctx, fmt.Sprintf("INSERT INTO %s.raw_lines SELECT %s, toUInt32(_row_number + 1), %s, line FROM %s",
		work, text(f.key), text(f.label()), l.readRaw(f))); err != nil {
		return fileCount{}, err
	}
	var counts []struct {
		fileCount
		Last   uint64 `json:"last"`
		Number uint64 `json:"numbers"`
	}
	if err := l.db.rows(ctx, "", fmt.Sprintf("SELECT count() AS lines, countIf(line = '') AS blank, max(src_line) AS last, uniqExact(src_line) AS numbers FROM %s.raw_lines", work), &counts); err != nil {
		return fileCount{}, err
	}
	if counts[0].Last != counts[0].Lines || counts[0].Number != counts[0].Lines {
		return fileCount{}, fmt.Errorf("%s: %d lines, numbered up to %d with %d numbers: a line's number has to be its place in the file", f.key, counts[0].Lines, counts[0].Last, counts[0].Number)
	}
	return counts[0].fileCount, nil
}

// tableCount is what one table got of a file, open or shut.
type tableCount struct {
	Table   string   `json:"name"`
	Sealed  uint8    `json:"sealed"`
	Rows    uint64   `json:"rows"`
	Unknown []string `json:"unknown"`
}

// unknownOf is SQL over a work table: the names of what nobody expected in its rows. For a
// table with `extra` the fields that ../sql/frames.sql names as new (`lake_unknown`), for
// `notes` the message types that no table takes and the numbers that no row gives back.
func unknownOf(t table) string {
	if t.name == "notes" {
		return `arrayConcat(
            groupUniqArrayIf(concat('a message type that no table takes: ', arrayFirst(type -> type != '',
                [JSONExtractString(body, 'type'), JSONExtractString(body, 'event_type'), JSONExtractString(body, 'event'), JSONExtractString(body, 'channel'), JSONExtractString(body, 'method')])),
                event = 'lake: unknown type'),
            if(countIf(event = 'lake: inexact number') > 0, ['a number that no row gives back'], []))`
	}
	return fmt.Sprintf("groupUniqArrayArray(arrayMap(field -> concat(%s, field), lake_unknown(%s, extra)))", text(t.name+"."), text(t.file()))
}

// loadFile does the steps at the top of this file. `held`: the file has a row in `loaded`.
// Of a filler with holes only the lines are loaded that the picked node lacks: fill.go.
func (l *loader) loadFile(ctx context.Context, worker int, one filler, held bool) error {
	f, work := one.file, workDB(worker)
	started := time.Now()
	if err := l.mark(ctx, f, "began"); err != nil {
		return err
	}
	if held {
		if err := l.clean(ctx, work, f); err != nil {
			return err
		}
	}
	count, err := l.stage(ctx, work, f)
	if err != nil {
		return err
	}
	if one.uncounted {
		// For the day when the other node's file comes after all.
		var counts []fileCount
		if err := l.db.rows(ctx, "", countSQL+work+".raw_lines", &counts); err != nil {
			return err
		}
		if err := l.remember(ctx, f, counts[0]); err != nil {
			return err
		}
	}
	version := ""
	if one.name != "" {
		if count, err = l.onlyMissing(ctx, work, one); err != nil {
			return err
		}
		if version = fillMark + one.name; count.Lines > 0 {
			log.Printf("%s: %d messages that the picked node lacks are taken from it", f.key, count.Lines)
		}
	}
	tables := f.source.feeds(f.stream)
	var counting []string
	for _, table := range tables {
		t := f.source.table(table)
		if err := l.db.runIn(ctx, work, fmt.Sprintf("CREATE OR REPLACE TABLE %s ENGINE = Memory AS SELECT *, toUInt8(%s) AS lake_is_sealed FROM (\n%s\n)",
			name("rows_"+table), sealedRow(l.seal, t, f.source), sqlOf(t.file()+".sql"))); err != nil {
			return fmt.Errorf("%s into %s: %w", f.key, table, err)
		}
		counting = append(counting, fmt.Sprintf("SELECT %s AS name, lake_is_sealed AS sealed, count() AS rows, %s AS unknown FROM %s GROUP BY lake_is_sealed",
			text(table), unknownOf(t), name("rows_"+table)))
	}
	var counts []tableCount
	if err := l.db.rows(ctx, work, strings.Join(counting, "\nUNION ALL\n"), &counts); err != nil {
		return err
	}
	// The same order of writing every time: a loader that is killed and started again then
	// writes in the order of the one before.
	sort.Slice(counts, func(i, j int) bool {
		return counts[i].Table < counts[j].Table || (counts[i].Table == counts[j].Table && counts[i].Sealed < counts[j].Sealed)
	})
	rows := uint64(0)
	unknown := map[string]bool{}
	for _, c := range counts {
		rows += c.Rows
		for _, field := range c.Unknown {
			unknown[field] = true
		}
	}
	if err := l.count(ctx, work, f, count.Lines-count.Blank, rows); err != nil {
		return err
	}
	if len(unknown) > 0 {
		names := make([]string, 0, len(unknown))
		for field := range unknown {
			names = append(names, field)
		}
		sort.Strings(names)
		if len(names) > 6 {
			names = append(names[:6], fmt.Sprintf("and %d more", len(unknown)-6))
		}
		log.Printf("%s: nobody expected %s. Nothing is lost: apps/lake/sql/README.md, \"The alarm\"", f.key, strings.Join(names, ", "))
	}
	var said map[string]string
	if f.source.twins() {
		if err := l.noteMarkets(ctx, work, f); err != nil {
			return err
		}
		if said, err = l.twinsOf(ctx, "src_key = "+text(f.key)); err != nil {
			return err
		}
	}
	kindOf := map[uint8]kind{0: open, 1: sealed}
	for _, c := range counts {
		t := f.source.table(c.Table)
		if err := l.db.runIn(ctx, work, fmt.Sprintf("INSERT INTO FUNCTION s3(%s, 'Parquet') SELECT * EXCEPT (lake_is_sealed) FROM %s WHERE lake_is_sealed = %d ORDER BY %s, src_line",
			text(l.set.url(l.set.lakeBucket, f.lakeKey(kindOf[c.Sealed].folder, c.Table))), name("rows_"+c.Table), c.Sealed, t.order)); err != nil {
			return fmt.Errorf("%s: the Parquet of %s: %w", f.key, c.Table, err)
		}
	}
	for _, c := range counts {
		if !l.inFast(f.source.table(c.Table), f) {
			continue
		}
		if err := l.db.runIn(ctx, work, fmt.Sprintf("INSERT INTO %s.%s SELECT * EXCEPT (lake_is_sealed) FROM %s WHERE lake_is_sealed = %d",
			kindOf[c.Sealed].database, name(c.Table+"_fast"), name("rows_"+c.Table), c.Sealed)); err != nil {
			return fmt.Errorf("%s: the fast table %s: %w", f.key, c.Table, err)
		}
	}
	if err := l.noteList(ctx, f); err != nil {
		return err
	}
	row := fmt.Sprintf("SELECT %s AS src_key, %s AS etag, toUInt64(%d) AS lines, toUInt64(%d) AS blank, toUInt64(%d) AS rows, toUInt32(%d) AS unknown_fields, toUInt32(%d) AS ms, %s AS version",
		text(f.key), text(f.etag), count.Lines, count.Blank, rows, len(unknown), min(time.Since(started).Milliseconds(), 1<<32-1), text(l.version(f, said)+version))
	if err := l.db.run(ctx, fmt.Sprintf("INSERT INTO FUNCTION s3(%s, 'Parquet') %s", text(l.set.url(l.set.lakeBucket, f.lakeKey(open.folder, "loaded"))), row)); err != nil {
		return err
	}
	if err := l.db.run(ctx, "INSERT INTO lake.loaded_fast "+row); err != nil {
		return err
	}
	if err := l.show(ctx, f); err != nil {
		return err
	}
	return l.mark(ctx, f, "ended")
}

// count fails unless the work tables hold what ../sql promises. A file that breaks the promise is not
// loaded, and `lake health` says so until somebody has looked:
//
//   - every line that is not empty has a row. A line can have several rows (`table.parts`), so
//     lines are counted and not rows: `lines = distinct (src_key, src_line)` of the contract;
//   - each of them lies in one table. Where a line is a list of things (`source.things`) the
//     things are counted, for two of them can go to two tables;
//   - no row is there twice.
func (l *loader) count(ctx context.Context, work string, f rawFile, lines, rows uint64) error {
	var counting, all []string
	for _, table := range f.source.feeds(f.stream) {
		t := f.source.table(table)
		thing, row := "src_line", "src_line"
		if t.parts != "" {
			row += ", " + t.parts
		}
		if f.source.things != "" && t.parts != "" {
			first, _, _ := strings.Cut(t.parts, ",")
			thing += ", " + first
		}
		counting = append(counting, fmt.Sprintf("SELECT uniqExact((%s)) AS things, uniqExact((%s)) AS different FROM %s", thing, row, name("rows_"+table)))
		all = append(all, "SELECT src_line FROM "+name("rows_"+table))
	}
	things := fmt.Sprintf("SELECT toUInt64(%d) AS n", lines)
	if f.source.things != "" {
		things = f.source.things
	}
	var found []struct {
		Lines     uint64 `json:"lines"`
		Things    uint64 `json:"things"`
		Different uint64 `json:"different"`
		Wanted    uint64 `json:"wanted"`
	}
	if err := l.db.rows(ctx, work, fmt.Sprintf("SELECT (SELECT uniqExact(src_line) FROM (%s)) AS lines, sum(things) AS things, sum(different) AS different, (%s) AS wanted FROM (%s)",
		strings.Join(all, " UNION ALL "), things, strings.Join(counting, " UNION ALL ")), &found); err != nil {
		return err
	}
	switch got := found[0]; {
	case got.Lines != lines:
		return fmt.Errorf("%s: %d lines that are not empty and %d of them became rows: nothing of it is loaded", f.key, lines, got.Lines)
	case got.Things != got.Wanted:
		return fmt.Errorf("%s: %d things on its lines became %d in all tables together: nothing of it is loaded", f.key, got.Wanted, got.Things)
	case got.Different != rows:
		return fmt.Errorf("%s: %d rows and %d different ones: nothing of it is loaded", f.key, rows, got.Different)
	}
	return nil
}

// killed says whether an error means that the loader itself is going down, and not one file.
func killed(ctx context.Context, err error) bool {
	return ctx.Err() != nil || errors.Is(err, context.Canceled) || errors.Is(err, errKilled)
}

// The tests' word for "the process is dead": nothing after it runs.
var errKilled = errors.New("killed")
