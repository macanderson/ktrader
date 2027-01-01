package main

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"slices"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/coder/websocket"
)

// Kraken bans an address for ten minutes after about 150 new connections in ten minutes.
func TestAnExchangeNeverSeesMoreNewConnectionsThanItAllows(t *testing.T) {
	gate := newDialGate(32)
	start := time.Unix(1_800_000_000, 0)
	// At every moment somebody wants to connect, for an hour.
	var at []time.Time
	for now := start; now.Before(start.Add(time.Hour)); {
		if wait := gate.take(now, 0); wait > 0 {
			now = now.Add(wait)
		} else {
			at = append(at, now)
		}
	}
	if !at[dialsAtOnce-1].Equal(start) {
		t.Fatalf("a start of %d connections has to wait %s", dialsAtOnce, at[dialsAtOnce-1].Sub(start))
	}
	for i := range at {
		within := 0
		for _, other := range at[i:] {
			if other.Sub(at[i]) < 10*time.Minute {
				within++
			}
		}
		if within >= 150 {
			t.Fatalf("%d new connections within ten minutes from %s", within, at[i].Sub(start))
		}
	}
	// Time that passed gives the turns back, and never more than at the start.
	later := at[len(at)-1].Add(24 * time.Hour)
	for i := range dialsAtOnce + 1 {
		if wait := gate.take(later, 0); (wait > 0) != (i == dialsAtOnce) {
			t.Fatalf("a day later, connection %d waits %s", i+1, wait)
		}
	}
}

// outage is what came of 32 connections that all dropped at once.
type outage struct {
	// How long after Kraken came back each source had its first frame, in the order of their ranks.
	back []time.Duration
	// When Kraken was asked for a connection, since the start.
	asked []time.Duration
}

// kraken32 runs the connections of coins.tf against a stand-in for Kraken on a made-up clock (testing/synctest),
// with the real `run` and `connect`. All drop `after` the start, and Kraken refuses every try for `down`, or
// lets it hang.
func kraken32(t *testing.T, after, down time.Duration, hangs bool) (o outage) {
	t.Helper()
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		drop, up := start.Add(after), start.Add(after+down)
		ctx, stop := context.WithCancel(context.Background())
		lines := make(chan net.Conn)
		var mu sync.Mutex
		server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			mu.Lock()
			o.asked = append(o.asked, time.Since(start))
			mu.Unlock()
			if now := time.Now(); !now.Before(drop) && now.Before(up) {
				if hangs {
					sleep(ctx, time.Minute)
				}
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			conn, err := websocket.Accept(w, r, nil)
			if err != nil {
				return
			}
			defer conn.CloseNow()
			// A pipe holds nothing: what nobody reads blocks the one that writes.
			go func() {
				for {
					if _, _, err := conn.Read(ctx); err != nil {
						return
					}
				}
			}()
			for now := time.Now(); now.Before(drop) || !now.Before(up); now = time.Now() {
				// Within `silence`, and rarer than Kraken's every second: an hour of 32 connections is a lot of frames.
				wait := 20 * time.Second
				if now.Before(drop) {
					wait = min(wait, drop.Sub(now))
				}
				if conn.Write(ctx, websocket.MessageText, []byte(`{"channel":"heartbeat"}`)) != nil || !sleep(ctx, wait) {
					return
				}
			}
		})}
		go func() { _ = server.Serve(pipes{ctx, lines}) }()
		client := &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			here, there := net.Pipe()
			select {
			case lines <- there:
				return here, nil
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}}}
		// 23 pairs, `kraken-instrument` and 8 connections for tokens, as in coins.tf.
		set := coinSettings{tokenConnections: 8}
		for i := range 23 {
			set.kraken = append(set.kraken, fmt.Sprintf("P%02d/USD", i))
		}
		all := coinSources(set, &tokenList{pairs: madeUpTokens(100)})
		o.back = make([]time.Duration, len(all))
		var running sync.WaitGroup
		for i, s := range all {
			s.url, s.client = "http://kraken.test", client
			running.Go(func() { s.run(ctx) })
			running.Go(func() {
				for f := range s.frames {
					if at := time.Unix(0, f.at); o.back[i] == 0 && !at.Before(up) && string(f.data) == `{"channel":"heartbeat"}` {
						o.back[i] = at.Sub(up) + 1
					}
				}
			})
		}
		time.Sleep(after + down + 20*time.Minute)
		stop()
		running.Wait()
		server.Close()
		client.CloseIdleConnections()
	})
	return o
}

func madeUpTokens(count int) (pairs []string) {
	for i := range count {
		pairs = append(pairs, fmt.Sprintf("T%03dx/USD", i))
	}
	return pairs
}

// pipes is a net.Listener of connections that exist in memory only, so that synctest's clock can run.
type pipes struct {
	ctx   context.Context
	lines chan net.Conn
}

func (p pipes) Accept() (net.Conn, error) {
	select {
	case conn := <-p.lines:
		return conn, nil
	case <-p.ctx.Done():
		return nil, net.ErrClosed
	}
}
func (p pipes) Close() error   { return nil }
func (p pipes) Addr() net.Addr { return &net.TCPAddr{} }

func TestAfterAnOutageAllConnectionsComeBackAtOnce(t *testing.T) {
	for _, c := range []struct {
		after, down time.Duration
		hangs       bool
	}{
		{10 * time.Minute, 3 * time.Second, false},
		// The turns of the start are not saved up again yet.
		{time.Minute, 3 * time.Second, false},
		{10 * time.Minute, time.Minute, false},
		{10 * time.Minute, 20 * time.Minute, false},
		{10 * time.Minute, 20 * time.Minute, true},
	} {
		o := kraken32(t, c.after, c.down, c.hangs)
		// One try every dialEvery finds out that Kraken is back, and its first frame lets the others go.
		most := dialEvery + 2*time.Second
		if c.hangs {
			// A try that began just before hangs for the 15 seconds that `connect` gives it.
			most = 15*time.Second + 2*time.Second
		}
		if last := slices.Max(o.back); slices.Min(o.back) == 0 || last > most {
			t.Errorf("down for %s, %s after the start, hangs %t: back after %v", c.down, c.after, c.hangs, o.back)
		}
		for i, from := range o.asked {
			within := 0
			for _, other := range o.asked[i:] {
				if other-from < 10*time.Minute {
					within++
				}
			}
			if within >= 150 {
				t.Fatalf("down for %s: %d new connections within ten minutes from %s", c.down, within, from)
			}
		}
	}
}

func TestTheLowestRankThatWaitsGoesFirst(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		gate := newDialGate(4)
		// No turn is saved.
		gate.next = time.Now()
		var order []int
		var mu sync.Mutex
		for _, rank := range []int{3, 1, 2, 0} {
			go func() {
				if gate.turn(t.Context(), rank) {
					mu.Lock()
					defer mu.Unlock()
					order = append(order, rank)
				}
			}()
			synctest.Wait()
		}
		time.Sleep(4 * dialEvery)
		synctest.Wait()
		if !slices.Equal(order, []int{0, 1, 2, 3}) {
			t.Fatalf("they went in the order %v", order)
		}
	})
}

// One that stops waiting must not hold up those behind it.
func TestASourceThatGivesUpLeavesTheLine(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		gate := newDialGate(2)
		gate.next = time.Now()
		ctx, giveUp := context.WithCancel(t.Context())
		went := make(chan bool, 2)
		go func() { went <- gate.turn(ctx, 0) }()
		synctest.Wait()
		giveUp()
		if <-went {
			t.Fatal("it had a turn after it gave up")
		}
		began := time.Now()
		if !gate.turn(t.Context(), 1) || time.Since(began) > dialEvery {
			t.Fatalf("the next in line waited %s", time.Since(began))
		}
	})
}

func TestATryThatOthersOvertookDoesNotSayThatTheExchangeIsDown(t *testing.T) {
	gate := newDialGate(32)
	tried := time.Unix(1_800_000_000, 0)
	if gate.failed(tried) || !gate.down {
		t.Fatal("a try without a word from the exchange, and it does not count as down")
	}
	gate.heard(tried.Add(time.Second))
	if outrun := gate.failed(tried); !outrun || gate.down {
		t.Fatal("another source was heard since, and the exchange counts as down")
	}
}
