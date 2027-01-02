// dialGate is the limit of new connections to one exchange, shared by all of its sources. Kraken refuses an
// address that opens "approximately 150" in "rolling 10 minutes", and bans it for ten more
// (docs.kraken.com/exchange/guides/websockets/introduction, "General Considerations").
//
// Turns are saved up, and a source takes one before each try. Sources that wait go in the order of their ranks, so the
// named pairs (kraken-BTC first) go ahead of the tokens. While the exchange is down, so many turns are kept
// that every source can come back at once: until one of them hears it again, only what is saved beyond that is
// tried, or one try every dialEvery. The first frame that anybody hears lets all of them go.
package main

import (
	"context"
	"sync"
	"time"
)

const (
	// Two turns for each of Kraken's 32 connections in coins.tf: one try of each when all drop, and one when the exchange is back.
	dialsAtOnce = 64
	// The rest of the limit, spread over its ten minutes: 64 + 75 are 139.
	dialEvery = 8 * time.Second
)

type dialGate struct {
	// How many sources share the gate.
	sources int

	mu sync.Mutex
	// A turn is saved for every dialEvery from here to now.
	next time.Time
	// The ranks that wait for a turn.
	waiting map[int]bool
	// The last turn that was taken, and the last connection that was heard.
	took, heardAt time.Time
	// The newest try ended without a word of the exchange.
	down bool
	// Closed when somebody who waits has to look again, and made anew.
	news chan struct{}
	// Closed when the exchange is heard after it was down, and made anew.
	back chan struct{}
}

func newDialGate(sources int) *dialGate {
	return &dialGate{sources: sources, waiting: map[int]bool{}, news: make(chan struct{}), back: make(chan struct{})}
}

// turn waits until the source of this rank may connect. 0 goes first. false: ctx has ended.
func (g *dialGate) turn(ctx context.Context, rank int) bool {
	g.mu.Lock()
	g.waiting[rank] = true
	g.mu.Unlock()
	defer func() {
		g.mu.Lock()
		delete(g.waiting, rank)
		g.tell()
		g.mu.Unlock()
	}()
	for ctx.Err() == nil {
		g.mu.Lock()
		wait, news := g.take(time.Now(), rank), g.news
		g.mu.Unlock()
		if wait == 0 {
			return true
		}
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
		case <-news:
		case <-timer.C:
		}
		timer.Stop()
	}
	return false
}

// take takes a turn and gives 0, or says when to look again at the latest. Under the lock.
func (g *dialGate) take(now time.Time, rank int) time.Duration {
	for other := range g.waiting {
		if other < rank {
			// Told by `news` when that one has gone.
			return dialEvery
		}
	}
	if full := now.Add(-dialsAtOnce * dialEvery); g.next.Before(full) {
		g.next = full
	}
	saved := now.Sub(g.next)
	if saved < dialEvery {
		return dialEvery - saved
	}
	if kept := time.Duration(g.sources) * dialEvery; g.down && saved < kept+dialEvery {
		if since := now.Sub(g.took); since < dialEvery {
			return dialEvery - since
		}
	}
	g.next, g.took = g.next.Add(dialEvery), now
	return 0
}

// heard: a new connection has had its first frame.
func (g *dialGate) heard(now time.Time) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.heardAt = now
	if g.down {
		g.down = false
		close(g.back)
		g.back = make(chan struct{})
		g.tell()
	}
}

// failed: the try that began then ended without a frame. outrun: another source has been heard since, so the
// exchange is not down, and this try says nothing of now.
func (g *dialGate) failed(began time.Time) (outrun bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if outrun = !began.After(g.heardAt); !outrun {
		g.down = true
	}
	return outrun
}

// rest waits before a source tries again, and ends at once when the exchange is back: the one that tried
// most while it was down has the longest wait, and that is the first in rank.
func (g *dialGate) rest(ctx context.Context, wait time.Duration) {
	g.mu.Lock()
	back := g.back
	g.mu.Unlock()
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
	case <-back:
	case <-timer.C:
	}
}

func (g *dialGate) tell() {
	close(g.news)
	g.news = make(chan struct{})
}
