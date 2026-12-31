// Which markets of Polymarket are recorded: those of the match list, and no other. poly.go has the map.
//
// The list is a file of JSON lines, one row of the table `match` each, written by the matcher
// (`apps/tape/match`). The recorder reads `condition_id`, `asset_id`, `kind` and `to_ts` and
// skips every other field. Write it whole under another name and rename it: a list that is
// cut, empty or gone takes no market out, and shows on the health page.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"slices"
	"sync"
	"time"
)

const (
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
	// `same` and `near` are followed, `no` is not.
	Kind string `json:"kind"`
	// When the match ended, in ms since 1970. 0 or absent: it holds.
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

// polyHub gives each followed market a connection, and opens one more when all are full.
type polyHub struct {
	// Assets on one connection. Polymarket names no limit: TAPE_POLY_ASSETS.
	perLine int
	// Starts a new connection and whatever writes its frames.
	open func(*polyLine)

	mu    sync.Mutex
	lines []*polyLine
	// By condition. Both assets of a market are on one connection: one frame can name both.
	home   map[string]*polyLine
	assets map[string][]string
	// When Polymarket said that a market is resolved.
	over map[string]time.Time
	said matchState
}

func newPolyHub(perLine int, open func(*polyLine)) *polyHub {
	return &polyHub{perLine: perLine, open: open, home: map[string]*polyLine{}, assets: map[string][]string{}, over: map[string]time.Time{}}
}

// apply makes the connections follow `rows`. whole: what the rows do not name is given up.
func (h *polyHub) apply(rows []matchRow, whole bool, now time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	wanted := map[string][]string{}
	listed := map[string]bool{}
	for _, r := range rows {
		listed[r.Condition] = true
		if at, over := h.over[r.Condition]; !r.live(now) || over && now.Sub(at) > polyLinger {
			continue
		}
		if !slices.Contains(wanted[r.Condition], r.Asset) {
			wanted[r.Condition] = append(wanted[r.Condition], r.Asset)
		}
	}
	for _, condition := range slices.Sorted(maps.Keys(wanted)) {
		assets := wanted[condition]
		l := h.home[condition]
		if l == nil {
			l = h.withRoom(len(assets))
			h.home[condition] = l
		}
		l.follow(condition, assets)
		if !whole {
			assets = slices.Compact(slices.Sorted(slices.Values(append(assets, h.assets[condition]...))))
		} else if left := slices.DeleteFunc(slices.Clone(h.assets[condition]), func(asset string) bool { return slices.Contains(assets, asset) }); len(left) > 0 {
			l.forget(condition, left...)
		}
		h.assets[condition] = assets
	}
	for condition, l := range h.home {
		at, over := h.over[condition]
		if _, still := wanted[condition]; !still && (whole || over && now.Sub(at) > polyLinger) {
			l.forget(condition)
			delete(h.home, condition)
			delete(h.assets, condition)
		}
	}
	if whole {
		// A resolved market is remembered while the list names it, so that it is not asked for again.
		maps.DeleteFunc(h.over, func(condition string, _ time.Time) bool { return !listed[condition] })
	}
}

func (h *polyHub) withRoom(assets int) *polyLine {
	for _, l := range h.lines {
		if l.size()+assets <= h.perLine {
			return l
		}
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
	set := make(map[string]bool, len(h.home))
	for condition := range h.home {
		set[condition] = true
	}
	return set
}

func (h *polyHub) state() matchState {
	h.mu.Lock()
	defer h.mu.Unlock()
	s := h.said
	s.markets = len(h.home)
	for _, assets := range h.assets {
		s.assets += len(assets)
	}
	return s
}

// keep reads the list again and again until ctx ends. It reads the whole file each time: a
// change of it must not be missed, and the file is small.
func (h *polyHub) keep(ctx context.Context, path string, every time.Duration) {
	var rows []matchRow
	for {
		whole, problem := false, ""
		if text, err := os.ReadFile(path); err != nil {
			problem = "the match list cannot be read: " + err.Error()
		} else {
			rows, whole, problem = parseMatch(text)
		}
		now := time.Now()
		h.apply(rows, whole, now)
		h.mu.Lock()
		h.said.rows, h.said.problem = len(rows), problem
		if problem == "" {
			h.said.read = now
		}
		h.mu.Unlock()
		if !sleep(ctx, every) {
			return
		}
	}
}
