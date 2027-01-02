// The databases, tables and views of the lake, as the contract names them ("The names it goes
// by" in notes/platform/all-data/SPEC.md of macanderson/ktrader-data):
//
//	lake.<table>_fast     MergeTree, the newest days, one partition for each UTC day of files
//	lake.<table>_older    ENGINE = S3, every Parquet file of the table in the bucket
//	lake.<table>          a view: the fast days from the first, every earlier day from the second
//	lake.trades_heard     a view of every node's row of a trade. `lake.trades` gives one row a trade
//	lake_sealed.*         the same three for the rows that are kept shut (seal.go)
//	lake_load.*           the loader's own: what it began, what it counted, how far it is, what nobody else
//	                      reads until it is sorted again (hidden.go)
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
	"regexp"
	"strconv"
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

// columnsOf asks ClickHouse which columns a table's SELECT gives. The file's name and the node
// repeat in every row of a file, so they are kept as a number for each row and the text once.
func (l *loader) columnsOf(ctx context.Context, t table) ([]column, error) {
	var columns []column
	if err := l.db.rows(ctx, ownDB, "DESCRIBE (SELECT * FROM (\n"+sqlOf(t.file()+".sql")+"\n))", &columns); err != nil {
		return nil, fmt.Errorf("the columns of %s: %w", t.file(), err)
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
		// skips every other day by these. `ts_ms` too: the view `trades` is asked by it (`same`).
		map[bool]string{true: ", INDEX recv_ns_range recv_ns TYPE minmax GRANULARITY 1, INDEX ts_ms_range ts_ms TYPE minmax GRANULARITY 1", false: ""}[strings.Contains(columns, "`recv_ns`")],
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

// viewsOf makes the views of one table. Its two parts are joined at one day: files from `first`
// on are read from the fast table, files of earlier days from the bucket.
//
// A table with `same` holds a row for each node that heard a thing. `<name>` gives one row of
// each, the one that was received first, and `<name>_heard` gives every row. ClickHouse applies
// a condition on the columns of `same` before it joins the nodes' rows, and any other condition
// after it, over every row: so such a table is asked by those columns.
func viewsOf(k kind, t table, first time.Time) []string {
	both := fmt.Sprintf(`SELECT * FROM %[1]s.%[2]s WHERE _partition_id >= '%[4]s' UNION ALL SELECT * FROM %[1]s.%[3]s WHERE %[6]s < '%[5]s'`,
		k.database, name(t.name+"_fast"), name(t.name+"_older"), first.Format("20060102"), first.Format(time.DateOnly), dayOfPath)
	if t.same == "" {
		return []string{fmt.Sprintf("CREATE OR REPLACE VIEW %s.%s SQL SECURITY INVOKER AS %s", k.database, name(t.name), both)}
	}
	return []string{
		fmt.Sprintf("CREATE OR REPLACE VIEW %s.%s SQL SECURITY INVOKER AS %s", k.database, name(t.name+heard), both),
		fmt.Sprintf("CREATE OR REPLACE VIEW %s.%s SQL SECURITY INVOKER AS SELECT * FROM (%s) ORDER BY %s, node LIMIT 1 BY %s",
			k.database, name(t.name), both, t.order, t.same),
	}
}

// The end of the name of the view with every node's row.
const heard = "_heard"

// ownTables are the loader's notes for itself. Losing them loses nothing: see load.go.
var ownTables = []string{
	// The files that a loader began to write rows of, and whether it came to their end.
	`CREATE TABLE IF NOT EXISTS lake_load.began (src_key String, state Enum8('began' = 1, 'ended' = 2), at DateTime64(9, 'UTC')) ENGINE = MergeTree ORDER BY (src_key, at)`,
	// What a count of a raw file found: plan.go picks the node by `breaks`.
	`CREATE TABLE IF NOT EXISTS lake_load.seen (src_key String, etag String, lines UInt64, blank UInt64, breaks UInt64, rule UInt8 DEFAULT 0) ENGINE = MergeTree PARTITION BY ` + dayOfKey + ` ORDER BY src_key`,
	// A disk of before the column.
	`ALTER TABLE lake_load.seen ADD COLUMN IF NOT EXISTS rule UInt8 DEFAULT 0`,
	fastFromTable,
	marketsTable,
	marketsShutFrom,
	unsortedTable,
	listsTable,
	// The columns that ../sql gives, by the SQL's hash and ClickHouse's version: asking for
	// them takes a second, and a start is wanted fast.
	`CREATE TABLE IF NOT EXISTS lake_load.shape (sql String, server String, name String, columns String) ENGINE = MergeTree ORDER BY (sql, server, name)`,
	passTable,
}

// One row for each round of `lake load`. `lake health` reads the last one.
const passTable = `CREATE TABLE IF NOT EXISTS lake_load.pass (at_ms Int64, newest_raw_ns UInt64, newest_loaded_ns UInt64, unknown_fields UInt64, problems Array(String)) ENGINE = MergeTree ORDER BY at_ms TTL toDateTime(intDiv(at_ms, 1000)) + INTERVAL 7 DAY`

func workDB(worker int) string { return fmt.Sprintf("lake_w%d", worker) }

// prepare makes what every command needs before it can read a table's columns: the databases,
// the functions and the views of ../sql over an empty `raw_lines`.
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
	// By the file of ../sql: two sources can fill one table, each by its own.
	gives := map[string]string{}
	for _, one := range known {
		gives[one.Name] = one.Columns
	}
	l.columns = map[string]string{}
	from := map[string]string{}
	var asked []string
	for _, s := range l.sources {
		for _, t := range s.tables {
			if gives[t.file()] == "" {
				columns, err := l.columnsOf(ctx, t)
				if err != nil {
					return err
				}
				gives[t.file()] = structure(columns)
				asked = append(asked, fmt.Sprintf("(%s, version(), %s, %s)", text(sqlHash()), text(t.file()), text(gives[t.file()])))
			}
			if columns, there := l.columns[t.name]; there && columns != gives[t.file()] {
				return fmt.Errorf("sql/%s.sql and sql/%s.sql fill the table %s and give other columns, in name, type or order", from[t.name], t.file(), t.name)
			}
			l.columns[t.name], from[t.name] = gives[t.file()], t.file()
		}
	}
	if len(asked) == 0 {
		return nil
	}
	return l.db.run(ctx, "INSERT INTO lake_load.shape VALUES "+strings.Join(asked, ", "))
}

const rawLinesTable = " (src_key String, src_line UInt32, node String, line String) ENGINE = Memory"

// frames makes `raw_lines` and each source's views over it in a database. The functions of ../sql belong
// to the whole server: `functions` says whether to make them too.
func (l *loader) frames(ctx context.Context, database string, functions bool) error {
	if err := l.db.run(ctx, "CREATE TABLE IF NOT EXISTS "+database+".raw_lines"+rawLinesTable); err != nil {
		return err
	}
	done := map[string]bool{}
	for _, s := range l.sources {
		for _, file := range s.frames {
			if done[file] {
				continue
			}
			done[file] = true
			for _, statement := range statements(sqlOf(file + ".sql")) {
				if !functions && strings.Contains(statement, " FUNCTION ") && !strings.Contains(statement, " VIEW ") {
					continue
				}
				if err := l.db.runIn(ctx, database, statement); err != nil {
					return fmt.Errorf("%s: %w", file, err)
				}
			}
		}
	}
	return nil
}

// ensure makes every table and view that is not there, and the views anew. A fast table that is
// there is never changed but for a number that gets more decimals (`widened`): when ../sql gives other
// columns than it has, ensure says so and `lake rebuild` makes it anew from the bucket.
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
	for _, t := range l.tables() {
		for _, k := range kinds {
			if err := l.db.run(ctx, fastTable(k.database, t.name+"_fast", l.columns[t.name], t.order)); err != nil {
				return err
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
			if wider := widened(one.Columns, columns); wider != nil {
				if err := l.db.run(ctx, fmt.Sprintf("ALTER TABLE %s.%s MODIFY COLUMN %s", one.Database, one.Table, strings.Join(wider, ", MODIFY COLUMN "))); err != nil {
					return err
				}
				continue
			}
			return fmt.Errorf("%s.%s has other columns than apps/lake/sql/%s.sql gives now. `lake rebuild` makes the table anew from the bucket", one.Database, one.Table, table)
		}
	}
	if err := l.window(ctx); err != nil {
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

var decimalForm = regexp.MustCompile(`^(Nullable\()?Decimal\(38, (\d+)\)\)?$`)

// widened gives the columns in which `want` has more decimals than `has`, when that is all that differs, and nil
// otherwise. Every row keeps its number, so the table needs no rebuild. A Parquet of before is read with the new type.
func widened(has, want string) (wider []string) {
	old, now := strings.Split(has, ", `"), strings.Split(want, ", `")
	if len(old) != len(now) {
		return nil
	}
	for i := range now {
		if old[i] == now[i] {
			continue
		}
		oldName, oldType, _ := strings.Cut(strings.TrimPrefix(old[i], "`"), "` ")
		nowName, nowType, _ := strings.Cut(strings.TrimPrefix(now[i], "`"), "` ")
		from, to := decimalForm.FindStringSubmatch(oldType), decimalForm.FindStringSubmatch(nowType)
		if oldName != nowName || from == nil || to == nil || from[1] != to[1] {
			return nil
		}
		few, _ := strconv.Atoi(from[2])
		more, _ := strconv.Atoi(to[2])
		if more <= few {
			return nil
		}
		wider = append(wider, "`"+nowName+"` "+nowType)
	}
	return wider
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
	for _, t := range l.tables() {
		wanted[t.name], wanted[t.name+"_fast"], wanted[t.name+"_older"] = "View", "MergeTree", "S3"
		if t.same != "" {
			wanted[t.name+heard] = "View"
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
	for _, t := range l.tables() {
		for _, k := range kinds {
			statements = append(statements, l.olderTable(k, t.name, l.columns[t.name]))
			statements = append(statements, viewsOf(k, t, l.firstFast(t))...)
		}
	}
	for _, statement := range statements {
		if err := l.db.run(ctx, statement); err != nil {
			return err
		}
	}
	l.drawn = l.day
	return nil
}
