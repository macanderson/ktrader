// Scores and clocks: the live data of every milestone that is in play, asked again and again
// and written whenever it differs from what was written last.
//
// Kalshi documents that a milestone's own `details.status` lags, and that live data is the
// better source (docs.kalshi.com/api-reference/live-data/get-multiple-live-data).
package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"net/url"
	"slices"
	"sync"
	"time"
)

const (
	// A game is asked for from this long before its start.
	liveLead = 5 * time.Minute
	// It is asked for at the fast pace for this long after its start, and for as long as its
	// data still changed this recently. After that at the slow pace, until it is over.
	liveFastFor  = 6 * time.Hour
	liveRecently = 10 * time.Minute
	// It is over this long after its `end_date`, or this long after its start without one.
	liveAfterEnd   = 2 * time.Hour
	liveWithoutEnd = 48 * time.Hour
	// A milestone that Kalshi refuses alone is left for this long.
	liveLeaveAlone = time.Hour
	// At a start the memory is empty: milestones that began up to this long ago are listed anew.
	liveLookBack = 30 * 24 * time.Hour
)

var liveList = list{name: "live", kind: "live_data", path: "/live_data/batch", field: "live_datas", query: url.Values{}}

// nearMilestones fills the memory after a start.
var nearMilestones = list{name: "milestones-near", kind: "milestone", path: "/milestones", field: "milestones", query: milestoneQuery}

type game struct {
	start, end time.Time
	// When its data last differed, when it was last asked for, and until when it is left alone.
	changed, asked, leftUntil time.Time
	sum                       [sha256.Size]byte
	// The events that the milestone is about.
	events []string
}

// pace is how often this milestone is asked for now. 0: not at all. `over`: never again.
func (g *game) pace(now time.Time, fast, slow time.Duration) (every time.Duration, over bool) {
	if now.Before(g.start.Add(-liveLead)) {
		return 0, false
	}
	recently := !g.changed.IsZero() && now.Sub(g.changed) < liveRecently
	last := g.start.Add(liveWithoutEnd)
	if g.end.After(g.start) {
		last = g.end.Add(liveAfterEnd)
	}
	switch {
	case recently || now.Before(g.start.Add(liveFastFor)) && !now.After(last):
		return fast, false
	case now.After(last):
		return 0, true
	}
	return slow, false
}

type live struct {
	r          *recorder
	fast, slow time.Duration

	mu    sync.Mutex
	games map[string]*game
	// The hash of the last note that kept what an answer held beside its list.
	beside [sha256.Size]byte
	// How the filling of the memory goes (`fillRound`). Not in the state file: each start has
	// an empty memory and fills it at once.
	filled progress
}

// see takes in a milestone that was written. One without a start cannot be in play.
func (v *live) see(kind string, object json.RawMessage) {
	if kind != "milestone" {
		return
	}
	var m struct {
		ID    string     `json:"id"`
		Start *time.Time `json:"start_date"`
		End   *time.Time `json:"end_date"`
		// Each event once, in the order in which Kalshi names them.
		Related []string `json:"related_event_tickers"`
		Primary []string `json:"primary_event_tickers"`
	}
	if json.Unmarshal(object, &m) != nil || m.ID == "" || m.Start == nil {
		return
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	g := v.games[m.ID]
	if g == nil {
		g = &game{}
		v.games[m.ID] = g
	}
	g.start, g.end, g.events = *m.Start, time.Time{}, nil
	for _, event := range slices.Concat(m.Related, m.Primary) {
		if event != "" && !slices.Contains(g.events, event) {
			g.events = append(g.events, event)
		}
	}
	if m.End != nil {
		g.end = *m.End
	}
}

// due gives the milestones to ask for now, and forgets those that are over.
func (v *live) due(now time.Time) []string {
	v.mu.Lock()
	defer v.mu.Unlock()
	var ids []string
	for id, g := range v.games {
		every, over := g.pace(now, v.fast, v.slow)
		if over {
			delete(v.games, id)
		} else if every > 0 && now.Sub(g.asked) >= every && !now.Before(g.leftUntil) {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids
}

// round asks once for every milestone that is due.
func (v *live) round(ctx context.Context) error {
	r := v.r
	ask := func(batch []string) error {
		got, err := r.kalshi.get(ctx, liveList.path, url.Values{"milestone_ids": batch})
		if err != nil {
			return err
		}
		p, err := readPage(got.body, liveList.field)
		if err != nil {
			return err
		}
		now := r.now()
		type version struct {
			id  string
			sum [sha256.Size]byte
		}
		var lines [][]byte
		var fresh []version
		v.mu.Lock()
		for _, id := range batch {
			if g := v.games[id]; g != nil {
				g.asked = now
			}
		}
		for _, object := range p.objects {
			var data struct {
				ID string `json:"milestone_id"`
			}
			_ = json.Unmarshal(object, &data)
			sum := sha256.Sum256(object)
			g := v.games[data.ID]
			if g != nil && g.sum == sum {
				continue
			}
			fresh = append(fresh, version{data.ID, sum})
			// A milestone that the memory does not have any more: no event is named, and the lake keeps the row shut.
			var events []string
			if g != nil {
				events = g.events
			}
			lines = append(lines, liveLine(liveList.path, got.sent, events, object))
		}
		// Fields beside the list are written when they differ from the last time, as the
		// data is. The names of the batch are left out, or each batch would differ.
		beside := besideLine(liveList, "", p.beside)
		besideSum := sha256.Sum256(beside)
		if beside == nil {
			v.beside = [sha256.Size]byte{}
		} else if besideSum == v.beside {
			beside = nil
		}
		v.mu.Unlock()
		rows := len(lines)
		if beside != nil {
			lines = append(lines, beside)
		}
		if len(lines) == 0 {
			return nil
		}
		lines = append(lines, note("page", map[string]any{"list": liveList.name, "path": liveList.path, "asked": len(batch), "rows": rows}))
		if err := r.out.write(streamOf[liveList.kind], got.at, lines); err != nil {
			return err
		}
		// Only now is a version remembered as written. Remembered before, a write that failed
		// would lose it for good: a final score never differs again.
		v.mu.Lock()
		for _, f := range fresh {
			if g := v.games[f.id]; g != nil {
				g.sum, g.changed = f.sum, now
			}
		}
		if beside != nil {
			v.beside = besideSum
		}
		v.mu.Unlock()
		if beside != nil {
			r.kept(liveList, p.beside)
		}
		r.pages.Add(1)
		r.lines.Add(int64(rows))
		return nil
	}
	alone := func(id string, refused *refusal) {
		v.mu.Lock()
		if g := v.games[id]; g != nil {
			g.leftUntil = r.now().Add(liveLeaveAlone)
		}
		v.mu.Unlock()
		_ = r.note(liveList.kind, "refused", map[string]any{"list": liveList.name, "path": liveList.path, "name": id, "status": refused.status})
	}
	if err := halving(v.due(r.now()), ask, alone); err != nil {
		return r.failed(ctx, liveList, err)
	}
	return nil
}

// fillRound fills the memory once after a start. A try that failed is made again after
// `wholeWait`, as with a whole list: a page that Kalshi refuses every time would bring the
// pages before it again every minute, for ever. `/health` reads `filling`. Meanwhile `round`
// asks for the games that the other lists of milestones and the pages before it gave.
func (v *live) fillRound(ctx context.Context) error {
	if p := v.filling(); p.Whole != 0 || v.r.now().Unix() < p.Retry {
		return nil
	}
	began := v.r.now().Unix()
	err := v.fill(ctx)
	v.mu.Lock()
	defer v.mu.Unlock()
	if err == nil {
		v.filled = progress{Whole: began}
	} else if ctx.Err() == nil {
		v.filled.fail(v.r.now().Unix())
	}
	return err
}

func (v *live) filling() progress {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.filled
}

// fill lists the milestones that may be in play. The lists of changes keep it up to date.
func (v *live) fill(ctx context.Context) error {
	from := v.r.now().Add(-liveLookBack).UTC().Format(time.RFC3339)
	if _, err := v.r.every(ctx, nearMilestones, url.Values{"minimum_start_date": {from}}, "", nil); err != nil {
		return v.r.failed(ctx, nearMilestones, err)
	}
	return nil
}
