// Which markets of Polymarket are recorded: those of the match list, and no other. poly.go has the map.
//
// The list is a file of JSON lines, one row of the table `match` each, written by the matcher
// (`apps/tape/match`). The recorder reads `condition_id`, `asset_id`, `kind` and `to_ts` and
// skips every other field. Write it whole under another name and rename it: a list that is
// cut, empty or gone takes no market out, and shows on the health page.
//
// A row that leaves the list ends nothing either: see heldAsset. So a pair that was wrong has to
// come with the kind `no`, or its market is recorded until its result.
//
// What the list says goes on the tape too, as the stream `poly-match`: the lake needs to know which
// market of Kalshi each market here is a twin of, above all to keep shut what has to stay shut
// (apps/lake/twins.go). Each line is a row of the list byte for byte: every row when the recorder
// starts and with the first read of each UTC day, and in between the rows of a pair whenever they are
// new or others. They are written before the market is asked for.
package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"maps"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/macanderson/ktrader/apps/tape/match"
)

const (
	polyMatch = "poly-match"
	// How often the list is read. A market that the matcher adds is asked for this soon.
	matchEvery = 5 * time.Second
	// How long a market is still followed after Polymarket said that it is resolved.
	polyLinger = 5 * time.Minute
	// How long a market is still followed after `to_ts` while Polymarket has not said that it is
	// resolved: the result comes minutes after the end, and for some markets hours.
	polyAfterEnd = 24 * time.Hour
)

type matchRow struct {
	Condition string `json:"condition_id"`
	Asset     string `json:"asset_id"`
	// `same` and `near` are followed. `no` is not, and ends what an earlier row began.
	Kind string `json:"kind"`
	// When the match ends, in ms since 1970. 0 or absent: it holds while the list names it.
	To int64 `json:"to_ts"`
}

// live is true while the row asks for a recording. A market is followed before it opens, whatever
// `from_ts` says, so that its first book is there, and for polyAfterEnd after `to_ts`, so that
// its result is there.
func (r matchRow) live(now time.Time) bool {
	return (r.Kind == "same" || r.Kind == "near") && (r.To == 0 || now.Before(time.UnixMilli(r.To).Add(polyAfterEnd)))
}

// parseMatch gives the rows that can be read. whole is false when a line cannot be read or no
// row is there: then nothing may be taken out by this list.
func parseMatch(text []byte) (rows []matchRow, whole bool, problem string) {
	for i, line := range bytes.Split(text, []byte{'\n'}) {
		if line = bytes.TrimSpace(line); len(line) == 0 {
			continue
		}
		var r matchRow
		wrong := ""
		switch err := json.Unmarshal(line, &r); {
		case err != nil:
			wrong = err.Error()
		case r.Condition == "" || r.Asset == "":
			wrong = "condition_id or asset_id is missing"
		case r.Kind != "same" && r.Kind != "near" && r.Kind != "no":
			wrong = fmt.Sprintf("kind is %q, not same, near or no", r.Kind)
		// A time in seconds would end every match in 1970, and nothing would be recorded.
		case r.To != 0 && (r.To < 1e12 || r.To >= 1e14):
			wrong = "to_ts is not in milliseconds since 1970"
		}
		if wrong == "" {
			rows = append(rows, r)
		} else if problem == "" {
			problem = fmt.Sprintf("line %d of the match list cannot be read: %s", i+1, wrong)
		}
	}
	if problem == "" && len(rows) == 0 {
		problem = "the match list names no market"
	}
	return rows, problem == "", problem
}

// matchState is what the health page says about the list and what is followed.
type matchState struct {
	// When the list was last read without a problem.
	read                  time.Time
	rows, markets, assets int
	problem               string
}

// polyHub gives each followed asset a connection, and opens one more when all are full.
type polyHub struct {
	// Assets on one connection. Polymarket names no limit: TAPE_POLY_ASSETS.
	perLine int
	// Starts a new connection and whatever writes its frames.
	open func(*polyLine)
	// The file that holds what is followed over a restart (save). Empty: none.
	memory string
	// Where the rows of the list go (tell). nil: nowhere. `keep` closes it.
	rows chan frame
	// What was last told of each pair, and on which UTC day all were told.
	told    map[matchPair]string
	toldDay string

	mu    sync.Mutex
	lines []*polyLine
	// By condition, then by asset.
	held map[string]map[string]*heldAsset
	// When Polymarket said that a market is resolved.
	over map[string]time.Time
	said matchState
	// What stands in `memory`.
	saved []matchRow
}

// heldAsset is one followed asset. The match list does not decide when it ends: the matcher lists
// only markets that can still trade, so a row leaves the list when Kalshi closes, and Polymarket's
// result comes after that.
type heldAsset struct {
	line *polyLine
	// The last row that named it, and when that was.
	row  matchRow
	seen time.Time
}

// ends is when it is given up if Polymarket never says that it is resolved.
func (a *heldAsset) ends() time.Time {
	if a.row.To == 0 {
		return a.seen.Add(polyAfterEnd)
	}
	return time.UnixMilli(a.row.To).Add(polyAfterEnd)
}

func newPolyHub(perLine int, open func(*polyLine)) *polyHub {
	return &polyHub{perLine: perLine, open: open, held: map[string]map[string]*heldAsset{}, over: map[string]time.Time{}}
}

// apply makes the connections follow `rows`. An asset that a row named once is followed until
// polyLinger after its market's result or polyAfterEnd after its last `to_ts`, also when no row
// names it any more. A row of kind `no` ends it at once: then it never was a twin.
// whole: false for a list that is cut, by which only a result ends anything.
func (h *polyHub) apply(rows []matchRow, whole bool, now time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	listed := map[string]bool{}
	twins, refuted := map[string]map[string]matchRow{}, map[string]bool{}
	for _, r := range rows {
		listed[r.Condition] = true
		if r.Kind == "no" {
			refuted[r.Asset] = true
			continue
		}
		if twins[r.Condition] == nil {
			twins[r.Condition] = map[string]matchRow{}
		}
		// An asset can have more than one twin. The one that ends last counts.
		if other, twice := twins[r.Condition][r.Asset]; !twice || other.To != 0 && (r.To == 0 || r.To > other.To) {
			twins[r.Condition][r.Asset] = r
		}
	}
	done := func(condition string) bool {
		at, over := h.over[condition]
		return over && now.Sub(at) > polyLinger
	}

	// What ends goes first, so that its room is free.
	for condition, assets := range h.held {
		ended := map[*polyLine][]string{}
		for asset, a := range assets {
			row, named := twins[condition][asset]
			if named {
				a.row, a.seen = row, now
			}
			if done(condition) || whole && (refuted[asset] && !named || !now.Before(a.ends())) {
				ended[a.line] = append(ended[a.line], asset)
				delete(assets, asset)
			}
		}
		for l, gone := range ended {
			l.forget(condition, gone...)
		}
		if len(assets) == 0 {
			delete(h.held, condition)
		}
	}
	for _, condition := range slices.Sorted(maps.Keys(twins)) {
		if done(condition) {
			continue
		}
		var fresh []string
		for asset, row := range twins[condition] {
			if h.held[condition][asset] == nil && row.live(now) {
				fresh = append(fresh, asset)
			}
		}
		slices.Sort(fresh)
		for batch := range slices.Chunk(fresh, h.perLine) {
			l := h.withRoom(condition, len(batch))
			l.follow(condition, batch)
			if h.held[condition] == nil {
				h.held[condition] = map[string]*heldAsset{}
			}
			for _, asset := range batch {
				h.held[condition][asset] = &heldAsset{line: l, row: twins[condition][asset], seen: now}
			}
		}
	}
	if whole {
		// A resolved market is remembered while the list names it, so that it is not asked for again.
		maps.DeleteFunc(h.over, func(condition string, _ time.Time) bool { return !listed[condition] && h.held[condition] == nil })
	}
}

// withRoom gives a connection with room for so many more assets. The one that has the market already
// comes first: one frame can name both assets. When that one is full the market stands on two, because
// an asset that moved would have a gap.
func (h *polyHub) withRoom(condition string, assets int) *polyLine {
	var free *polyLine
	for _, l := range h.lines {
		if l.size()+assets > h.perLine {
			continue
		}
		if l.owns(condition) {
			return l
		}
		if free == nil {
			free = l
		}
	}
	if free != nil {
		return free
	}
	l := newPolyLine(fmt.Sprintf("poly-%02d", len(h.lines)), polyURL)
	l.over = func(condition string) { h.resolved(condition, time.Now()) }
	h.lines = append(h.lines, l)
	h.open(l)
	return l
}

func (h *polyHub) resolved(condition string, at time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, known := h.over[condition]; !known {
		h.over[condition] = at
	}
}

func (h *polyHub) all() []*polyLine {
	h.mu.Lock()
	defer h.mu.Unlock()
	return slices.Clone(h.lines)
}

// followed is every condition that has a connection.
func (h *polyHub) followed() map[string]bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	set := make(map[string]bool, len(h.held))
	for condition := range h.held {
		set[condition] = true
	}
	return set
}

func (h *polyHub) state() matchState {
	h.mu.Lock()
	defer h.mu.Unlock()
	s := h.said
	s.markets = len(h.held)
	for _, assets := range h.held {
		s.assets += len(assets)
	}
	return s
}

// save writes what is followed and not resolved into `memory` when it changed, in the form of the
// match list. Without it a restart between Kalshi's close and Polymarket's result would lose the result.
func (h *polyHub) save() error {
	if h.memory == "" {
		return nil
	}
	rows := []matchRow{}
	h.mu.Lock()
	for condition, assets := range h.held {
		if _, over := h.over[condition]; over {
			continue
		}
		for _, a := range assets {
			rows = append(rows, a.row)
		}
	}
	h.mu.Unlock()
	slices.SortFunc(rows, func(a, b matchRow) int {
		return cmp.Or(cmp.Compare(a.Condition, b.Condition), cmp.Compare(a.Asset, b.Asset))
	})
	if h.saved != nil && slices.Equal(rows, h.saved) {
		return nil
	}
	if err := match.WriteJSONL(h.memory, rows); err != nil {
		return err
	}
	h.saved = rows
	return nil
}

// remember follows again what save wrote before a restart.
func (h *polyHub) remember(now time.Time) {
	if h.memory == "" {
		return
	}
	text, err := os.ReadFile(h.memory)
	if err != nil {
		if !os.IsNotExist(err) {
			log.Printf("what was followed before the start cannot be read: %v", err)
		}
		return
	}
	rows, _, problem := parseMatch(text)
	if len(bytes.TrimSpace(text)) > 0 && problem != "" {
		log.Printf("%s: %s", h.memory, problem)
	}
	h.apply(rows, false, now)
}

// matchPair is what a row of the list is about. Two rows can name one pair, with other times.
type matchPair struct {
	Condition string `json:"condition_id"`
	Asset     string `json:"asset_id"`
	Ticker    string `json:"kalshi_ticker"`
}

// tell writes the rows of the list on the tape that were not told today or that say something else now.
func (h *polyHub) tell(text []byte, now time.Time) {
	if h.rows == nil {
		return
	}
	if day := now.UTC().Format(time.DateOnly); day != h.toldDay {
		h.told, h.toldDay = map[matchPair]string{}, day
	}
	said := map[matchPair][]string{}
	var order []matchPair
	for _, line := range bytes.Split(text, []byte{'\n'}) {
		line = bytes.TrimSpace(line)
		var pair matchPair
		// A line that cannot be read is a problem on the health page (parseMatch), and no row.
		if len(line) == 0 || json.Unmarshal(line, &pair) != nil {
			continue
		}
		if said[pair] == nil {
			order = append(order, pair)
		}
		said[pair] = append(said[pair], string(line))
	}
	for _, pair := range order {
		all := strings.Join(said[pair], "\n")
		if h.told[pair] == all {
			continue
		}
		h.told[pair] = all
		for _, line := range said[pair] {
			h.rows <- frame{now.UnixNano(), []byte(line)}
		}
	}
}

// keep reads the list again and again until ctx ends. It reads the whole file each time: a
// change of it must not be missed, and the file is small.
func (h *polyHub) keep(ctx context.Context, path string, every time.Duration) {
	h.remember(time.Now())
	if h.rows != nil {
		defer close(h.rows)
	}
	var rows []matchRow
	for {
		whole, problem := false, ""
		if text, err := os.ReadFile(path); err != nil {
			problem = "the match list cannot be read: " + err.Error()
		} else {
			rows, whole, problem = parseMatch(text)
			h.tell(text, time.Now())
		}
		now := time.Now()
		h.apply(rows, whole, now)
		unsaved := h.save()
		h.mu.Lock()
		h.said.rows, h.said.problem = len(rows), problem
		if problem == "" {
			h.said.read = now
			if unsaved != nil {
				h.said.problem = "what is followed cannot be saved for a restart: " + unsaved.Error()
			}
		}
		h.mu.Unlock()
		if !sleep(ctx, every) {
			return
		}
	}
}
