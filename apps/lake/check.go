// `lake check <UTC day>`: for each source (sources.go), stream and hour of the day, the lines of the
// raw files that are not empty against the rows of all tables. It ends with 1 when they differ.
//
// It counts anew and trusts no number that the loader wrote down:
//
//   - every loaded raw file is read again, and its lines are counted;
//   - the rows of each file are counted in the Parquet of every table, open and shut, and have to
//     be as many as the loader wrote;
//   - every line that is not empty has to have a row there, and where a line gives one row there
//     have to be as many rows as lines;
//   - a row that is one part of its line is there once (`table.parts`);
//   - and in the fast tables, for the tables whose fast part holds the day (window.go): each
//     file has to have as many rows of as many lines there as in Parquet, and the same parts;
//   - every five minutes of a stream that a recorder has a file of have to be loaded from one
//     node, and every file of a stream that is loaded from all nodes. A filler (fill.go) is beside them:
//     its rows are counted against the lines that the loader took from it, as only the loader knows which;
//   - every loaded file was converted by today's SQL (`source.conversion`);
//   - no table may hold rows of a file that `loaded` does not name;
//   - every row is sorted by the list of what is kept shut once more, and none may lie on the
//     other side (`misplaced`).
//
// It prints counts and names of files, never a row: the day holds rows that are kept shut.
package main

import (
	"context"
	"fmt"
	"io"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

type hourCount struct {
	files, raw, parquet, fast uint64
	wrong                     []string
}

func (l *loader) check(ctx context.Context, day time.Time, out io.Writer) error {
	l.db.settings = loaderSettings
	partition, folder := day.Format("20060102"), day.Format(time.DateOnly)
	units := map[string]*hourCount{}
	unitOf := func(f rawFile) *hourCount {
		if units[f.unit()] == nil {
			units[f.unit()] = &hourCount{}
		}
		return units[f.unit()]
	}
	var other []string
	for _, s := range l.sources {
		if day.Before(s.since) {
			continue
		}
		files, err := l.list(ctx, s, scope{day: day, hour: -1})
		if err != nil {
			return err
		}
		listed := map[string]rawFile{}
		for _, f := range files {
			listed[f.key] = f
		}
		var loaded []struct {
			Key   string `json:"src_key"`
			Etag  string `json:"etag"`
			Lines uint64 `json:"lines"`
			Blank uint64 `json:"blank"`
			Rows  uint64 `json:"rows"`
			// As `loader.version` writes it.
			Version string `json:"version"`
		}
		err = l.db.rows(ctx, "", fmt.Sprintf("SELECT src_key, etag, lines, blank, rows, version FROM lake.loaded_fast WHERE _partition_id = '%s' AND %s ORDER BY src_key", partition, s.rows()), &loaded)
		if unknownTable(err) {
			return fmt.Errorf("the lake has no tables yet: `lake load` or `lake rebuild` makes them")
		} else if err != nil {
			return err
		}
		// The days that a fast table holds whole, as the loader noted them: after the window
		// was made wider the loader fills them first, and until then the views read the bucket.
		fastFrom, err := l.fastFrom(ctx)
		if err != nil && !unknownTable(err) {
			return err
		}
		held, wrote, took := map[string]bool{}, map[string]uint64{}, map[string]uint64{}
		var again []rawFile
		for _, row := range loaded {
			f, isFile := s.parse(row.Key)
			if !isFile {
				continue
			}
			held[row.Key], wrote[row.Key] = true, row.Rows
			if strings.Contains(row.Version, fillMark) {
				took[row.Key] = row.Lines
			}
			// The rest of the version is the list of what is kept shut: `misplaced` looks at the rows themselves.
			if conversion, _, _ := strings.Cut(row.Version, "."); conversion != strconv.Itoa(f.conversion()) {
				unitOf(f).wrong = append(unitOf(f).wrong, fmt.Sprintf("%s is of conversion %q, and today's is %d", row.Key, conversion, f.conversion()))
			}
			now, found := listed[row.Key]
			switch {
			case !found:
				unitOf(f).wrong = append(unitOf(f).wrong, row.Key+" is loaded and is not in the bucket any more")
			case now.etag != row.Etag:
				unitOf(f).wrong = append(unitOf(f).wrong, row.Key+" has changed since it was loaded")
			default:
				again = append(again, now)
			}
		}
		// Every five minutes that have a file, and every file where all nodes are loaded or there are none.
		covered, wanted, from := map[string]bool{}, map[string]rawFile{}, map[string]rawFile{}
		for _, f := range files {
			slot := fmt.Sprintf("%s %d", f.unit(), f.slot())
			if s.everyNode(f.stream) || len(s.nodes) == 0 {
				slot = f.key
			}
			_, filler := took[f.key]
			covered[slot] = covered[slot] || (held[f.key] && !filler)
			if held[f.key] && !filler {
				if other, found := from[slot]; found && other.node != f.node {
					unitOf(f).wrong = append(unitOf(f).wrong, fmt.Sprintf("the same five minutes are loaded from two nodes: %s and %s", other.key, f.key))
				}
				from[slot] = f
			}
			if _, found := wanted[slot]; !found {
				wanted[slot] = f
			}
		}
		for slot, f := range wanted {
			if !covered[slot] {
				at := time.Unix(0, int64(f.slot()*slotLength)).UTC().Format("15:04")
				unitOf(f).wrong = append(unitOf(f).wrong, fmt.Sprintf("nothing is loaded of the five minutes from %s, and %s is there", at, f.key))
			}
		}
		// The raw files again, several at a time. Of a filler only the loader knows which lines were wanted.
		counts, err := l.countAll(ctx, slices.DeleteFunc(slices.Clone(again), func(f rawFile) bool { _, filler := took[f.key]; return filler }))
		if err != nil {
			return err
		}
		raw := map[string]uint64{}
		for _, f := range again {
			raw[f.key] = counts[f.key].Lines - counts[f.key].Blank
			if lines, filler := took[f.key]; filler {
				raw[f.key] = lines
			}
			unitOf(f).files++
			unitOf(f).raw += raw[f.key]
		}
		parquet := map[string]uint64{}
		severalRows := false
		var inEvery []string
		for _, t := range s.tables {
			severalRows = severalRows || t.parts != ""
			for _, k := range kinds {
				of := l.parquetOf(k, t.name, "src_key String, src_line UInt32", folder)
				inEvery = append(inEvery, "SELECT src_key, src_line FROM "+of+" WHERE "+s.rows())
				if t.parts != "" {
					of = olderOf(k, t, folder)
				}
				inParquet, err := l.rowsByFile(ctx, of, t.parts)
				if err != nil {
					return err
				}
				if t.parts != "" {
					twice, err := l.twice(ctx, k, t, folder, inParquet)
					if err != nil {
						return err
					}
					for key, n := range twice {
						if f, isFile := l.fileOf(key); isFile && f.source == s {
							unitOf(f).wrong = append(unitOf(f).wrong, fmt.Sprintf("%s.%s has %d rows of %s twice in Parquet", k.database, t.name, n, key))
						}
					}
				}
				inFast := inParquet
				if first, noted := fastFrom[t.name]; noted && !day.Before(first) {
					if inFast, err = l.rowsByFile(ctx, fmt.Sprintf("%s.%s WHERE _partition_id = '%s'", k.database, name(t.name+"_fast"), partition), t.parts); err != nil {
						return err
					}
				}
				keys := map[string]bool{}
				for key := range inParquet {
					keys[key] = true
				}
				for key := range inFast {
					keys[key] = true
				}
				for key := range keys {
					f, isFile := l.fileOf(key)
					if !isFile {
						// Every source that feeds the table finds it, and one of them says so.
						if line := fmt.Sprintf("%s.%s has %d rows of %q, which is no raw file", k.database, t.name, max(inParquet[key].Rows, inFast[key].Rows), key); !slices.Contains(other, line) {
							other = append(other, line)
						}
						continue
					}
					if f.source != s {
						// Another source feeds the table too, and its turn comes.
						continue
					}
					unit := unitOf(f)
					unit.parquet += inParquet[key].Rows
					unit.fast += inFast[key].Rows
					parquet[key] += inParquet[key].Rows
					if inParquet[key].Rows != inFast[key].Rows {
						unit.wrong = append(unit.wrong, fmt.Sprintf("%s.%s has %d rows of %s in Parquet and %d in the fast table", k.database, t.name, inParquet[key].Rows, key, inFast[key].Rows))
					} else if inParquet[key].Lines != inFast[key].Lines {
						unit.wrong = append(unit.wrong, fmt.Sprintf("%s.%s has rows of %d lines of %s in Parquet and of %d in the fast table", k.database, t.name, inParquet[key].Lines, key, inFast[key].Lines))
					} else if inParquet[key].Sum != inFast[key].Sum {
						unit.wrong = append(unit.wrong, fmt.Sprintf("%s.%s has other parts of the lines of %s in Parquet than in the fast table", k.database, t.name, key))
					}
					if !held[key] {
						unit.wrong = append(unit.wrong, fmt.Sprintf("%s.%s has %d rows of %s, which `loaded` does not name", k.database, t.name, max(inParquet[key].Rows, inFast[key].Rows), key))
					}
				}
			}
		}
		// The lines that have a row in any table, open or shut: `distinct (src_key, src_line)`.
		lines, err := l.rowsByFile(ctx, "("+strings.Join(inEvery, " UNION ALL ")+")", "")
		if err != nil {
			return err
		}
		// Every row of the day sorted by the list once more: none on the wrong side.
		misplaced, err := l.misplaced(ctx, s, day, fastFrom)
		if err != nil {
			return err
		}
		other = append(other, misplaced...)
		for _, f := range again {
			switch {
			case !severalRows && raw[f.key] != parquet[f.key]:
				unitOf(f).wrong = append(unitOf(f).wrong, fmt.Sprintf("%s has %d lines that are not empty and %d rows", f.key, raw[f.key], parquet[f.key]))
			case raw[f.key] != lines[f.key].Lines:
				unitOf(f).wrong = append(unitOf(f).wrong, fmt.Sprintf("%s has %d lines that are not empty and %d of them have rows", f.key, raw[f.key], lines[f.key].Lines))
			case wrote[f.key] != parquet[f.key]:
				unitOf(f).wrong = append(unitOf(f).wrong, fmt.Sprintf("%s has %d rows, and the loader wrote %d", f.key, parquet[f.key], wrote[f.key]))
			}
		}
	}
	names := make([]string, 0, len(units))
	for unit := range units {
		names = append(names, unit)
	}
	sort.Strings(names)
	var total hourCount
	differing := 0
	for _, unit := range names {
		count := units[unit]
		total.files += count.files
		total.raw += count.raw
		total.parquet += count.parquet
		if len(count.wrong) == 0 {
			continue
		}
		differing++
		sort.Strings(count.wrong)
		fmt.Fprintf(out, "%s: %d lines that are not empty, %d rows in Parquet, %d rows in the fast tables\n  %s\n",
			unit, count.raw, count.parquet, count.fast, strings.Join(count.wrong, "\n  "))
	}
	for _, line := range other {
		fmt.Fprintln(out, line)
	}
	if differing > 0 || len(other) > 0 {
		fmt.Fprintf(out, "%s: %d of %d streams and hours differ\n", folder, differing, len(names))
		return differs
	}
	if len(names) == 0 {
		fmt.Fprintf(out, "%s: no raw file of that day is in the bucket\n", folder)
		return differs
	}
	fmt.Fprintf(out, "%s: %d files of %d streams and hours, %d lines that are not empty, %d rows: nothing differs\n", folder, total.files, len(names), total.raw, total.parquet)
	return nil
}

// misplaced counts, for each table whose rows can name a market, the rows of the day that lie on the
// other side than the list says: shut rows in `lake`, and rows in `lake_sealed` that nothing
// shuts. So a lake that was loaded with another list, or by a loader with another rule, is seen
// before anybody reads it.
func (l *loader) misplaced(ctx context.Context, s *source, day time.Time, fastFrom map[string]time.Time) (found []string, err error) {
	for _, t := range s.tables {
		rule := sealedRow(l.seal, t, s)
		if rule == "0" && !s.named() {
			continue
		}
		for _, k := range kinds {
			wrong, what := rule, "that the list keeps shut"
			if k == sealed {
				wrong, what = "NOT ("+rule+")", "that the list does not shut"
			}
			parts := []string{fmt.Sprintf("%s.%s WHERE %s = %s AND %s",
				k.database, name(t.name+"_older"), dayOfPath, text(day.Format(time.DateOnly)), s.rows())}
			if first, noted := fastFrom[t.name]; noted && !day.Before(first) {
				parts = append(parts, fmt.Sprintf("%s.%s WHERE _partition_id = %s AND %s",
					k.database, name(t.name+"_fast"), text(day.Format("20060102")), s.rows()))
			}
			for _, part := range parts {
				var counted []struct {
					N uint64 `json:"n"`
				}
				if err := l.db.rows(ctx, "", fmt.Sprintf("SELECT count() AS n FROM %s AND (%s)", part, wrong), &counted); err != nil {
					return nil, err
				}
				if counted[0].N > 0 {
					table, _, _ := strings.Cut(part, " ")
					found = append(found, fmt.Sprintf("%s holds %d rows of %s %s", table, counted[0].N, day.Format(time.DateOnly), what))
				}
			}
		}
	}
	return found, nil
}

// fileRows is what a part of the lake has of one raw file: rows, and the lines that they came from.
type fileRows struct {
	Rows  uint64 `json:"n"`
	Lines uint64 `json:"lines"`
	// Of which parts of the lines, for a table with `parts`: one number for all of them together.
	Sum uint64 `json:"sum"`
}

// olderOf is the Parquet of one table and day with every column, where `parquetOf` has those that it is given.
func olderOf(k kind, t table, day string) string {
	return fmt.Sprintf("%s.%s WHERE %s = %s", k.database, name(t.name+"_older"), dayOfPath, text(day))
}

// twice counts the rows of each file that stand in Parquet a second time in a table with `parts`. One hour at a
// time: a day of books has too many different rows to hold at once.
func (l *loader) twice(ctx context.Context, k kind, t table, day string, rows map[string]fileRows) (map[string]uint64, error) {
	hours, twice := map[int]bool{}, map[string]uint64{}
	for key := range rows {
		if f, isFile := l.fileOf(key); isFile {
			hours[f.hour] = true
		}
	}
	for hour := range hours {
		var found []struct {
			Key string `json:"src_key"`
			N   uint64 `json:"n"`
		}
		if err := l.db.rows(ctx, "", fmt.Sprintf("SELECT src_key, count() - uniqExact((src_line, %s)) AS n FROM %s AND position(_path, '/hour=%02d/') > 0 GROUP BY src_key HAVING n > 0",
			t.parts, olderOf(k, t, day), hour), &found); err != nil {
			return nil, err
		}
		for _, one := range found {
			twice[one.Key] += one.N
		}
	}
	return twice, nil
}

// rowsByFile counts the rows of each raw file in one part of a table, or in several together. `parts`: table.parts.
func (l *loader) rowsByFile(ctx context.Context, from, parts string) (map[string]fileRows, error) {
	sum := "toUInt64(0)"
	if parts != "" {
		sum = "sum(cityHash64((src_line, " + parts + ")))"
	}
	var found []struct {
		Key string `json:"src_key"`
		fileRows
	}
	if err := l.db.rows(ctx, "", "SELECT src_key, count() AS n, groupBitmap(src_line) AS lines, "+sum+" AS sum FROM "+from+" GROUP BY src_key", &found); err != nil {
		return nil, err
	}
	rows := map[string]fileRows{}
	for _, one := range found {
		rows[one.Key] = one.fileRows
	}
	return rows, nil
}
