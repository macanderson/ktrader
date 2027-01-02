// Kept shut: the markets of Polymarket. A row of Polymarket names a market by its own ids
// (`condition_id`, and `asset_id` for one outcome of it) and no series of Kalshi. The table `match`
// says which Kalshi market each of them is a twin of, and the contract: it is shut exactly as that
// market is. So
//
//   - a row is shut when an id that it names has a twin that is shut at the row's moment;
//   - a row none of whose ids has a twin in `match` is shut too, as soon as a line of the list
//     touches its file: nobody can tell then that its market is not a shut one's twin.
//
// The newest word of a pair counts, and one of the kind `no` takes the pair away.
//
// `match` is filled from a stream of the same recorder (`source.first`), so it changes while rows
// lie in the lake already: a twin comes later, or a second one. The loader therefore notes which ids
// each file names (`lake_load.markets`), and a file's version says what `match` knew of them
// (`twinsOf`). When that changes, the version is another one, and the file is converted again.
// A disk that was made anew has no such notes: its files then have another version than `loaded`
// says, so they are converted again. That takes time and loses nothing.
package main

import (
	"context"
	"fmt"
	"log"
	"math"
	"sort"
	"strings"
	"time"
)

// The ids that the rows of each loaded file name, for a source with `table.ids`, and the moment from which `match`
// shut each of them when the file was sorted: `noTwin` for one that it did not know, -2 for a note without that.
const marketsTable = `CREATE TABLE IF NOT EXISTS lake_load.markets (src_key String, id String, shut_from Int64 DEFAULT -2) ENGINE = MergeTree PARTITION BY ` + dayOfKey + ` ORDER BY (src_key, id)`

// For a disk that has the table without it.
const marketsShutFrom = `ALTER TABLE lake_load.markets ADD COLUMN IF NOT EXISTS shut_from Int64 DEFAULT -2`

// never is the moment from which an id is shut whose twins are all open.
const never = int64(math.MaxInt64)

// noTwin stands for that moment of an id that `match` does not know.
const noTwin = int64(-1)

// idsOf is SQL over a table's columns: the ids that say whose a row is, as `match` has them here.
func idsOf(t table) string { return lowered(t.ids) }

// allIDsOf gives every id that a row names as well.
func allIDsOf(t table) string {
	if t.moreIDs == "" {
		return idsOf(t)
	}
	return lowered("arrayConcat(" + t.ids + ", " + t.moreIDs + ")")
}

func lowered(ids string) string {
	return fmt.Sprintf("arrayDistinct(arrayMap(id -> lower(id), arrayFilter(id -> id != '', %s)))", ids)
}

// twins is a SELECT of `id` and `shut_from`, in milliseconds: each id that has a twin, and the
// first moment from which one of its twins is shut.
func twins(lines []sealLine) string {
	var moments []string
	for _, line := range lines {
		matches := fmt.Sprintf("series = %s", text(line.series))
		if line.begins {
			matches = fmt.Sprintf("startsWith(series, %s)", text(line.series))
		}
		moments = append(moments, fmt.Sprintf("if(%s, toInt64(%d), toInt64(%d))", matches, line.from.UnixMilli(), never))
	}
	moments = append(moments, fmt.Sprintf("toInt64(%d)", never))
	return fmt.Sprintf(`SELECT lower(arrayJoin([condition_id, asset_id])) AS id, min(arrayMin([%s])) AS shut_from
FROM (
    SELECT condition_id, asset_id, splitByChar('-', kalshi_ticker)[1] AS series
    FROM (SELECT condition_id, asset_id, kalshi_ticker, kind, recv_ns, src_line FROM lake.match_fast
        UNION ALL SELECT condition_id, asset_id, kalshi_ticker, kind, recv_ns, src_line FROM lake_sealed.match_fast)
    GROUP BY condition_id, asset_id, kalshi_ticker
    HAVING argMax(kind, (recv_ns, src_line)) != 'no'
)
GROUP BY id HAVING id != ''`, strings.Join(moments, ", "))
}

// twinShut gives the parts of `sealedRow` for a table whose rows name ids of Polymarket.
func twinShut(lines []sealLine, t table, s *source) []string {
	ids, known := idsOf(t), "id IN (SELECT id FROM ("+twins(lines)+"))"
	moments := map[int64]bool{}
	for _, line := range lines {
		moments[line.from.UnixMilli()] = true
	}
	var any []string
	for from := range moments {
		any = append(any, fmt.Sprintf("(%s >= %d AND arrayExists(id -> id IN (SELECT id FROM (%s) WHERE shut_from = %d), %s))",
			toldOf(s.live), from, twins(lines), from, allIDsOf(t)))
	}
	sort.Strings(any)
	if t.everyID == "" {
		return append(any, fmt.Sprintf("(%s AND NOT arrayExists(id -> %s, %s))", touched(lines, s.live), known, ids))
	}
	return append(any, fmt.Sprintf("(%s AND (%s) AND (empty(%[3]s) OR arrayExists(id -> NOT (%[4]s), %[3]s)))", touched(lines, s.live), t.everyID, ids, known))
}

// twinState is a SELECT of `src_key` and `twins`, for the files of `lake_load.markets` that `where`
// names: what `match` says of the ids in each file. Two texts are equal when it says the same.
func twinState(lines []sealLine, where string) string {
	return fmt.Sprintf(`SELECT src_key, lower(hex(sum(sipHash64(named.id, if(known.id = '', toInt64(%[3]d), known.shut_from))))) AS twins
FROM (SELECT DISTINCT src_key, id FROM lake_load.markets WHERE %[1]s) AS named
LEFT JOIN (%[2]s) AS known ON known.id = named.id
GROUP BY src_key`, where, twins(lines), noTwin)
}

// The state of a file that names no id.
const noTwins = "0"

// noteMarkets writes down which ids the rows of a file name, and what `match` says of each. The rows lie in the
// worker's tables, and were sorted by the same word: `match` is loaded before any other stream, and not beside one.
func (l *loader) noteMarkets(ctx context.Context, work string, f rawFile) error {
	var named []string
	for _, table := range f.source.feeds(f.stream) {
		if t := f.source.table(table); t.ids != "" {
			named = append(named, fmt.Sprintf("SELECT arrayJoin(%s) AS id FROM %s", allIDsOf(t), name("rows_"+table)))
		}
	}
	if len(named) == 0 {
		return nil
	}
	return l.db.runIn(ctx, work, fmt.Sprintf("INSERT INTO lake_load.markets SELECT %s, named.id, if(known.id = '', toInt64(%d), known.shut_from) FROM (SELECT DISTINCT id FROM (%s)) AS named LEFT JOIN (%s) AS known ON known.id = named.id",
		text(f.key), noTwin, strings.Join(named, " UNION ALL "), twins(l.seal)))
}

// twinsOf gives what `match` says now of the ids in each file that `where` names, by the file's key.
func (l *loader) twinsOf(ctx context.Context, where string) (map[string]string, error) {
	var found []struct {
		Key   string `json:"src_key"`
		Twins string `json:"twins"`
	}
	if err := l.db.rows(ctx, "", twinState(l.seal, where), &found); err != nil {
		return nil, err
	}
	said := map[string]string{}
	for _, one := range found {
		said[one.Key] = one.Twins
	}
	return said, nil
}

// twinsMoved makes the next rounds list every day again that has a file of the source which was
// sorted by another word of `match` than today's. Called after rows of `match` came or went.
func (l *loader) twinsMoved(ctx context.Context, s *source) error {
	var days []struct {
		Day string `json:"day"`
	}
	// The end of a version is the state (`loader.version`), and one without a state is open anyway.
	if err := l.db.rows(ctx, "", fmt.Sprintf(`SELECT DISTINCT extract(src_key, 'date=([0-9-]{10})') AS day
FROM (SELECT src_key, splitByChar('.', version) AS said FROM lake.loaded_fast WHERE %s AND length(said) = 3) AS loaded
LEFT JOIN (%s) AS now ON now.src_key = loaded.src_key
WHERE if(now.twins = '', '%s', now.twins) != loaded.said[3] ORDER BY day`, s.rows(), twinState(l.seal, "1"), noTwins), &days); err != nil {
		return err
	}
	for _, one := range days {
		log.Printf("%s: the match list says something else of its markets now: the day is looked at again", one.Day)
		delete(l.checked, one.Day)
		if day, err := time.Parse(time.DateOnly, one.Day); err == nil && !day.Before(l.today().AddDate(0, 0, -1)) {
			l.warm = time.Time{}
		}
	}
	return nil
}
