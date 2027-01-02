// Kept shut: which rows go to `v1-sealed/` and the database `lake_sealed`, so that tests which
// run stay fair. Only the login `loader` reads there.
//
// Which series are kept shut stands nowhere in this repository. The list is a file of
// macanderson/ktrader-data that the loader is given at run time: `LAKE_SEALED` names it, and on
// the server it is /etc/ktrader/sealed.tsv. Without a list the loader does not run: no list is
// never "nothing is kept shut". Tests use made-up series.
//
// The rule is the contract's ("Kept shut" in notes/platform/all-data/SPEC.md of
// macanderson/ktrader-data). A row is shut when
//
//   - its market's series, the ticker up to the first `-`, is a line of the list, or begins
//     with a line that ends in `*`, and
//   - the moment that the row tells of is at or after the line's `from`: `ts_ms` when the source
//     sent one, and else `recv_ns`. Of a source that is recorded while it happens (`source.live`)
//     a row that was received at or after `from` is shut as well, whatever its `ts_ms` says: a
//     wrong time in a frame then opens nothing. Of one that fetches the past only `ts_ms`
//     counts, and a row without it is shut.
//
// A row is shut by every series that one of its texts names as well, wherever in it: the message of a
// combo names the markets it is made of, and a field that is new can name any. And where a row has to
// say whose it is and does not, it is shut in every file that a line touches.
//
// A market of Polymarket names no series. It is shut exactly as the Kalshi markets are whose twins
// the table `match` says it is, and shut as well while `match` knows no twin of it: twins.go.
//
// A line opens by a pull request that names the result of its test, never by a date. A new or
// changed line moves what is loaded already: `sealVersion` is part of a file's version, and the
// loader converts a file again whose version is another one. `lake load` reads the list again
// every round, so nobody has to start it anew.
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"regexp"
	"strings"
	"time"
)

type sealLine struct {
	// A series, or with `begins` what a series begins with.
	series string
	begins bool
	// Rows that tell of this moment or a later one are shut.
	from time.Time
}

// sealHead is the line that names the columns. A file without it is not the list.
const sealHead = "series\tfrom\topens_when\tsource"

var (
	// A series as the list writes it, with `*` at its end for every series that begins so.
	sealSeries = regexp.MustCompile(`^KX[A-Z0-9]*[A-Z0-9]\*?$`)
	sealMoment = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$`)
)

// readSeal reads the list: lines with `#` are comments, then the head, then one line for each
// series with tabs between its four columns. The last two say what opens the line and which
// document says so: they are for people and are not read. A wrong line is named by its number
// and never by its text, which is a line of a list that may not stand in a log.
func readSeal(path string) ([]sealLine, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("the list of the series that are kept shut cannot be read: %w", err)
	}
	var lines []sealLine
	head := false
	for i, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSuffix(line, "\r")
		if strings.TrimSpace(line) == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if !head {
			if line != sealHead {
				return nil, fmt.Errorf("line %d of %s has to name the columns: series, from, opens_when, source, with tabs between", i+1, path)
			}
			head = true
			continue
		}
		columns := strings.Split(line, "\t")
		if len(columns) != 4 || !sealSeries.MatchString(columns[0]) || !sealMoment.MatchString(columns[1]) {
			return nil, fmt.Errorf("line %d of %s is no series (with * at its end for all that begin so), its first moment as 2027-01-01T00:00:00Z, what opens it and who says so", i+1, path)
		}
		from, err := time.Parse(time.RFC3339, columns[1])
		if err != nil {
			return nil, fmt.Errorf("line %d of %s has no moment in `from`", i+1, path)
		}
		series, begins := strings.CutSuffix(columns[0], "*")
		lines = append(lines, sealLine{series: series, begins: begins, from: from.UTC()})
	}
	if len(lines) == 0 {
		return nil, fmt.Errorf("%s names no series: a list without a line is no list", path)
	}
	return lines, nil
}

// name is the line as the list writes it, with its moment: what a version is made of.
func (l sealLine) name() string {
	series := l.series
	if l.begins {
		series += "*"
	}
	return fmt.Sprintf("%s %d", series, l.from.UnixMilli())
}

// sameSeal says whether two lists shut the same rows.
func sameSeal(a, b []sealLine) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i].name() != b[i].name() {
			return false
		}
	}
	return true
}

// pastReach is how long after the start in its name a file of a source that fetches the past can hold
// moments: a whole day, and an hour to spare.
const pastReach = 25 * time.Hour

// touches says whether a line of the list can shut a row of this file. A file can hold lines of the
// hour before its own by a few milliseconds, and never of a later hour than its folder's. So a line
// counts for a file from one hour before, and for one that holds the past from `pastReach` before.
func (l sealLine) touches(f rawFile) bool {
	reach := time.Hour
	if !f.source.live {
		reach = pastReach
	}
	return f.ns+uint64(reach) >= uint64(l.from.UnixNano())
}

// touching gives the lines that can shut a row of this file.
func touching(lines []sealLine, f rawFile) (all []sealLine) {
	for _, line := range lines {
		if line.touches(f) {
			all = append(all, line)
		}
	}
	return all
}

// The name of no line at all.
const noList = "open"

// sealVersion names the lines that can shut a row of this file. Another list gives another name.
func sealVersion(lines []sealLine, f rawFile) string {
	said := namesOf(touching(lines, f))
	if len(said) == 0 {
		return noList
	}
	sum := sha256.Sum256([]byte(strings.Join(said, "\n")))
	return hex.EncodeToString(sum[:4])
}

// fileNs is SQL over the common columns: the time in the file's name, when its first line came.
const fileNs = `toUInt64OrZero(extract(src_key, '/([0-9]+)(?:\\.cut)?\\.tsv'))`

// toldOf is SQL over the common columns: the moment that a row tells of, in milliseconds. A line
// without a readable time of receipt counts as received when its file began.
func toldOf(live bool) string {
	if live {
		return "greatest(ts_ms, toInt64(intDiv(if(recv_ns = 0, " + fileNs + ", recv_ns), 1000000)))"
	}
	return "ts_ms"
}

// shut is SQL over the common columns and `series`, a text: 1 for a row that is kept shut.
func shut(lines []sealLine, series string, live bool) string {
	var list []string
	for _, line := range lines {
		list = append(list, fmt.Sprintf("(%s, %t, toInt64(%d))", text(line.series), line.begins, line.from.UnixMilli()))
	}
	if len(list) == 0 {
		return "0"
	}
	return fmt.Sprintf("arrayExists(line -> if(line.2, startsWith(%[1]s, line.1), (%[1]s) = line.1) AND %[2]s >= line.3, [%[3]s])",
		series, toldOf(live), strings.Join(list, ", "))
}

// shutByText is SQL over the common columns and `said`, a text: 1 for a row that is kept shut because the text
// names a series of the list. Each series is looked for as it stands, in capitals or not and whatever comes before
// it: in JSON that can be the letter of an escape (`\nKX…`). Behind it a letter or a digit would make it another
// series, unless the line is for all that begin so.
func shutByText(lines []sealLine, said string, live bool) []string {
	var any []string
	for _, line := range lines {
		names := fmt.Sprintf("position(upper(%s), %s) > 0", said, text(line.series))
		if !line.begins {
			names += fmt.Sprintf(" AND match(upper(%s), %s)", said, text(line.series+"([^A-Z0-9]|$)"))
		}
		any = append(any, fmt.Sprintf("(%s >= %d AND %s)", toldOf(live), line.from.UnixMilli(), names))
	}
	return any
}

// touched is SQL over the common columns: 1 for a row of a file that a line of the list touches. In a
// source that fetches the past it is always 1: what nobody can tell there is rare and stays shut, so
// that a new line makes the loader read only those files again that can hold its days.
func touched(lines []sealLine, live bool) string {
	if len(lines) == 0 {
		return "0"
	}
	if !live {
		return "1"
	}
	first := lines[0].from
	for _, line := range lines {
		if line.from.Before(first) {
			first = line.from
		}
	}
	return fmt.Sprintf("%s + %d >= %d", fileNs, uint64(time.Hour), uint64(first.UnixNano()))
}

// sealedRow is SQL over the columns of a table: 1 for a row that goes to `v1-sealed/`. The loader
// sorts by it, and `lake check` once more, over the rows of a whole day. What a table's row says of
// its market stands with the table in sources.go.
//
// A table with a market in its columns (`series`): by the series of that market and the moment. By every
// series that the row's texts name as well (`texts`). A row whose market nobody can tell (`untold`) is shut
// when a line of the list touches its file (`touched`): it can be the half of a frame with a price.
func sealedRow(lines []sealLine, t table, s *source) string {
	if len(lines) == 0 {
		return "0"
	}
	var any []string
	if t.always != "" {
		any = append(any, "("+t.always+")")
	}
	if t.untold != "" {
		any = append(any, fmt.Sprintf("((%s) AND %s)", t.untold, touched(lines, s.live)))
	}
	for _, series := range t.series {
		any = append(any, shut(lines, series, s.live))
	}
	for _, said := range t.texts {
		any = append(any, shutByText(lines, said, s.live)...)
	}
	if t.ids != "" {
		any = append(any, twinShut(lines, t, s)...)
	}
	if len(any) == 0 {
		return "0"
	}
	return strings.Join(any, " OR ")
}

func texts(all []string) string {
	quoted := make([]string, len(all))
	for i, one := range all {
		quoted[i] = text(one)
	}
	return strings.Join(quoted, ", ")
}
