// `lake rebuild`: the fast tables anew, from the Parquet in the bucket. For a disk that was
// made anew, and for a fast table whose columns ../sql has changed.
//
// Each table is filled beside the one that is there and changes places with it at the end, so
// a rebuild that is killed leaves every table as it was or whole. Run it to its end before the
// loader starts: `loaded` comes first, and a loader that finds its rows takes the files for
// loaded while the other tables are still empty. Never beside a loader that runs.
package main

import (
	"context"
	"fmt"
	"log"
	"strings"
	"time"
)

// For a statement that writes into the partitions of more days than the hundred that ClickHouse takes at once.
const everyDay = "max_partitions_per_insert_block = 0"

// swap puts a table that was filled as `<name>_new` in the place of `<name>`.
func (l *loader) swap(ctx context.Context, database, table string) error {
	var there []struct {
		N uint64 `json:"n"`
	}
	if err := l.db.rows(ctx, "", fmt.Sprintf("SELECT count() AS n FROM system.tables WHERE database = %s AND name = %s", text(database), text(table)), &there); err != nil {
		return err
	}
	if there[0].N == 0 {
		return l.db.run(ctx, fmt.Sprintf("RENAME TABLE %[1]s.%[2]s TO %[1]s.%[3]s", database, name(table+"_new"), name(table)))
	}
	if err := l.db.run(ctx, fmt.Sprintf("EXCHANGE TABLES %[1]s.%[2]s AND %[1]s.%[3]s", database, name(table+"_new"), name(table))); err != nil {
		return err
	}
	return l.db.run(ctx, fmt.Sprintf("DROP TABLE %s.%s", database, name(table+"_new")))
}

func (l *loader) rebuild(ctx context.Context) error {
	l.db.settings = loaderSettings
	if err := l.endLeftovers(ctx); err != nil {
		return err
	}
	if err := l.prepare(ctx); err != nil {
		return err
	}
	if err := l.mine(ctx); err != nil {
		return err
	}
	l.day = l.today()
	// A table that is made anew holds the window of today's settings. When that begins later than
	// the day that its note names, the note says so before the table changes places: a rebuild
	// that is killed would otherwise leave a note of days that no fast table holds any more.
	from, err := l.fastFrom(ctx)
	if err != nil {
		return err
	}
	var later []table
	for _, t := range l.tables() {
		if noted, known := from[t.name]; known && noted.Before(l.firstFast(t)) {
			later = append(later, t)
		}
	}
	if len(later) > 0 {
		if err := l.noteFastFrom(ctx, later); err != nil {
			return err
		}
	}
	fresh := func(statement string) string {
		return strings.Replace(statement, "CREATE TABLE IF NOT EXISTS", "CREATE OR REPLACE TABLE", 1)
	}
	// `loaded` first and whole: the other tables take only rows of files that it names.
	steps := []string{
		l.olderTable(open, "loaded", loadedColumns),
		fresh(fastTable(open.database, "loaded_fast_new", loadedColumns, "src_key")),
		"INSERT INTO lake.loaded_fast_new SELECT * FROM lake.loaded_older SETTINGS " + everyDay,
	}
	for _, statement := range steps {
		if err := l.db.run(ctx, statement); err != nil {
			return err
		}
	}
	if err := l.swap(ctx, open.database, "loaded_fast"); err != nil {
		return err
	}
	for _, t := range l.tables() {
		for _, k := range kinds {
			if err := l.refill(ctx, k, t); err != nil {
				return fmt.Errorf("%s.%s: %w", k.database, t.name, err)
			}
		}
	}
	// Every fast table holds its window whole now, and the start below has nothing to fill.
	if err := l.noteFastFrom(ctx, l.tables()); err != nil {
		return err
	}
	if err := l.ensure(ctx); err != nil {
		return err
	}
	log.Printf("Every fast table is made anew from the bucket. The door has to run before anybody but the loader can read: sudo systemctl restart ktrader-lake-door")
	return nil
}

// refill makes one fast table anew from its Parquet, day by day, newest first.
func (l *loader) refill(ctx context.Context, k kind, t table) error {
	filling := k.database + "." + name(t.name+"_fast_new")
	for _, statement := range []string{
		l.olderTable(k, t.name, l.columns[t.name]),
		strings.Replace(fastTable(k.database, t.name+"_fast_new", l.columns[t.name], t.order), "CREATE TABLE IF NOT EXISTS", "CREATE OR REPLACE TABLE", 1),
	} {
		if err := l.db.run(ctx, statement); err != nil {
			return err
		}
	}
	var days []struct {
		Day string `json:"day"`
	}
	// The format `One` reads no file: this lists the keys and that is all.
	if err := l.db.rows(ctx, "", fmt.Sprintf("SELECT DISTINCT %s AS day FROM s3(%s, 'One') WHERE day >= %s ORDER BY day DESC",
		dayOfPath, text(l.set.url(l.set.lakeBucket, k.folder+"/"+t.name+"/**.parquet")), text(l.firstFast(t).Format(time.DateOnly))), &days); err != nil {
		return err
	}
	for _, one := range days {
		day, err := time.Parse(time.DateOnly, one.Day)
		if err != nil {
			return fmt.Errorf("a folder date=%s in the bucket", one.Day)
		}
		from := l.parquetOf(k, t.name, l.columns[t.name], one.Day)
		loaded := fmt.Sprintf("(SELECT src_key FROM lake.loaded_fast WHERE _partition_id = '%s')", day.Format("20060102"))
		if err := l.db.run(ctx, fmt.Sprintf("INSERT INTO %s SELECT * FROM %s WHERE src_key IN %s", filling, from, loaded)); err != nil {
			return err
		}
		// Parquet of a file without a row in `loaded`: a loader died in the middle of it, and the
		// disk with its notes is gone. The next start of the loader takes such a file out whole
		// (`recover`) before it loads it again.
		if err := l.db.run(ctx, fmt.Sprintf("INSERT INTO lake_load.began SELECT DISTINCT src_key, 'began', now64(9) FROM %s WHERE src_key NOT IN %s", from, loaded)); err != nil {
			return err
		}
		log.Printf("%s.%s: %s is on the fast disk again", k.database, t.name, one.Day)
	}
	if err := l.noteHalves(ctx, k, t); err != nil {
		return err
	}
	return l.swap(ctx, k.database, t.name+"_fast")
}

// noteHalves does the same for the days that only the bucket holds, and reads none of their rows: an object's
// name says of which file it is. Only an object that no row of `loaded` stands for is opened, for its `src_key`.
func (l *loader) noteHalves(ctx context.Context, k kind, t table) error {
	var objects []struct {
		Path string `json:"path"`
	}
	if err := l.db.rows(ctx, "", fmt.Sprintf("SELECT DISTINCT _path AS path FROM s3(%s, 'One') WHERE %s < %s ORDER BY path",
		text(l.set.url(l.set.lakeBucket, k.folder+"/"+t.name+"/**.parquet")), dayOfPath, text(l.firstFast(t).Format(time.DateOnly))), &objects); err != nil {
		return err
	}
	if len(objects) == 0 {
		return nil
	}
	loaded := map[string]bool{}
	if err := l.keys(ctx, fmt.Sprintf("SELECT src_key FROM lake.loaded_fast WHERE _partition_id < '%s'", l.firstFast(t).Format("20060102")), loaded); err != nil {
		return err
	}
	known := map[string]bool{}
	for key := range loaded {
		if f, isFile := l.fileOf(key); isFile {
			known[f.lakeKey(k.folder, t.name)] = true
		}
	}
	for _, object := range objects {
		// `<bucket>/<key>`.
		_, key, _ := strings.Cut(strings.TrimPrefix(object.Path, "/"), "/")
		if known[key] {
			continue
		}
		if err := l.db.run(ctx, fmt.Sprintf("INSERT INTO lake_load.began SELECT DISTINCT src_key, 'began', now64(9) FROM s3(%s, 'Parquet', 'src_key String')",
			text(l.set.url(l.set.lakeBucket, key)))); err != nil {
			return err
		}
		log.Printf("%s.%s: %s is of a file that is not loaded: the loader takes it out at its next start", k.database, t.name, key)
	}
	return nil
}
