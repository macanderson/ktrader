// The connection, the REST lists and the bucket, each against a stand-in on this machine.
package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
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
}

func (f *fake) subscribed(c command) {
	f.say(`{"id":%d,"type":"subscribed","msg":{"channel":"orderbook_delta","sid":7}}`, c.ID)
}

func (f *fake) ok(c command) { f.say(`{"id":%d,"sid":7,"type":"ok"}`, c.ID) }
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
	l := newLine("books-00", credentials{})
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
	l := newLine("books-00", credentials{})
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
	l := newLine("books-00", credentials{})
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
	l := newLine("books-00", credentials{})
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
	l := newLine("pyth", credentials{})
	l.channels = []map[string]any{{"channels": []string{"pyth_value"}}}
	f, _ := start(t, l)
	c := f.next()
	f.fail(c, tooFast)
	// Asked again, and then refused for good.
	c = f.next()
	f.fail(c, 9)
	until(t, func() bool { return l.stats.channelsRefused.Load() > 0 })
	h := look(settings{dir: t.TempDir()}, time.Now(), []*line{l}, &store{})
	if h.OK || !slices.Contains(h.Problems, "pyth was refused by Kalshi") {
		t.Fatalf("health %v", h.Problems)
	}
}

func TestEveryChannelAndEveryBookHasAConnection(t *testing.T) {
	lines, books := plan(settings{books: 2, combos: true, pyth: true, indexes: []string{"all"}})
	var channels []string
	var life func(envelope)
	for _, l := range lines {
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

func TestListsEveryPage(t *testing.T) {
	var asked []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.Query().Get("cursor")+"/"+r.URL.Query().Get("mve_filter"))
		if r.URL.Query().Get("cursor") == "" {
			fmt.Fprint(w, `{"markets":[{"ticker":"A"}],"cursor":"two"}`)
			return
		}
		fmt.Fprint(w, `{"markets":[{"ticker":"B"}],"cursor":""}`)
	}))
	defer server.Close()
	kalshi := rest{client: server.Client(), url: server.URL, pace: &pacer{every: time.Millisecond}}
	var got []string
	err := kalshi.listMarkets(context.Background(), "only", func(page []market) {
		for _, m := range page {
			got = append(got, m.Ticker)
		}
	})
	if err != nil || !slices.Equal(got, []string{"A", "B"}) || !slices.Equal(asked, []string{"/only", "two/only"}) {
		t.Fatalf("got %v, asked %v, %v", got, asked, err)
	}
}

func TestAllListsShareOnePace(t *testing.T) {
	p := &pacer{every: time.Hour}
	if !p.wait(context.Background()) {
		t.Fatal("the first turn waits")
	}
	ended, cancel := context.WithCancel(context.Background())
	cancel()
	for range 2 {
		if p.wait(ended) {
			t.Fatal("a second turn came at once")
		}
	}
	if ahead := time.Until(p.next); ahead < 2*time.Hour {
		t.Fatalf("turns do not queue: %s", ahead)
	}
}

func TestAFileLeavesTheDiskOnlyWhenTheBucketHasIt(t *testing.T) {
	var refuse = true
	var keys, bodies []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if refuse {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		keys, bodies = append(keys, r.URL.Path), append(bodies, string(body))
	}))
	defer server.Close()
	dir := t.TempDir()
	path := filepath.Join(dir, "date=x", "file.tsv.zst")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("recorded"), 0o600); err != nil {
		t.Fatal(err)
	}
	client := s3.New(s3.Options{Region: "us-east-2", BaseEndpoint: aws.String(server.URL), UsePathStyle: true,
		Credentials: aws.AnonymousCredentials{}, RetryMaxAttempts: 1})
	bucket := &store{client: client, bucket: "b", prefix: "tape/v1/node=a/", dir: dir, queue: make(chan string, 1)}

	if err := bucket.send(context.Background(), path); err == nil {
		t.Fatal("a refusal is no error")
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal("removed without the bucket having it")
	}
	refuse = false
	if err := bucket.send(context.Background(), path); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("still on the disk")
	}
	if !slices.Equal(keys, []string{"/b/tape/v1/node=a/date=x/file.tsv.zst"}) || !strings.Contains(bodies[0], "recorded") {
		t.Fatalf("sent %v %q", keys, bodies)
	}
}
