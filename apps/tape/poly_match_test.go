package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/coder/websocket"

	"github.com/macanderson/ktrader/apps/tape/match"
)

// What ends a recording, where it stands, and how soon it begins. poly_test.go has the stand-ins.

func silentPolymarket(t *testing.T) string {
	return polymarket(t, func(ctx context.Context, conn *websocket.Conn, _ int) { answerPings(ctx, conn, nil) })
}

func matched(condition, asset string, to time.Time) match.Row {
	return match.Row{ConditionID: condition, AssetID: asset, KalshiTicker: "KXMADEUP-1", Kind: match.Same, ToTS: to.UnixMilli()}
}

func writeList(t *testing.T, path string, rows ...match.Row) {
	t.Helper()
	if err := match.WriteJSONL(path, rows); err != nil {
		t.Fatal(err)
	}
}

func (h *polyHub) remembersResult(condition string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	_, over := h.over[condition]
	return over
}

// The matcher lists only markets that can still trade, and Polymarket's result comes after Kalshi's close.
func TestTheResultOfATwinIsOnTheTapeAfterItsRowLeftTheList(t *testing.T) {
	result := `{"event_type":"market_resolved","id":"1","market":"` + conditionA + `","assets_ids":["` + assetA1 + `"],"winning_asset_id":"` + assetA1 + `","winning_outcome":"Up"}`
	trade := `{"event_type":"last_trade_price","market":"` + conditionA + `","asset_id":"` + assetA1 + `","price":"0.44","size":"12"}`
	closed := make(chan struct{})
	url := polymarket(t, func(ctx context.Context, conn *websocket.Conn, _ int) {
		go func() {
			select {
			case <-closed:
				polySay(ctx, conn, trade, result)
			case <-ctx.Done():
			}
		}()
		answerPings(ctx, conn, nil)
	})
	r := recordWith(t, url, 200)
	list := filepath.Join(t.TempDir(), "match.jsonl")
	a, b := matched(conditionA, assetA1, time.Now().Add(-time.Minute)), matched(conditionB, assetB1, time.Now().Add(time.Hour))
	writeList(t, list, a, b)
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	go r.hub.keep(ctx, list, time.Millisecond)
	untilIt(t, "both are followed", func() bool { return r.hub.state().assets == 2 })

	writeList(t, list, b)
	untilIt(t, "the list without the first market is read", func() bool { return r.hub.state().rows == 1 })
	close(closed)
	untilIt(t, "the trade after Kalshi's close is on the tape", func() bool { return r.has("poly-00", trade) })
	untilIt(t, "the result is on the tape", func() bool { return r.has("poly-00", result) })
}

func TestAMarketThatLeftTheListIsGivenUpADayAfterItsEndOrAfterItsResult(t *testing.T) {
	now := time.UnixMilli(1_798_761_600_000)
	to := now.Add(time.Hour)
	a, b := twin(conditionA, assetA1, to.UnixMilli()), twin(conditionB, assetB1, 0)
	r := recordWith(t, silentPolymarket(t), 200)
	markets := func() []string {
		return slices.Sorted(func(yield func(string) bool) {
			for condition := range r.hub.followed() {
				if !yield(condition) {
					return
				}
			}
		})
	}
	check := func(what string, want ...string) {
		t.Helper()
		if got := markets(); !slices.Equal(got, want) {
			t.Fatalf("%s: followed are %v, want %v", what, got, want)
		}
	}
	r.hub.apply([]matchRow{a, b}, true, now)
	// Kalshi can close long before the planned close, so the day counts from `to_ts`.
	r.hub.apply([]matchRow{b}, true, to.Add(polyAfterEnd-time.Millisecond))
	check("just before a day is over", conditionA, conditionB)
	r.hub.apply([]matchRow{b}, true, to.Add(polyAfterEnd))
	check("a day after its end", conditionB)

	// The same when the result has come, with polyLinger for what follows it.
	now = to.Add(polyAfterEnd)
	a.To = now.Add(time.Hour).UnixMilli()
	r.hub.apply([]matchRow{a, b}, true, now)
	r.hub.resolved(conditionA, now)
	r.hub.apply([]matchRow{b}, true, now.Add(polyLinger))
	check("right after the result", conditionA, conditionB)
	if !r.hub.remembersResult(conditionA) {
		t.Fatal("the result was forgotten while the market is followed")
	}
	r.hub.apply([]matchRow{b}, true, now.Add(polyLinger+time.Millisecond))
	check("after the result", conditionB)
	if r.hub.remembersResult(conditionA) {
		t.Fatal("a market that nobody lists or follows is still remembered: that grows for ever")
	}

	// A row without an end holds while the list names it, and a day longer.
	last := now.Add(polyLinger + time.Millisecond)
	r.hub.apply([]matchRow{twin(stranger, assetA2, 0)}, true, last.Add(polyAfterEnd-time.Millisecond))
	check("no end, and a day has not passed since it was listed", conditionB, stranger)
	r.hub.apply([]matchRow{twin(stranger, assetA2, 0)}, true, last.Add(polyAfterEnd))
	check("no end, and a day has passed", stranger)
}

func TestARowThatSaysNoTwinEndsTheRecordingAtOnce(t *testing.T) {
	now := time.UnixMilli(1_798_761_600_000)
	a, b := twin(conditionA, assetA1, now.Add(time.Hour).UnixMilli()), twin(conditionB, assetB1, 0)
	no := a
	no.Kind = "no"
	r := recordWith(t, silentPolymarket(t), 200)
	r.hub.apply([]matchRow{a, b}, true, now)
	// No twin of one market of Kalshi, and still one of another.
	r.hub.apply([]matchRow{no, a, b}, true, now)
	if got := r.hub.state().markets; got != 2 {
		t.Fatalf("%d markets while one row still says that it is a twin, want 2", got)
	}
	r.hub.apply([]matchRow{no, b}, true, now)
	if got := r.hub.followed(); len(got) != 1 || !got[conditionB] {
		t.Fatalf("followed are %v", got)
	}
}

func TestAListThatIsCutStillLetsAResolvedMarketGo(t *testing.T) {
	now := time.UnixMilli(1_798_761_600_000)
	r := recordWith(t, silentPolymarket(t), 200)
	r.hub.apply([]matchRow{twin(conditionA, assetA1, 0), twin(conditionB, assetB1, 0)}, true, now)
	r.hub.resolved(conditionA, now)
	r.hub.apply([]matchRow{twin(conditionB, assetB1, 0)}, false, now.Add(2*polyLinger))
	if got := r.hub.followed(); len(got) != 1 || !got[conditionB] {
		t.Fatalf("followed are %v", got)
	}
}

func TestARestartGoesOnWithMarketsThatAwaitTheirResult(t *testing.T) {
	dir := t.TempDir()
	list, memory := filepath.Join(dir, "match.jsonl"), filepath.Join(dir, "poly-followed.jsonl")
	a := matched(conditionA, assetA1, time.Now().Add(-time.Minute))
	b := matched(conditionB, assetB1, time.Now().Add(time.Hour))
	resolved := matched(stranger, assetA2, time.Now().Add(-time.Minute))
	start := func() (*recording, func()) {
		r := recordWith(t, silentPolymarket(t), 200)
		r.hub.memory = memory
		ctx, stop := context.WithCancel(context.Background())
		var keeping sync.WaitGroup
		keeping.Go(func() { r.hub.keep(ctx, list, time.Millisecond) })
		return r, func() { stop(); keeping.Wait() }
	}
	writeList(t, list, a, b, resolved)
	first, stop := start()
	untilIt(t, "all are followed", func() bool { return first.hub.state().markets == 3 })
	first.hub.resolved(stranger, time.Now())
	untilIt(t, "the resolved one is out of the memory", func() bool {
		text, err := os.ReadFile(memory)
		return err == nil && strings.Contains(string(text), conditionA) && !strings.Contains(string(text), stranger)
	})
	stop()

	writeList(t, list, b)
	second, stop := start()
	defer stop()
	untilIt(t, "the list is read", func() bool { return second.hub.state().rows == 1 })
	if got := second.hub.followed(); len(got) != 2 || !got[conditionA] || !got[conditionB] {
		t.Fatalf("followed after the restart are %v", got)
	}
	// The end of a remembered market is its own, not that of the restart.
	second.hub.apply([]matchRow{twin(conditionB, assetB1, 0)}, true, time.Now().Add(polyAfterEnd))
	if second.hub.followed()[conditionA] {
		t.Fatal("a market of before the restart is followed for more than a day after its end")
	}
}

func TestAFollowedMarketThatCannotBeSavedShowsOnTheHealthPage(t *testing.T) {
	dir := t.TempDir()
	list := filepath.Join(dir, "match.jsonl")
	writeList(t, list, matched(conditionA, assetA1, time.Now().Add(time.Hour)))
	r := recordWith(t, silentPolymarket(t), 200)
	r.hub.memory = filepath.Join(dir, "no such folder", "poly-followed.jsonl")
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	go r.hub.keep(ctx, list, time.Millisecond)
	untilIt(t, "the page says so", func() bool { return strings.Contains(r.hub.state().problem, "cannot be saved") })
	if got := r.hub.state().assets; got != 1 {
		t.Fatalf("%d assets are followed, want 1", got)
	}
}

func TestNoConnectionHoldsMoreAssetsThanItMay(t *testing.T) {
	now := time.Now()
	a1, a2, b1 := twin(conditionA, assetA1, 0), twin(conditionA, assetA2, 0), twin(conditionB, assetB1, 0)
	sizes := func(r *recording) (held []int) {
		for _, l := range r.hub.all() {
			held = append(held, l.size())
		}
		return held
	}
	// The second asset of a market comes with a later list, and its connection is full by then.
	r := recordWith(t, silentPolymarket(t), 2)
	r.hub.apply([]matchRow{a1, b1}, true, now)
	r.hub.apply([]matchRow{a1, a2, b1}, true, now)
	if got := sizes(r); !slices.Equal(got, []int{2, 1}) {
		t.Fatalf("with room for two the connections hold %v", got)
	}
	// It is there for what Polymarket says of the market as a whole, and both are given up with it.
	if !r.hub.all()[1].owns(conditionA) {
		t.Fatal("the second connection does not know its market")
	}
	r.hub.resolved(conditionA, now)
	r.hub.apply([]matchRow{b1}, true, now.Add(2*polyLinger))
	if got := sizes(r); !slices.Equal(got, []int{1, 0}) {
		t.Fatalf("after the end the connections hold %v", got)
	}

	// With room the market stays on one connection, though an emptier one comes first.
	r = recordWith(t, silentPolymarket(t), 3)
	r.hub.apply([]matchRow{twin(stranger, "1", 0), twin(stranger, "2", 0), twin(stranger, "3", 0)}, true, now)
	r.hub.apply([]matchRow{twin(stranger, "1", 0), twin(stranger, "2", 0), twin(stranger, "3", 0), a1}, true, now)
	r.hub.resolved(stranger, now)
	r.hub.apply([]matchRow{a1}, true, now.Add(2*polyLinger))
	r.hub.apply([]matchRow{a1, a2}, true, now.Add(2*polyLinger))
	if got := sizes(r); !slices.Equal(got, []int{0, 2}) {
		t.Fatalf("with room beside its first asset the connections hold %v", got)
	}

	// Room for one: even a market's own two are split.
	r = recordWith(t, silentPolymarket(t), 1)
	r.hub.apply([]matchRow{a1, a2}, true, now)
	if got := sizes(r); !slices.Equal(got, []int{1, 1}) {
		t.Fatalf("with room for one the connections hold %v", got)
	}
}

// pipeNetwork is a network in memory.
type pipeNetwork struct {
	incoming chan net.Conn
	closed   chan struct{}
	dials    atomic.Int64
	// The dial, counted from 1, that gets no answer.
	hangs int64
}

func (p *pipeNetwork) Accept() (net.Conn, error) {
	select {
	case conn := <-p.incoming:
		return conn, nil
	case <-p.closed:
		return nil, net.ErrClosed
	}
}
func (p *pipeNetwork) Close() error   { close(p.closed); return nil }
func (p *pipeNetwork) Addr() net.Addr { return &net.UnixAddr{Name: "made up", Net: "pipe"} }

func (p *pipeNetwork) dial(ctx context.Context, _, _ string) (net.Conn, error) {
	if p.dials.Add(1) == p.hangs {
		// The transport goes on with a dial whose caller has given up, so ctx alone does not end it.
		select {
		case <-ctx.Done():
		case <-p.closed:
		}
		return nil, net.ErrClosed
	}
	ours, theirs := net.Pipe()
	select {
	case p.incoming <- theirs:
		return ours, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// The recorder's own part of "a matched market is on the tape within a minute of its opening" (the
// all-data spec, R2), with every wait as it is in use: how often the list is read, the dial, the
// wait after a break. The clock is the bubble's, which moves only while everything waits. The
// other part is the matcher's: how long after the opening the row is in the list.
func TestAMarketIsOnTheTapeWithinHalfAMinuteOfItsRow(t *testing.T) {
	const most = 30 * time.Second
	for name, c := range map[string]struct {
		perLine int
		hangs   int64
	}{
		"on the connection that is there":                     {200, 0},
		"on a new connection whose first dial gets no answer": {1, 2},
	} {
		t.Run(name, func(t *testing.T) {
			list := filepath.Join(t.TempDir(), "match.jsonl")
			synctest.Test(t, func(t *testing.T) {
				// The bubble begins in 2000, and a `to_ts` of then counts as one in seconds (parseMatch).
				time.Sleep(time.Until(time.Date(2027, 1, 20, 10, 5, 0, 0, time.UTC)))
				network := &pipeNetwork{incoming: make(chan net.Conn), closed: make(chan struct{}), hangs: c.hangs}
				server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					conn, err := websocket.Accept(w, r, nil)
					if err != nil {
						t.Error(err)
						return
					}
					defer conn.CloseNow()
					answerPings(r.Context(), conn, func(command string) {
						for _, asset := range commandOf(t, command).Assets {
							polySay(r.Context(), conn, `[{"event_type":"book","market":"m","asset_id":"`+asset+`","bids":[],"asks":[]}]`)
						}
					})
				})}
				var all sync.WaitGroup
				all.Go(func() { _ = server.Serve(network) })
				ctx, stop := context.WithCancel(t.Context())
				booked := make(chan time.Time, 1)
				hub := newPolyHub(c.perLine, func(l *polyLine) {
					l.url, l.client = "ws://made.up", &http.Client{Transport: &http.Transport{DialContext: network.dial, DisableKeepAlives: true}}
					all.Go(func() { l.run(ctx) })
					all.Go(func() {
						for f := range l.frames {
							if strings.Contains(string(f.data), `"asset_id":"`+assetB1) {
								booked <- time.Unix(0, f.at)
							}
						}
					})
					all.Go(func() {
						for range l.whole {
						}
					})
				})
				to := time.Now().Add(time.Hour)
				writeList(t, list, matched(conditionA, assetA1, to))
				all.Go(func() { hub.keep(ctx, list, matchEvery) })
				// Right after the list was read: the row waits for the next reading as long as one can.
				time.Sleep(2*matchEvery + time.Millisecond)
				written := time.Now()
				writeList(t, list, matched(conditionA, assetA1, to), matched(conditionB, assetB1, to))
				select {
				case at := <-booked:
					took := at.Sub(written)
					t.Logf("%s after its row", took)
					if took > most {
						t.Errorf("the book came %s after the row, want %s at most", took, most)
					}
				case <-time.After(10 * time.Minute):
					t.Error("the book never came")
				}
				if c.hangs > 0 && network.dials.Load() < 3 {
					t.Errorf("%d dials: none of them went without an answer", network.dials.Load())
				}
				stop()
				_ = server.Close()
				all.Wait()
			})
		})
	}
}

// The lake learns from the tape whose twin a market is: every row when the recorder starts and on
// each new UTC day, and in between what is new or says something else now.
func TestTheMatchListGoesOnTheTape(t *testing.T) {
	hub := newPolyHub(200, func(*polyLine) {})
	hub.rows = make(chan frame, 100)
	now := time.Date(2030, 1, 1, 23, 50, 0, 0, time.UTC)
	tell := func(text string) (said []string) {
		hub.tell([]byte(text), now)
		for len(hub.rows) > 0 {
			f := <-hub.rows
			if f.at != now.UnixNano() {
				t.Errorf("a row was told at %d, wanted the time of the list %d", f.at, now.UnixNano())
			}
			said = append(said, string(f.data))
		}
		return said
	}
	row := func(asset, ticker, kind string) string {
		return fmt.Sprintf(`{"condition_id":"0xmadeup","asset_id":%q,"kalshi_ticker":%q,"kind":%q}`, asset, ticker, kind)
	}
	same := func(when string, got []string, want ...string) {
		t.Helper()
		if !slices.Equal(got, want) {
			t.Errorf("%s: told %q, wanted %q", when, got, want)
		}
	}
	a, b := row("1", "KXMADEUP-1", "same"), row("2", "KXMADEUP-1", "same")
	same("the first read", tell(a+"\n\nno JSON\n"+b+"\n"), a, b)
	same("the same list", tell(a+"\n"+b+"\n"))
	same("a second twin of an asset", tell(a+"\n"+b+"\n"+row("1", "KXMADEUP-2", "near")), row("1", "KXMADEUP-2", "near"))
	same("a pair that never was one", tell(row("1", "KXMADEUP-1", "no")+"\n"+b), row("1", "KXMADEUP-1", "no"))
	// The newest row is a pair's word, so an old word that holds again has to be told again.
	same("and is one again", tell(a+"\n"+b), a)
	twice := row("1", "KXMADEUP-1", "near")
	same("two rows of one pair", tell(a+"\n"+twice+"\n"+b), a, twice)
	same("both again", tell(b+"\n"+a+"\n"+twice))
	now = now.Add(10 * time.Minute)
	same("a new UTC day", tell(a+"\n"+b), a, b)
}

// A list that `keep` reads is on the tape before the market's first frame can be.
func TestKeepTellsTheListAndClosesTheStream(t *testing.T) {
	var hub *polyHub
	told := -1
	hub = newPolyHub(200, func(*polyLine) { told = len(hub.rows) })
	hub.rows = make(chan frame, 100)
	list := filepath.Join(t.TempDir(), "match.jsonl")
	writeList(t, list, matched(conditionA, assetA1, time.Now().Add(time.Hour)))
	ctx, stop := context.WithCancel(context.Background())
	stop()
	hub.keep(ctx, list, time.Millisecond)
	if told != 1 {
		t.Errorf("%d rows were told when the connection was opened, wanted 1", told)
	}
	f, open := <-hub.rows
	var row match.Row
	if err := json.Unmarshal(f.data, &row); !open || err != nil || row.KalshiTicker != "KXMADEUP-1" {
		t.Errorf("told %s: %v", f.data, err)
	}
	select {
	case _, open := <-hub.rows:
		if open {
			t.Error("a second row was told")
		}
	default:
		t.Error("the stream is still open after the end")
	}
}
