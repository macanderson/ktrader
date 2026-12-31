// Polymarket's own description of each followed market: the stream `poly-events`. poly.go has the map.
//
// One line is an event of `GET gamma-api.polymarket.com/events/keyset`, as it came, with every
// market of it. Only events with a followed market are kept (the owner's decision 3 of
// 31 December 2026: nothing without a twin on Kalshi). An event is written when its text
// changed, and once in every hour, so that an hour can be read alone. The list is read every
// ten minutes while a market is followed, so a new twin's event is there that long after its book.
// After each whole list stands `{"type":"tape","event":"listed",…}` with what it counted, and
// after one that failed `"event":"no list"` with `why`. The list holds open events only, so the
// last state of one that closed is not here: its result is `market_resolved` in the streams of
// the connections.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"io"
	"math/rand/v2"
	"net/http"
	"net/url"
	"slices"
	"sync/atomic"
	"time"
)

const (
	polyEventsURL = "https://gamma-api.polymarket.com/events/keyset"
	polyEvents    = "poly-events"
	// One list was 137 requests and 66 seconds on 31 December 2026.
	polyListEvery = 10 * time.Minute
	// Polymarket allows 500 list requests in 10 seconds for one address. This is a fifth of that at most.
	polyListSpacing = 100 * time.Millisecond
)

// polyEventHead is what the recorder reads of an event. Everything else passes through unread.
type polyEventHead struct {
	// A string today. Kept as it stands, so that a number would do too.
	ID      json.RawMessage  `json:"id"`
	Markets []polyMarketHead `json:"markets"`
}

type polyMarketHead struct {
	Condition string `json:"conditionId"`
}

// eventMark is what was last written of an event.
type eventMark struct {
	sum  uint64
	hour int64
}

type polyLister struct {
	client *http.Client
	url    string
	pace   *pacer
	pause  time.Duration
	// The conditions that have a connection now.
	followed func() map[string]bool
	frames   chan frame
	// By the event's id.
	written map[string]eventMark
	// When the last whole list ended, in ns since 1970. 0: none yet.
	listed atomic.Int64
}

func newPolyLister(address string, followed func() map[string]bool) *polyLister {
	return &polyLister{client: &http.Client{Timeout: time.Minute}, url: address, pace: &pacer{every: polyListSpacing}, pause: time.Second,
		followed: followed, frames: make(chan frame, queueLength), written: map[string]eventMark{}}
}

func (p *polyLister) run(ctx context.Context, every time.Duration) {
	for failures := 0; ctx.Err() == nil; {
		// Nothing followed, nothing to keep: Polymarket is not asked.
		if len(p.followed()) == 0 {
			sleep(ctx, p.pause)
			continue
		}
		wait := every
		if err := p.pass(ctx, time.Now()); err == nil {
			failures = 0
		} else if ctx.Err() == nil {
			failures++
			wait = waitAfter(failures, p.pause, rand.Float64())
			p.frames <- note(time.Now(), "no list", map[string]any{"why": err.Error(), "again_after_ms": wait.Milliseconds()})
		}
		sleep(ctx, wait)
	}
	p.frames <- note(time.Now(), "stopped", nil)
	close(p.frames)
}

// pass reads the whole list once. `now` decides which hour it counts for. A list that fails
// midway has written what it had, and counts as not come.
func (p *polyLister) pass(ctx context.Context, now time.Time) error {
	began := time.Now()
	followed := p.followed()
	hour := now.Unix() / 3600
	seen := map[string]bool{}
	var events, markets, written, unreadable, pages int
	for cursor := ""; ; {
		if !p.pace.wait(ctx) {
			return ctx.Err()
		}
		page, next, err := p.page(ctx, cursor)
		if err != nil {
			return err
		}
		pages++
		at := time.Now().UnixNano()
		for _, raw := range page {
			var head polyEventHead
			if err := json.Unmarshal(raw, &head); err != nil || len(head.ID) == 0 {
				// Whether it has a followed market cannot be said, so it is counted and not kept.
				unreadable++
				continue
			}
			events++
			markets += len(head.Markets)
			if !slices.ContainsFunc(head.Markets, func(m polyMarketHead) bool { return followed[m.Condition] }) {
				continue
			}
			id := string(head.ID)
			seen[id] = true
			sum := fnv.New64a()
			sum.Write(raw)
			mark := eventMark{sum.Sum64(), hour}
			if p.written[id] == mark {
				continue
			}
			p.written[id] = mark
			written++
			// A line of the tape has no line break. One between two fields changes no value.
			if bytes.ContainsAny(raw, "\n\r") {
				var tight bytes.Buffer
				if json.Compact(&tight, raw) == nil {
					raw = tight.Bytes()
				}
			}
			p.frames <- frame{at, raw}
		}
		if next == "" {
			break
		}
		cursor = next
	}
	for id := range p.written {
		if !seen[id] {
			delete(p.written, id)
		}
	}
	p.frames <- note(time.Now(), "listed", map[string]any{"events": events, "markets": markets, "kept": len(seen), "written": written,
		"unreadable": unreadable, "pages": pages, "ms": time.Since(began).Milliseconds()})
	p.listed.Store(time.Now().UnixNano())
	return nil
}

func (p *polyLister) page(ctx context.Context, cursor string) (events []json.RawMessage, next string, err error) {
	query := url.Values{"closed": {"false"}, "limit": {"100"}}
	if cursor != "" {
		query.Set("after_cursor", cursor)
	}
	// The list answers 406 to a request without `Accept-Encoding: gzip`. Go's transport sends it
	// and unzips the answer, as long as this request names no encoding of its own.
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, p.url+"?"+query.Encode(), nil)
	if err != nil {
		return nil, "", err
	}
	answer, err := p.client.Do(request)
	if err != nil {
		return nil, "", err
	}
	defer answer.Body.Close()
	body, err := io.ReadAll(io.LimitReader(answer.Body, 256<<20))
	if err != nil {
		return nil, "", err
	}
	if answer.StatusCode != http.StatusOK {
		return nil, "", fmt.Errorf("the list of events did not come: %s", answer.Status)
	}
	var said struct {
		Events []json.RawMessage `json:"events"`
		Next   string            `json:"next_cursor"`
	}
	if err := json.Unmarshal(body, &said); err != nil {
		return nil, "", fmt.Errorf("the list of events cannot be read: %w", err)
	}
	return said.Events, said.Next, nil
}
