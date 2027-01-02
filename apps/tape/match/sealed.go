package match

import (
	"fmt"
	"os"
	"regexp"
	"strings"
	"time"
)

// Kept shut: Kalshi writes the level that a short window has to beat into the event's title, so the words of
// such a market are numbers too. Of a series on the list they go to nobody: not into the sample for the second
// agent, not to a judge, not into `waiting.jsonl`, and its volume is in no sum. Its rows stay: a row holds names
// and times.
//
// Which series these are stands nowhere in this repository. The list is a file that is given at run time
// (README.md, "Series that are kept shut"). No list is never "nothing is kept shut": without one Run refuses,
// and every market counts as kept shut.

// SealedList holds the series that are kept shut. Nil and an empty one shut every series.
type SealedList struct {
	series map[string]bool
	// begins are the lines with a `*` at the end: every series that begins so.
	begins []string
}

// sealedHead is the line that names the columns. A file without it is not the list.
const sealedHead = "series\tfrom\topens_when\tsource"

// oneSeries is a series as the list writes it, with `*` at its end for every series that begins so.
var oneSeries = regexp.MustCompile(`^KX[A-Z0-9]*[A-Z0-9]\*?$`)

// ReadSealed reads the list: lines with `#` are comments, then the head, then one line for each series. `from`
// has to be a moment and changes nothing here: a market that this package reads can still trade, and keeping it
// shut too early gives nothing away. A wrong line is named by its number and never by its text, which may not
// stand in a log.
func ReadSealed(path string) (*SealedList, error) {
	if path == "" {
		return nil, fmt.Errorf("Name the list of the series that are kept shut: -sealed <file>, or MATCH_SEALED=<file>. Without it nothing runs (match/README.md)")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("the list of the series that are kept shut: %w", err)
	}
	list := &SealedList{series: map[string]bool{}}
	head := false
	for i, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSuffix(line, "\r")
		if strings.TrimSpace(line) == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if !head {
			if line != sealedHead {
				return nil, fmt.Errorf("line %d of the list of the series that are kept shut has to name the columns: series, from, opens_when, source, with tabs between", i+1)
			}
			head = true
			continue
		}
		columns := strings.Split(line, "\t")
		if len(columns) != 4 || !oneSeries.MatchString(columns[0]) {
			return nil, fmt.Errorf("line %d of the list of the series that are kept shut is not a series with its three columns", i+1)
		}
		if _, err := time.Parse(time.RFC3339, columns[1]); err != nil {
			return nil, fmt.Errorf("line %d of the list of the series that are kept shut has no moment in `from`", i+1)
		}
		if begin, every := strings.CutSuffix(columns[0], "*"); every {
			list.begins = append(list.begins, begin)
		} else {
			list.series[columns[0]] = true
		}
	}
	if list.empty() {
		return nil, fmt.Errorf("the list of the series that are kept shut names no series")
	}
	return list, nil
}

func (l *SealedList) empty() bool { return l == nil || len(l.series)+len(l.begins) == 0 }

// Has reports whether a Kalshi market belongs to a series that is kept shut.
func (l *SealedList) Has(ticker string) bool {
	if l.empty() {
		return true
	}
	series := SeriesOf(ticker)
	if l.series[series] {
		return true
	}
	for _, begin := range l.begins {
		if strings.HasPrefix(series, begin) {
			return true
		}
	}
	return false
}

// SeriesOf is the series of a Kalshi market: its ticker up to the first hyphen.
func SeriesOf(ticker string) string {
	series, _, _ := strings.Cut(ticker, "-")
	return series
}
