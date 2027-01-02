// The connection against a stand-in for Kalshi on this machine.
package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// Only a broken test reaches it: every test waits for the message itself.
const giveUpAfter = 20 * time.Second

type command struct {
	ID     int64  `json:"id"`
	Cmd    string `json:"cmd"`
	Params struct {
		Channels []string `json:"channels"`
		Action   string   `json:"action"`
		Tickers  []string `json:"market_tickers"`
		SIDs     []int64  `json:"sids"`
	} `json:"params"`
}

// fake is Kalshi's socket. The test reads each command and answers as it likes.
type fake struct {
	t        *testing.T
	commands chan command
	conns    chan *websocket.Conn
	conn     *websocket.Conn
	// Messages to the line, on all connections.
	said int64
}

// start runs a line against a new fake. The line's frames are collected until it ends.
func start(t *testing.T, l *line) (*fake, func() []string) {
	t.Helper()
	f := &fake{t: t, commands: make(chan command, 1024), conns: make(chan *websocket.Conn, 16)}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		f.conns <- conn
		for {
			_, data, err := conn.Read(r.Context())
			if err != nil {
				return
			}
			var c command
			if err := json.Unmarshal(data, &c); err != nil {
				return
			}
			f.commands <- c
		}
	}))
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	l.creds = credentials{"id", key}
	l.url = "ws" + strings.TrimPrefix(server.URL, "http")
	l.spacing = time.Millisecond
	l.pause = time.Millisecond
	l.part = func() float64 { return 0 }

	var taped []string
	written := make(chan struct{})
	go func() {
		defer close(written)
		for frame := range l.frames {
			taped = append(taped, string(frame.data))
		}
	}()
	ctx, cancel := context.WithCancel(context.Background())
	ran := make(chan struct{})
	go func() {
		defer close(ran)
		l.run(ctx)
	}()
	var once sync.Once
	stop := func() []string {
		once.Do(func() {
			cancel()
			<-ran
			<-written
			server.CloseClientConnections()
			server.Close()
		})
		return taped
	}
	t.Cleanup(func() { stop() })
	f.accept()
	return f, stop
}

func (f *fake) accept() {
	f.t.Helper()
	select {
	case f.conn = <-f.conns:
	case <-time.After(giveUpAfter):
		f.t.Fatal("no connection")
	}
}

func (f *fake) next() command {
	f.t.Helper()
	select {
	case c := <-f.commands:
		return c
	case <-time.After(giveUpAfter):
		f.t.Fatal("no command")
		return command{}
	}
}

func (f *fake) say(format string, values ...any) {
	f.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), giveUpAfter)
	defer cancel()
	if err := f.conn.Write(ctx, websocket.MessageText, fmt.Appendf(nil, format, values...)); err != nil {
		f.t.Fatal(err)
	}
	f.said++
}

// heard waits until the line has dealt with everything that was said to it so far. It deals
// with one message after the other, and counts each one first.
func (f *fake) heard(l *line) {
	f.t.Helper()
	f.say(`{"type":"nothing"}`)
	until(f.t, func() bool { return l.stats.frames.Load() == f.said })
}

func (f *fake) subscribed(c command) {
	f.say(`{"id":%d,"type":"subscribed","msg":{"channel":"orderbook_delta","sid":7}}`, c.ID)
}

func (f *fake) ok(c command) { f.say(`{"id":%d,"sid":7,"type":"ok"}`, c.ID) }

// book is one of the books that the command asked for in full.
func (f *fake) book(c command, ticker string) {
	f.say(`{"id":%d,"type":"orderbook_snapshot","sid":7,"msg":{"market_ticker":%q}}`, c.ID, ticker)
}
func (f *fake) fail(c command, code int) {
	f.say(`{"id":%d,"type":"error","msg":{"code":%d,"msg":"no"}}`, c.ID, code)
}
func sorted(tickers []string) []string { return slices.Sorted(slices.Values(tickers)) }
func want(t *testing.T, c command, cmd, action string, tickers ...string) {
	t.Helper()
	if c.Cmd != cmd || c.Params.Action != action || !slices.Equal(sorted(c.Params.Tickers), sorted(tickers)) {
		t.Fatalf("got %s %s %v, want %s %s %v", c.Cmd, c.Params.Action, c.Params.Tickers, cmd, action, tickers)
	}
}

// until waits for something the line does without saying so to Kalshi.
func until(t *testing.T, done func() bool) {
	t.Helper()
	for deadline := time.Now().Add(giveUpAfter); !done(); time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("it did not happen")
		}
	}
}

func TestBooksAreAskedForAddedRefreshedAndRemoved(t *testing.T) {
	l := newLine("books-00", credentials{}, &pacer{})
	l.follow("A", "B")
	f, stop := start(t, l)

	c := f.next()
	want(t, c, "subscribe", "", "A", "B")
	f.subscribed(c)

	l.follow("C")
	c = f.next()
	want(t, c, "update_subscription", "add_markets", "C")
	if !slices.Equal(c.Params.SIDs, []int64{7}) {
		t.Fatalf("sids %v", c.Params.SIDs)
	}
	f.ok(c)
	until(t, func() bool { return l.stats.have.Load() == 3 })

	l.refresh()
	c = f.next()
	want(t, c, "update_subscription", "get_snapshot", "A", "B", "C")
	// Kalshi asks for a pause: the same books are asked for again.
	f.fail(c, tooFast)
	want(t, f.next(), "update_subscription", "get_snapshot", "A", "B", "C")

	l.forget("B")
	c = f.next()
	want(t, c, "update_subscription", "delete_markets", "B")
	f.ok(c)

	said := `{"type":"orderbook_delta","sid":7,"seq":1,"msg":{"market_ticker":"A","x":"é"}}`
	f.say("%s", said)
	f.say(`{"type":"orderbook_delta","sid":7,"seq":4,"msg":{"market_ticker":"A"}}`)
	// The hole asks for every book again.
	want(t, f.next(), "update_subscription", "get_snapshot", "A", "C")

	taped := stop()
	if !slices.Contains(taped, said) {
		t.Fatalf("the frame is not on the tape as it came: %v", taped)
	}
	if l.stats.missed.Load() != 2 {
		t.Fatalf("%d missed, want 2", l.stats.missed.Load())
	}
	if last := taped[len(taped)-1]; !strings.Contains(last, `"event":"stopped"`) {
		t.Fatalf("ends with %s", last)
	}
}

func TestOneBadMarketIsFoundAndTriedAgainWhenItOpens(t *testing.T) {
	l := newLine("books-00", credentials{}, &pacer{})
	l.follow("A", "B", "BAD", "C", "D")
	f, _ := start(t, l)

	// Kalshi turns down every command that names BAD.
	held := map[string]bool{}
	alone := 0
	for alone < 2 || len(held) < 4 {
		c := f.next()
		if slices.Contains(c.Params.Tickers, "BAD") {
			if len(c.Params.Tickers) == 1 {
				// News that it opened overtakes the first refusal: it is asked for again.
				if alone++; alone == 1 {
					l.revive("BAD")
				}
			}
			f.fail(c, 11)
			continue
		}
		for _, ticker := range c.Params.Tickers {
			held[ticker] = true
		}
		f.ok(c)
	}

	until(t, func() bool { return l.stats.refused.Load() == 1 })
	l.revive("BAD")
	c := f.next()
	if !slices.Equal(c.Params.Tickers, []string{"BAD"}) {
		t.Fatalf("asks for %v", c.Params.Tickers)
	}
}

func TestAnswersNobodyWaitsForDoNotStopReading(t *testing.T) {
	l := newLine("books-00", credentials{}, &pacer{})
	l.follow("A")
	f, _ := start(t, l)
	c := f.next()
	f.subscribed(c)
	for range 500 {
		f.say(`{"id":999,"sid":7,"type":"ok"}`)
	}
	l.follow("B")
	c = f.next()
	want(t, c, "update_subscription", "add_markets", "B")
	f.ok(c)
}

func TestABreakAsksForEverythingAgain(t *testing.T) {
	l := newLine("books-00", credentials{}, &pacer{})
	l.follow("A")
	f, stop := start(t, l)
	f.subscribed(f.next())
	f.say(`{"type":"error","sid":7,"msg":{"code":25,"msg":"overflow"}}`)
	f.accept()
	want(t, f.next(), "subscribe", "", "A")
	if !strings.Contains(strings.Join(stop(), "\n"), `"event":"disconnected"`) {
		t.Fatal("the break is not on the tape")
	}
}

func TestARefusedChannelShowsInHealth(t *testing.T) {
	l := newLine("pyth", credentials{}, &pacer{})
	l.channels = []map[string]any{{"channels": []string{"pyth_value"}}}
	f, _ := start(t, l)
	c := f.next()
	f.fail(c, tooFast)
	// Asked again, and then refused for good.
	c = f.next()
	f.fail(c, 9)
	until(t, func() bool { return l.stats.channelsRefused.Load() > 0 })
	h := look(settings{dir: t.TempDir()}, time.Now(), []*line{l}, &store{})
	// It is named, and it does not take the sign of life away (watch.go).
	if !h.OK || !slices.Contains(h.Missing, "pyth was refused by Kalshi") {
		t.Fatalf("health %v, missing %v", h.Problems, h.Missing)
	}
}

func TestEveryChannelAndEveryBookHasAConnection(t *testing.T) {
	lines, books := plan(settings{books: 2, combos: true, pyth: true, indexes: []string{"all"}})
	var channels []string
	var life func(envelope)
	for _, l := range lines {
		if l.gate != lines[0].gate {
			t.Errorf("%s opens its connections past the gate of the others", l.name)
		}
		for _, c := range l.channels {
			channels = append(channels, c["channels"].([]string)...)
		}
		if l.name == "life" {
			life = l.onLife
		}
	}
	for _, channel := range []string{"market_lifecycle_v2", "multivariate_market_lifecycle", "cover_market_lifecycle",
		"trade", "ticker", "cfbenchmarks_value", "cfbenchmarks_value_5hz", "pyth_value"} {
		if !slices.Contains(channels, channel) {
			t.Errorf("%s is not recorded", channel)
		}
	}

	var news envelope
	news.Msg.Ticker, news.Msg.Event = "A", "created"
	of := books[shardOf("A", 2)]
	life(news)
	if _, follows := of.books.want["A"]; !follows {
		t.Fatal("a new market is not followed")
	}
	news.Msg.Event = "determined"
	life(news)
	if _, follows := of.books.want["A"]; follows {
		t.Fatal("an ended market is still followed")
	}
}

// The lake fills a break from the other node up to this note, so it may not come before every book is asked for.
func TestALineSaysOnceWhenItHasEveryBook(t *testing.T) {
	l := newLine("books-00", credentials{}, &pacer{})
	var unlisted atomic.Int32
	unlisted.Store(1)
	l.unlisted, l.lackingEvery, l.settle = &unlisted, 10*time.Millisecond, 0
	l.follow("A", "B")
	f, stop := start(t, l)
	whole := func() bool { l.mu.Lock(); defer l.mu.Unlock(); return l.whole }
	c := f.next()
	want(t, c, "subscribe", "", "A", "B")
	f.subscribed(c)
	f.heard(l)
	until(t, func() bool { return l.stats.have.Load() == 2 })
	if whole() || l.isWhole() {
		t.Error("the line says it has every book while a list of markets has not been read")
	}
	until(t, func() bool {
		l.mu.Lock()
		defer l.mu.Unlock()
		return time.Since(l.lacked) < time.Second && !l.lacked.IsZero()
	})
	time.Sleep(20 * time.Millisecond)
	l.follow("C")
	c = f.next()
	unlisted.Store(0)
	if whole() {
		t.Error("the line says it has every book while it waits for one")
	}
	f.ok(c)
	until(t, whole)
	l.follow("D")
	f.ok(f.next())
	until(t, func() bool { return l.stats.have.Load() == 4 })
	said := 0
	tape := stop()
	lacks := func(line string) bool { return strings.Contains(line, `"event":"lacking"`) }
	first := slices.IndexFunc(tape, lacks)
	if first < 0 || !strings.Contains(tape[first], `"lists_unread":1`) {
		t.Error("the tape does not say that books were missing and a list was not read")
	}
	after := slices.IndexFunc(tape, func(line string) bool { return strings.Contains(line, `"event":"whole"`) })
	if slices.ContainsFunc(tape[after+1:], lacks) {
		t.Error("a line that had every book says it lacks some")
	}
	for _, line := range tape {
		if strings.Contains(line, `"event":"whole"`) {
			said++
			if !strings.Contains(line, `"markets":3`) {
				t.Errorf("the note says %s, wanted 3 markets", line)
			}
		}
	}
	if said != 1 {
		t.Errorf("said %d times for one connection, wanted once", said)
	}
}

// Kalshi's ok comes before the books, and after a gap each book is wrong until it came again. Nobody may restart the other node then.
func TestALineIsNotWholeBeforeItsBooksCameNorAfterAGap(t *testing.T) {
	l := newLine("books-00", credentials{}, &pacer{})
	l.settle = time.Hour
	l.follow("A")
	f, stop := start(t, l)
	defer stop()
	f.subscribed(f.next())
	until(t, func() bool { l.mu.Lock(); defer l.mu.Unlock(); return !l.askedAll.IsZero() })
	if l.isWhole() {
		t.Error("whole as soon as the books were asked for")
	}
	l.mu.Lock()
	l.settle = 0
	l.mu.Unlock()
	until(t, l.isWhole)
	l.mu.Lock()
	l.settle = time.Hour
	l.mu.Unlock()
	f.say(`{"type":"orderbook_delta","sid":7,"seq":1,"msg":{"market_ticker":"A"}}`)
	f.say(`{"type":"orderbook_delta","sid":7,"seq":5,"msg":{"market_ticker":"A"}}`)
	until(t, func() bool { return l.stats.missed.Load() == 3 })
	want(t, f.next(), "update_subscription", "get_snapshot", "A")
	if l.isWhole() {
		t.Error("whole with a book that lacks messages")
	}
	l.mu.Lock()
	l.settle = 0
	l.mu.Unlock()
	until(t, l.isWhole)
}

func TestARefusedRequestForFullBooksIsNoMendedGap(t *testing.T) {
	l := newLine("books-00", credentials{}, &pacer{})
	l.follow("A")
	l.books.confirmed([]string{"A"})
	l.asked[1] = map[string]struct{}{"A": {}}
	l.torn, l.mended = true, time.Now()
	refused := envelope{ID: 1, Type: "error"}
	refused.Msg.Code = 18
	l.askAgain(refused)
	if len(l.stale) != 1 || !l.mended.IsZero() {
		t.Errorf("%d batches to ask for again, mended at %s", len(l.stale), l.mended)
	}
}
