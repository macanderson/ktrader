// Hidden until it is sorted again. What is kept shut can grow while rows lie in the lake already: the list gets
// a line, a market of Polymarket gets a twin that is shut, or this program sorts better than the one before. The
// loader then converts each file anew, and for an old day that takes its time. Until then nobody but the login
// `loader` reads a row of such a file:
//
//   - `lake_load.unsorted` names the files. A policy of every table of `lake` leaves their rows out for `author`
//     and `judge`, in the fast tables and in the bucket (door/door.sql);
//   - the loader works out which files those are at each start, as soon as it reads another list, and after the
//     match list changed, before it loads anything else (`hide`);
//   - a file is taken out of the table once its row in `loaded` is written again (`show`), or once none of its
//     rows is left. Where that was refused, `recover` (load.go) does it in the next round;
//   - a file that began and has no row in `loaded` may have rows anywhere, sorted by the list of before. It is
//     hidden too, until `recover` has taken them away.
//
// Only what shuts more hides a file. When a line leaves the list, or a twin turns out to be open, the rows lie
// shut until the file is converted, and nothing has to be hidden meanwhile. To tell the two apart the loader notes
// with which list (`lake_load.lists`) and with which word of `match` (`shut_from` of `lake_load.markets`) it
// sorted a file. Without such a note, as on a disk that was made anew, the file is hidden.
//
// The table is made with one row, the empty name, and while that is there nobody reads anything: no loader has
// looked yet.
package main

import (
	"context"
	"fmt"
	"log"
	"slices"
	"strconv"
	"strings"
)

// door/door.sh makes the table too, by this very statement: it can run before the first loader that knows it.
const unsortedTable = `CREATE TABLE IF NOT EXISTS lake_load.unsorted (src_key String) ENGINE = MergeTree ORDER BY src_key AS SELECT '' AS src_key`

// The lines of each list by which a file was sorted, by `sealVersion`.
const listsTable = `CREATE TABLE IF NOT EXISTS lake_load.lists (name String, lines Array(String)) ENGINE = MergeTree ORDER BY name`

// noteList writes down the lines that `sealVersion` names, once for each name.
func (l *loader) noteList(ctx context.Context, f rawFile) error {
	version := sealVersion(l.seal, f)
	l.mu.Lock()
	defer l.mu.Unlock()
	if _, noted := l.lists[version]; noted || version == noList {
		return nil
	}
	lines := namesOf(touching(l.seal, f))
	if err := l.db.run(ctx, fmt.Sprintf("INSERT INTO lake_load.lists SELECT %s, [%s]", text(version), texts(lines))); err != nil {
		return err
	}
	l.lists[version] = lines
	return nil
}

func namesOf(lines []sealLine) []string {
	said := make([]string, len(lines))
	for i, line := range lines {
		said[i] = line.name()
	}
	return said
}

// covered says whether one of the noted lines shuts every row that this line shuts.
func covered(line sealLine, noted []string) bool {
	return slices.ContainsFunc(noted, func(one string) bool {
		series, from, _ := strings.Cut(one, " ")
		ms, err := strconv.ParseInt(from, 10, 64)
		if err != nil || ms > line.from.UnixMilli() {
			return false
		}
		if begins, found := strings.CutSuffix(series, "*"); found {
			return strings.HasPrefix(line.series, begins)
		}
		return !line.begins && series == line.series
	})
}

// shutsMore says whether the list and the program of today can shut a row of this file that `version` left open.
func (l *loader) shutsMore(f rawFile, version string) bool {
	lines := touching(l.seal, f)
	if len(lines) == 0 {
		return false
	}
	said := strings.Split(version, ".")
	conversion, err := strconv.Atoi(said[0])
	if err != nil || conversion < f.source.sorts || len(said) < 2 {
		return true
	}
	if said[1] == sealVersion(l.seal, f) {
		return false
	}
	noted := l.lists[said[1]]
	return slices.ContainsFunc(lines, func(line sealLine) bool { return !covered(line, noted) })
}

// twinShutsMore is a SELECT of `src_key`: the files that name an id of which `match` says now that it is shut,
// or shut from an earlier moment on, and did not when the file was sorted.
func twinShutsMore(lines []sealLine) string {
	return fmt.Sprintf(`SELECT DISTINCT named.src_key AS src_key FROM lake_load.markets AS named
LEFT JOIN (%[1]s) AS known ON known.id = named.id
WHERE (if(known.id = '', toInt64(%[2]d), known.shut_from) AS now) != named.shut_from AND now != %[3]d
    AND NOT (named.shut_from >= 0 AND now > named.shut_from)`, twins(lines), noTwin, never)
}

// hide brings `lake_load.unsorted` up to date for the files of the given sources: all of them at a start, which
// also takes the empty name away.
func (l *loader) hide(ctx context.Context, sources ...*source) error {
	want, began := map[string]bool{}, map[string]bool{}
	if err := l.keys(ctx, beganSQL, began); err != nil {
		return err
	}
	for _, s := range sources {
		if !s.named() {
			continue
		}
		var loaded []struct {
			Key     string `json:"src_key"`
			Version string `json:"version"`
		}
		if err := l.db.rows(ctx, "", "SELECT src_key, version FROM lake.loaded_fast WHERE "+s.rows(), &loaded); err != nil {
			return err
		}
		noted, turned := map[string]bool{}, map[string]bool{}
		if s.twins() {
			for statement, keys := range map[string]map[string]bool{"SELECT DISTINCT src_key FROM lake_load.markets": noted, twinShutsMore(l.seal): turned} {
				if err := l.keys(ctx, statement, keys); err != nil {
					return err
				}
			}
		}
		whole := map[string]bool{}
		for _, row := range loaded {
			whole[row.Key] = true
			f, isFile := s.parse(row.Key)
			if !isFile || len(touching(l.seal, f)) == 0 {
				continue
			}
			lost := s.twins() && !noted[row.Key] && !strings.HasSuffix(row.Version, "."+noList) && !strings.HasSuffix(row.Version, "."+noTwins)
			if l.shutsMore(f, row.Version) || turned[row.Key] || lost {
				want[row.Key] = true
			}
		}
		for key := range began {
			if f, isFile := s.parse(key); isFile && !whole[key] && len(touching(l.seal, f)) > 0 {
				want[key] = true
			}
		}
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	var more, less []string
	for key := range want {
		if !l.hidden[key] {
			more = append(more, key)
		}
	}
	for key := range l.hidden {
		ours := len(sources) == len(l.sources) || slices.ContainsFunc(sources, func(s *source) bool { _, ok := s.parse(key); return ok })
		if ours && !want[key] {
			less = append(less, key)
		}
	}
	if len(more) > 0 {
		slices.Sort(more)
		// Keys of raw files have no tab, no newline and no backslash.
		if _, err := l.db.ask(ctx, "", "INSERT INTO lake_load.unsorted FORMAT TSV", strings.NewReader(strings.Join(more, "\n")+"\n")); err != nil {
			return err
		}
		log.Printf("%d files hold rows that are to be sorted again: only the loader reads them until they are", len(more))
	}
	for _, key := range more {
		l.hidden[key] = true
	}
	slices.Sort(less)
	for some := range slices.Chunk(less, 1000) {
		if err := l.db.run(ctx, fmt.Sprintf("DELETE FROM lake_load.unsorted WHERE src_key IN (%s)", texts(some))); err != nil {
			return err
		}
	}
	for _, key := range less {
		delete(l.hidden, key)
	}
	return nil
}

// show lets everybody read a file again that was just sorted, or that has no row any more.
func (l *loader) show(ctx context.Context, f rawFile) error {
	l.mu.Lock()
	hidden := l.hidden[f.key]
	l.mu.Unlock()
	if !hidden {
		return nil
	}
	if err := l.db.run(ctx, "DELETE FROM lake_load.unsorted WHERE src_key = "+text(f.key)); err != nil {
		return err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.hidden, f.key)
	return nil
}

// recall reads the notes of earlier loaders.
func (l *loader) recall(ctx context.Context) error {
	l.hidden, l.lists = map[string]bool{}, map[string][]string{}
	var lists []struct {
		Name  string   `json:"name"`
		Lines []string `json:"lines"`
	}
	if err := l.db.rows(ctx, "", "SELECT name, lines FROM lake_load.lists", &lists); err != nil {
		return err
	}
	for _, one := range lists {
		l.lists[one.Name] = one.Lines
	}
	return l.keys(ctx, "SELECT DISTINCT src_key FROM lake_load.unsorted", l.hidden)
}

func (l *loader) keys(ctx context.Context, statement string, into map[string]bool) error {
	var found []struct {
		Key string `json:"src_key"`
	}
	if err := l.db.rows(ctx, "", statement, &found); err != nil {
		return err
	}
	for _, one := range found {
		into[one.Key] = true
	}
	return nil
}
