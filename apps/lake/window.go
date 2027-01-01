// The fast window: which days of a table lie on the fast disk, and what happens when that
// changes. The newest `LAKE_FAST_DAYS` days, today included, and `LAKE_FAST_BOOK_DAYS` for the
// whole order book (`settings.fastDays`).
//
// A view reads the days from `firstFast` on from the fast table and every earlier day from the
// bucket. So the fast table has to hold every file of those days, also after the setting was
// raised: the loader notes from which day on each fast table is whole (`lake_load.fast_from`),
// and a start that finds a wider window fills the days between from the Parquet in the bucket,
// before any view reads them from the fast table.
//
//	wider     fill the new days, note the new first day, then draw the views
//	narrower  draw the views, note the new first day, then take the old days off the fast disk
//
// Killed anywhere, the note names a day from which on the fast table is whole, and the views
// read no earlier day from it. Once a UTC day the window moves on by one day: `slide`.
//
// A window belongs to one UTC day (`loader.day`), and only `window` and `rebuild` take a new one
// from the clock. So a file that is loaded just after midnight still goes where the note and the
// views have its day, until the next round moves all three.
package main

import (
	"context"
	"fmt"
	"log"
	"strings"
	"time"
)

// The first day from which on a fast table holds every loaded file, as the loader noted it last.
const fastFromTable = `CREATE TABLE IF NOT EXISTS lake_load.fast_from (name String, first Date, at DateTime64(9, 'UTC')) ENGINE = MergeTree ORDER BY (name, at)`

// firstFast is the first day whose files lie in a table's fast part: the newest `days` days,
// the window's own day included. With 0 days it is the day after, and nothing lies there.
func (l *loader) firstFast(t table) time.Time {
	days := l.set.fastDays
	if t.book {
		days = l.set.fastBookDays
	}
	return l.day.AddDate(0, 0, 1-days)
}

func (l *loader) inFast(t table, f rawFile) bool {
	return f.day >= l.firstFast(t).Format(time.DateOnly)
}

// fastFrom reads the loader's note: table to the first day that its fast part holds whole. A
// table without a note holds no day whole.
func (l *loader) fastFrom(ctx context.Context) (map[string]time.Time, error) {
	var noted []struct {
		Name  string `json:"name"`
		First string `json:"first"`
	}
	if err := l.db.rows(ctx, "", "SELECT name, toString(argMax(first, at)) AS first FROM lake_load.fast_from GROUP BY name", &noted); err != nil {
		return nil, err
	}
	from := map[string]time.Time{}
	for _, one := range noted {
		day, err := time.Parse(time.DateOnly, one.First)
		if err != nil {
			return nil, fmt.Errorf("lake_load.fast_from names the day %q for %s", one.First, one.Name)
		}
		from[one.Name] = day
	}
	return from, nil
}

// window makes the fast tables and the views fit the window that the settings name today.
func (l *loader) window(ctx context.Context) error {
	l.day = l.today()
	from, err := l.fastFrom(ctx)
	if err != nil {
		return err
	}
	changed := false
	for _, s := range l.sources {
		for _, t := range s.tables {
			noted, known := from[t.name]
			changed = changed || !known || !noted.Equal(l.firstFast(t))
			if known && !noted.After(l.firstFast(t)) {
				continue
			}
			days, err := l.fill(ctx, t, noted, known)
			if err != nil {
				return fmt.Errorf("filling the fast table of %s: %w", t.name, err)
			}
			// A table that took long is not filled again by the next start.
			if days > 0 {
				if err := l.noteFastFrom(ctx, []table{t}); err != nil {
					return err
				}
			}
		}
	}
	if err := l.views(ctx); err != nil {
		return err
	}
	// Before `trim`: a note that still named a day which is off the fast disk would keep a later
	// start with a wider window from filling it.
	if changed {
		var all []table
		for _, s := range l.sources {
			all = append(all, s.tables...)
		}
		if err := l.noteFastFrom(ctx, all); err != nil {
			return err
		}
	}
	return l.trim(ctx)
}

func (l *loader) noteFastFrom(ctx context.Context, tables []table) error {
	var rows []string
	for _, t := range tables {
		rows = append(rows, fmt.Sprintf("(%s, %s, now64(9))", text(t.name), text(l.firstFast(t).Format(time.DateOnly))))
	}
	return l.db.run(ctx, "INSERT INTO lake_load.fast_from VALUES "+strings.Join(rows, ", "))
}

// fill puts the days from the window's first day up to `before` into a table's fast part, from
// the Parquet of the files that `loaded` names. `known` false: the fast part holds no day whole,
// so every day of the window is filled. A day's partition is emptied first: a fill that was
// killed may have left a part of it.
func (l *loader) fill(ctx context.Context, t table, before time.Time, known bool) (filled int, err error) {
	where := fmt.Sprintf("_partition_id >= '%s'", l.firstFast(t).Format("20060102"))
	if known {
		where += fmt.Sprintf(" AND _partition_id < '%s'", before.Format("20060102"))
	}
	var days []struct {
		ID string `json:"id"`
	}
	if err := l.db.rows(ctx, "", "SELECT DISTINCT _partition_id AS id FROM lake.loaded_fast WHERE "+where+" ORDER BY id DESC", &days); err != nil {
		return 0, err
	}
	for _, one := range days {
		day, err := time.Parse("20060102", one.ID)
		if err != nil {
			return filled, fmt.Errorf("lake.loaded_fast has a partition %q", one.ID)
		}
		for _, k := range kinds {
			fast := k.database + "." + name(t.name+"_fast")
			for _, statement := range []string{
				fmt.Sprintf("ALTER TABLE %s DROP PARTITION ID %s", fast, text(one.ID)),
				fmt.Sprintf("INSERT INTO %s SELECT * FROM %s WHERE src_key IN (SELECT src_key FROM lake.loaded_fast WHERE _partition_id = %s)",
					fast, l.parquetOf(k, t.name, l.columns[t.name], day.Format(time.DateOnly)), text(one.ID)),
			} {
				if err := l.db.run(ctx, statement); err != nil {
					return filled, err
				}
			}
		}
		filled++
		log.Printf("%s: %s is on the fast disk now", t.name, day.Format(time.DateOnly))
	}
	return filled, nil
}

// slide moves the day at which the views join their parts, once a UTC day.
func (l *loader) slide(ctx context.Context) error {
	if l.drawn.Equal(l.today()) {
		return nil
	}
	return l.window(ctx)
}

// trim takes the days before the fast window off the fast disk. Only after `views` and the note:
// a day is in the view at every moment, first from the fast table and then from the bucket.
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
