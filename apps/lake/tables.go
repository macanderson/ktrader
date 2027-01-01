// The databases, tables and views of the lake, as the contract names them ("The names it goes
// by" in notes/platform/all-data/SPEC.md of macanderson/ktrader-data):
//
//	lake.<table>_fast     MergeTree, the newest days, one partition for each UTC day of files
//	lake.<table>_older    ENGINE = S3, every Parquet file of the table in the bucket
//	lake.<table>          a view: the fast days from the first, every earlier day from the second
//	lake_sealed.*         the same three for the rows that are kept shut (seal.go)
//	lake_load.*           the loader's own: what it began, what it counted, how far it is
//
// A row's day is the day of its file's folder, not of its `recv_ns`: a file's rows then lie in
// one partition and one folder, so a file can be taken out whole and a day moves from the fast
// disk to the bucket whole. The columns come from the SELECT of ../sql, so they are said once.
package main

import (
	"context"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"fmt"
	"strings"
	"time"
)

//go:embed sql/*.sql
var sqlFiles embed.FS

const (
	ownDB = "lake_load"
	// The first part of the query id of every statement that writes, and of one that only reads.
	writes = "lakew-"
	reads  = "laker-"
	// The day of a file, from its key, as the number 20261231. The partition of every fast
	// table, so a partition's id is that number as text: `rawFile.partition`. A number and not a
	// Date: of a key that is kept as LowCardinality ClickHouse makes a Date whose id is the
	// count of days since 1970.
	dayOfKey = `toYYYYMMDD(toDateOrZero(extract(src_key, 'date=([0-9]{4}-[0-9]{2}-[0-9]{2})')))`
	// The day of a Parquet object, from its path. ClickHouse works it out from the list of
	// objects and opens only the files that pass. Not the column `date` that ClickHouse makes
	// of the folder's name: a table that was made over an empty bucket does not have it.
	dayOfPath = `extract(_path, 'date=([0-9]{4}-[0-9]{2}-[0-9]{2})')`
)

// kind is one of the two places a row can go to.
type kind struct{ folder, database string }

var open, sealed = kind{"v1", "lake"}, kind{"v1-sealed", "lake_sealed"}
var kinds = []kind{open, sealed}

// The loader's own table of the contract: one row for each raw file that is loaded whole.
const loadedColumns = "src_key String, etag String, lines UInt64, blank UInt64, rows UInt64, unknown_fields UInt32, ms UInt32, version String"

func sqlOf(file string) string {
	said, err := sqlFiles.ReadFile("sql/" + file)
	if err != nil {
		panic(err)
	}
	return strings.TrimSpace(string(said))
}

type column struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

func structure(columns []column) string {
	var parts []string
	for _, c := range columns {
		parts = append(parts, name(c.Name)+" "+c.Type)
	}
	return strings.Join(parts, ", ")
}

// today is the UTC day that the loader's clock is in.
func (l *loader) today() time.Time { return l.now().UTC().Truncate(24 * time.Hour) }

// firstFast is the first day whose files lie in a table's fast part: the newest `days` days,
// today included. With 0 days it is tomorrow, and nothing lies there.
func (l *loader) firstFast(t table) time.Time {
	days := l.set.fastDays
	if t.book {
		days = l.set.fastBookDays
	}
	return l.today().AddDate(0, 0, 1-days)
}

func (l *loader) inFast(t table, f rawFile) bool {
	return f.day >= l.firstFast(t).Format(time.DateOnly)
}

// columnsOf asks ClickHouse which columns a table's SELECT gives. The file's name and the node
// repeat in every row of a file, so they are kept as a number for each row and the text once.
func (l *loader) columnsOf(ctx context.Context, t table) ([]column, error) {
	var columns []column
	if err := l.db.rows(ctx, ownDB, "DESCRIBE (SELECT * FROM (\n"+sqlOf(t.name+".sql")+"\n))", &columns); err != nil {
		return nil, fmt.Errorf("the columns of %s: %w", t.name, err)
	}
	for i, c := range columns {
		if (c.Name == "src_key" || c.Name == "node") && c.Type == "String" {
			columns[i].Type = "LowCardinality(String)"
		}
	}
	return columns, nil
}

func fastTable(database, table, columns, order string) string {
	return fmt.Sprintf(`CREATE TABLE IF NOT EXISTS %s.%s (%s%s) ENGINE = MergeTree PARTITION BY %s ORDER BY (%s)`,
		database, name(table), columns,
		// Rows of one day lie together, whatever their market: a question about a span of time
		// skips every other day by this.
		map[bool]string{true: ", INDEX recv_ns_range recv_ns TYPE minmax GRANULARITY 1", false: ""}[strings.Contains(columns, "`recv_ns`")],
		dayOfKey, order)
}

// parquetOf is the Parquet of one table and one day of files, as a table of ClickHouse. It lists
// that day's folder only.
func (l *loader) parquetOf(k kind, table, columns, day string) string {
	return fmt.Sprintf("s3(%s, 'Parquet', %s)", text(l.set.url(l.set.lakeBucket, k.folder+"/"+table+"/date="+day+"/**.parquet")), text(columns))
}

func (l *loader) olderTable(k kind, table, columns string) string {
	return fmt.Sprintf(`CREATE OR REPLACE TABLE %s.%s (%s) ENGINE = S3(%s, 'Parquet')`,
		k.database, name(table+"_older"), columns, text(l.set.url(l.set.lakeBucket, k.folder+"/"+table+"/**.parquet")))
}

// view joins the two parts at one day: files from `first` on are read from the fast table, files
// of earlier days from the bucket.
func view(k kind, table string, first time.Time) string {
	return fmt.Sprintf(`CREATE OR REPLACE VIEW %[1]s.%[2]s SQL SECURITY INVOKER AS SELECT * FROM %[1]s.%[3]s WHERE _partition_id >= '%[5]s' UNION ALL SELECT * FROM %[1]s.%[4]s WHERE %[7]s < '%[6]s'`,
		k.database, name(table), name(table+"_fast"), name(table+"_older"), first.Format("20060102"), first.Format(time.DateOnly), dayOfPath)
}

// ownTables are the loader's notes for itself. Losing them loses nothing: see load.go.
var ownTables = []string{
	// The files that a loader began to write rows of, and whether it came to their end.
	`CREATE TABLE IF NOT EXISTS lake_load.began (src_key String, state Enum8('began' = 1, 'ended' = 2), at DateTime64(9, 'UTC')) ENGINE = MergeTree ORDER BY (src_key, at)`,
	// What a count of a raw file found: plan.go picks the node by `breaks`.
	`CREATE TABLE IF NOT EXISTS lake_load.seen (src_key String, etag String, lines UInt64, blank UInt64, breaks UInt64) ENGINE = MergeTree PARTITION BY ` + dayOfKey + ` ORDER BY src_key`,
	// The columns that ../sql gives, by the SQL's hash and ClickHouse's version: asking for
	// them takes a second, and a start is wanted fast.
	`CREATE TABLE IF NOT EXISTS lake_load.shape (sql String, server String, name String, columns String) ENGINE = MergeTree ORDER BY (sql, server, name)`,
	passTable,
}

// One row for each round of `lake load`. `lake health` reads the last one.
const passTable = `CREATE TABLE IF NOT EXISTS lake_load.pass (at_ms Int64, newest_raw_ns UInt64, newest_loaded_ns UInt64, unknown_fields UInt64, problems Array(String)) ENGINE = MergeTree ORDER BY at_ms TTL toDateTime(intDiv(at_ms, 1000)) + INTERVAL 7 DAY`

func workDB(worker int) string { return fmt.Sprintf("lake_w%d", worker) }

// prepare makes what every command needs before it can read a table's columns: the databases,
// the functions and the view `frames` of ../sql over an empty `raw_lines`.
func (l *loader) prepare(ctx context.Context) error {
	for _, database := range []string{open.database, sealed.database, ownDB} {
		if err := l.db.run(ctx, "CREATE DATABASE IF NOT EXISTS "+database); err != nil {
			return err
		}
	}
	for _, statement := range ownTables {
		if err := l.db.run(ctx, statement); err != nil {
			return err
		}
	}
	if err := l.frames(ctx, ownDB, true); err != nil {
		return err
	}
	return l.shape(ctx)
}

// sqlHash names the SQL that this program carries: every file of ../sql, by name.
func sqlHash() string {
	files, err := sqlFiles.ReadDir("sql")
	if err != nil {
		panic(err)
	}
	hash := sha256.New()
	for _, file := range files {
		fmt.Fprintf(hash, "%s\x00%s\x00", file.Name(), sqlOf(file.Name()))
	}
	return hex.EncodeToString(hash.Sum(nil))[:16]
}

// shape fills `columns`: from the loader's note when this SQL was asked on this ClickHouse
// before, else by asking.
func (l *loader) shape(ctx context.Context) error {
	var known []struct {
		Name    string `json:"name"`
		Columns string `json:"columns"`
	}
	where := fmt.Sprintf("sql = %s AND server = version()", text(sqlHash()))
	if err := l.db.rows(ctx, "", "SELECT name, columns FROM lake_load.shape WHERE "+where, &known); err != nil {
		return err
	}
	l.columns = map[string]string{}
	for _, one := range known {
		l.columns[one.Name] = one.Columns
	}
	var asked []string
	for _, s := range l.sources {
		for _, t := range s.tables {
			if l.columns[t.name] != "" {
				continue
			}
			columns, err := l.columnsOf(ctx, t)
			if err != nil {
				return err
			}
			l.columns[t.name] = structure(columns)
			asked = append(asked, fmt.Sprintf("(%s, version(), %s, %s)", text(sqlHash()), text(t.name), text(l.columns[t.name])))
		}
	}
	if len(asked) == 0 {
		return nil
	}
	return l.db.run(ctx, "INSERT INTO lake_load.shape VALUES "+strings.Join(asked, ", "))
}

// frames makes `raw_lines` and the view `frames` in a database. The functions of ../sql belong
// to the whole server: `functions` says whether to make them too.
func (l *loader) frames(ctx context.Context, database string, functions bool) error {
	if err := l.db.run(ctx, "CREATE TABLE IF NOT EXISTS "+database+".raw_lines (src_key String, src_line UInt32, node String, line String) ENGINE = Memory"); err != nil {
		return err
	}
	for _, s := range l.sources {
		for _, statement := range statements(sqlOf(s.frames)) {
			if !functions && strings.Contains(statement, " FUNCTION ") && !strings.Contains(statement, " VIEW ") {
				continue
			}
			if err := l.db.runIn(ctx, database, statement); err != nil {
				return fmt.Errorf("%s: %w", s.frames, err)
			}
		}
	}
	return nil
}

// ensure makes every table and view that is not there, and the views anew. A fast table that is
// there is never changed: when ../sql gives other columns than it has, ensure says so and
// `lake rebuild` makes it anew from the bucket.
func (l *loader) ensure(ctx context.Context) error {
	if err := l.prepare(ctx); err != nil {
		return err
	}
	if err := l.mine(ctx); err != nil {
		return err
	}
	if err := l.db.run(ctx, fastTable(open.database, "loaded_fast", loadedColumns, "src_key")); err != nil {
		return err
	}
	for _, s := range l.sources {
		for _, t := range s.tables {
			for _, k := range kinds {
				if err := l.db.run(ctx, fastTable(k.database, t.name+"_fast", l.columns[t.name], t.order)); err != nil {
					return err
				}
			}
		}
	}
	var has []struct {
		Database string `json:"database"`
		Table    string `json:"table"`
		Columns  string `json:"columns"`
	}
	if err := l.db.rows(ctx, "", fmt.Sprintf("SELECT database, table, arrayStringConcat(arrayMap(c -> concat('`', c.2, '` ', c.3), arraySort(groupArray((position, name, type)))), ', ') AS columns FROM system.columns WHERE database IN (%s, %s) GROUP BY database, table",
		text(open.database), text(sealed.database)), &has); err != nil {
		return err
	}
	for _, one := range has {
		table := strings.TrimSuffix(one.Table, "_fast")
		if columns, mine := l.columns[table]; mine && table != one.Table && one.Columns != columns {
			return fmt.Errorf("%s.%s has other columns than apps/lake/sql/%s.sql gives now. `lake rebuild` makes the table anew from the bucket", one.Database, one.Table, table)
		}
	}
	if err := l.views(ctx); err != nil {
		return err
	}
	if err := l.trim(ctx); err != nil {
		return err
	}
	for worker := range l.set.workers {
		if err := l.db.run(ctx, "CREATE DATABASE IF NOT EXISTS "+workDB(worker)); err != nil {
			return err
		}
		if err := l.frames(ctx, workDB(worker), false); err != nil {
			return err
		}
	}
	return nil
}

// mine fails when one of the loader's names is taken by something that it did not make: a
// view's name by a table, say. `views` would put its own in the place of it, rows and all.
func (l *loader) mine(ctx context.Context) error {
	var there []struct {
		Database string `json:"database"`
		Name     string `json:"name"`
		Engine   string `json:"engine"`
	}
	if err := l.db.rows(ctx, "", fmt.Sprintf("SELECT database, name, engine FROM system.tables WHERE database IN (%s, %s) ORDER BY database, name",
		text(open.database), text(sealed.database)), &there); err != nil {
		return err
	}
	wanted := map[string]string{"loaded": "View", "loaded_fast": "MergeTree", "loaded_older": "S3"}
	for _, s := range l.sources {
		for _, t := range s.tables {
			wanted[t.name], wanted[t.name+"_fast"], wanted[t.name+"_older"] = "View", "MergeTree", "S3"
		}
	}
	for _, one := range there {
		if engine, named := wanted[one.Name]; named && engine != one.Engine {
			return fmt.Errorf("%s.%s is there with the engine %s, and the loader needs the name for its own %s: it is left as it is, and somebody has to look",
				one.Database, one.Name, one.Engine, engine)
		}
	}
	return nil
}

// views makes the part in the bucket and the view of every table anew. Anew, because ClickHouse
// ties a table with ENGINE = S3 to the session that made it: after a restart of the server it
// reads the bucket with the machine's role only when it is made again.
func (l *loader) views(ctx context.Context) error {
	statements := []string{
		l.olderTable(open, "loaded", loadedColumns),
		// Every file's row is small and the check needs all of them: `loaded` never leaves the fast disk.
		"CREATE OR REPLACE VIEW lake.loaded SQL SECURITY INVOKER AS SELECT * FROM lake.loaded_fast",
	}
	for _, s := range l.sources {
		for _, t := range s.tables {
			for _, k := range kinds {
				statements = append(statements, l.olderTable(k, t.name, l.columns[t.name]), view(k, t.name, l.firstFast(t)))
			}
		}
	}
	for _, statement := range statements {
		if err := l.db.run(ctx, statement); err != nil {
			return err
		}
	}
	l.drawn = l.today()
	return nil
}

// slide moves the day at which the views join their parts, once a UTC day.
func (l *loader) slide(ctx context.Context) error {
	if l.drawn.Equal(l.today()) {
		return nil
	}
	if err := l.views(ctx); err != nil {
		return err
	}
	return l.trim(ctx)
}

// trim takes the days before the fast window off the fast disk. Only after `views`: a day is
// in the view at every moment, first from the fast table and then from the bucket.
func (l *loader) trim(ctx context.Context) error {
	var old []struct {
		Database string `json:"database"`
		Table    string `json:"table"`
		ID       string `json:"partition_id"`
	}
	if err := l.db.rows(ctx, "", fmt.Sprintf("SELECT DISTINCT database, table, partition_id FROM system.parts WHERE database IN (%s, %s) AND active ORDER BY database, table, partition_id",
		text(open.database), text(sealed.database)), &old); err != nil {
		return err
	}
	for _, part := range old {
		for _, s := range l.sources {
			for _, t := range s.tables {
				if part.Table != t.name+"_fast" || part.ID >= l.firstFast(t).Format("20060102") {
					continue
				}
				if err := l.db.run(ctx, fmt.Sprintf("ALTER TABLE %s.%s DROP PARTITION ID %s", part.Database, name(part.Table), text(part.ID))); err != nil {
					return err
				}
			}
		}
	}
	return nil
}
