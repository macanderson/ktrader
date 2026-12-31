package main

import (
	"bytes"
	"context"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// exchange is a stand-in: it hands each connection to `talk` and answers REST with `book`.
func exchange(t *testing.T, book string, talk func(ctx context.Context, conn *websocket.Conn, visit int)) *httptest.Server {
	t.Helper()
	var visits atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/book" {
			_, _ = w.Write([]byte(book))
			return
		}
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.CloseNow()
		talk(r.Context(), conn, int(visits.Add(1)))
	}))
	t.Cleanup(server.Close)
	return server
}

func say(ctx context.Context, conn *websocket.Conn, texts ...string) {
	for _, text := range texts {
		_ = conn.Write(ctx, websocket.MessageText, []byte(text))
	}
}

// listen runs a source until `enough` says so and gives what went on the tape, without the times.
func listen(t *testing.T, s *source, enough func(tape []string) bool) []string {
	t.Helper()
	ctx, stop := context.WithTimeout(context.Background(), 20*time.Second)
	defer stop()
	go s.run(ctx)
	var tape []string
	for f := range s.frames {
		tape = append(tape, string(f.data))
		if enough(tape) {
			stop()
		}
	}
	return tape
}

func has(tape []string, part string) bool {
	return slices.ContainsFunc(tape, func(line string) bool { return strings.Contains(line, part) })
}

func TestEveryWordOfAnExchangeIsKeptAsItCame(t *testing.T) {
	asked := make(chan string, 3)
	order := `{"data":{"id":1,"price_str":"51333.92"},"channel":"live_orders_btcusd","event":"order_created"}`
	server := exchange(t, "{\n\"microtimestamp\": \"7\", \"bids\": []}", func(ctx context.Context, conn *websocket.Conn, _ int) {
		for range 3 {
			_, data, err := conn.Read(ctx)
			if err != nil {
				return
			}
			asked <- string(data)
		}
		say(ctx, conn, order)
		<-ctx.Done()
	})
	s := bitstampSource("BTC")
	s.url, s.book = server.URL, server.URL+"/book"
	tape := listen(t, s, func(tape []string) bool { return has(tape, "order_created") && has(tape, `"event":"book"`) })
	if !slices.Contains(tape, order) {
		t.Fatalf("the order is not on the tape as it came: %v", tape)
	}
	for _, channel := range []string{"live_trades_btcusd", "live_orders_btcusd", "diff_order_book_btcusd"} {
		if got := <-asked; !strings.Contains(got, channel) || !json.Valid([]byte(got)) {
			t.Fatalf("asked for %s, want %s", got, channel)
		}
	}
	for _, line := range tape {
		if strings.Contains(line, "\n") {
			t.Fatalf("a line break inside a line: %q", line)
		}
	}
	if !has(tape, `"microtimestamp":"7"`) {
		t.Fatalf("the whole book is not on the tape: %v", tape)
	}
}

func TestItComesBackWhenTheExchangeAsksOrBreaks(t *testing.T) {
	server := exchange(t, "", func(ctx context.Context, conn *websocket.Conn, visit int) {
		switch visit {
		case 1:
			say(ctx, conn, `{"event":"bts:request_reconnect","channel":"","data":""}`)
			<-ctx.Done()
		case 2: // hangs up at once
		case 3: // says nothing
			<-ctx.Done()
		default:
			say(ctx, conn, `{"channel":"heartbeat"}`)
			<-ctx.Done()
		}
	})
	s := krakenSource("BTC")
	s.url, s.pause, s.silence = server.URL, time.Millisecond, 200*time.Millisecond
	tape := listen(t, s, func(tape []string) bool { return has(tape, "heartbeat") })
	breaks := 0
	for _, line := range tape {
		if strings.Contains(line, `"event":"disconnected"`) {
			breaks++
		}
	}
	if breaks < 3 {
		t.Fatalf("%d breaks on the tape, want 3: %v", breaks, tape)
	}
}

func TestARefusalShowsOnTheHealthPage(t *testing.T) {
	server := exchange(t, "", func(ctx context.Context, conn *websocket.Conn, _ int) {
		say(ctx, conn, `{"error":"Currency pair not supported","method":"subscribe","success":false}`)
		<-ctx.Done()
	})
	s := krakenSource("NOPE")
	s.url, s.pause = server.URL, time.Millisecond
	listen(t, s, func(tape []string) bool { return has(tape, "disconnected") })
	h := lookAtCoins(time.Now(), time.Now(), []*source{s}, 0, 0)
	if h.OK || !strings.Contains(strings.Join(h.Problems, " "), "Currency pair not supported") {
		t.Fatalf("the page says %+v", h)
	}
}

func TestAPriceIsNoRefusal(t *testing.T) {
	for _, text := range []string{
		`{"channel":"book","type":"update","data":[{"symbol":"BTC/USD","bids":[],"asks":[],"checksum":1}]}`,
		`{"method":"subscribe","result":{"channel":"book"},"success":true}`,
		`{"event":"bts:subscription_succeeded","channel":"live_trades_btcusd","data":{}}`,
	} {
		if why, leave := heed([]byte(text)); why != "" || leave {
			t.Fatalf("%s counts as %q", text, why)
		}
	}
}

func TestTheBucketThatTakesNothingIsAProblem(t *testing.T) {
	now := time.Now()
	if h := lookAtCoins(now, now.Add(-time.Hour), nil, 3, now.Add(-11*time.Minute).UnixNano()); h.OK {
		t.Fatal("three files wait for 11 minutes and the page says ok")
	}
	if h := lookAtCoins(now, now.Add(-time.Hour), nil, 3, now.UnixNano()); !h.OK {
		t.Fatalf("the page says %v", h.Problems)
	}
}

// bookProblem is what the page says about a connected source an hour and a bit after `from`.
func bookProblem(s *source, from, now time.Time) string {
	s.stats.connected.Store(true)
	return strings.Join(lookAtCoins(now, from, []*source{s}, 0, 0).Problems, " ")
}

func TestABookThatDoesNotComeIsAProblem(t *testing.T) {
	refusing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	}))
	defer refusing.Close()
	s := bitstampSource("BTC")
	s.book, s.pause = refusing.URL, time.Millisecond
	var logged bytes.Buffer
	before := log.Writer()
	log.SetOutput(&logged)
	defer log.SetOutput(before)
	ctx, stop := context.WithTimeout(context.Background(), 20*time.Second)
	defer stop()
	ended := make(chan struct{})
	started := time.Now()
	go func() {
		defer close(ended)
		s.wholeBook(ctx)
	}()
	if f := <-s.frames; !strings.Contains(string(f.data), `"event":"no book"`) {
		t.Fatalf("the tape says %s", f.data)
	}
	stop()
	for {
		select {
		case <-s.frames:
			continue
		case <-ended:
		}
		break
	}
	if said := logged.String(); !strings.Contains(said, "bitstamp-BTC: no full book: the book did not come: 403") {
		t.Fatalf("the log says %q", said)
	}
	if said := bookProblem(s, started, started.Add(time.Minute)); said != "" {
		t.Fatalf("after a minute the page says %q", said)
	}
	if said := bookProblem(s, started, started.Add(66*time.Minute)); !strings.Contains(said, "bitstamp-BTC has had no full book for 66 minutes") {
		t.Fatalf("with no book at all the page says %q", said)
	}
}

func TestABookAgesFromWhenItCame(t *testing.T) {
	server := exchange(t, `{"microtimestamp":"7"}`, nil)
	s := bitstampSource("BTC")
	s.book = server.URL + "/book"
	s.wholeBook(context.Background())
	now := time.Now()
	long := now.Add(-24 * time.Hour)
	if said := bookProblem(s, long, now); said != "" {
		t.Fatalf("just after a book the page says %q", said)
	}
	if said := bookProblem(s, long, now.Add(66*time.Minute)); !strings.Contains(said, "no full book") {
		t.Fatalf("an hour and more after the last book the page says %q", said)
	}
	// Kraken sends its book on the socket, so there is none to miss.
	if said := bookProblem(krakenSource("BTC"), long, now); said != "" {
		t.Fatalf("Kraken has no book to ask for, and the page says %q", said)
	}
}

func TestCoinSettingsNeedNoKalshiKey(t *testing.T) {
	env := map[string]string{"TAPE_BUCKET": "b", "AWS_REGION": "r", "TAPE_DIR": "/d", "TAPE_COINS": " btc, ETH ,"}
	s, err := readCoinSettings(func(name string) string { return env[name] })
	if err != nil || !slices.Equal(s.coins, []string{"BTC", "ETH"}) || len(coinSources(s.coins)) != 4 {
		t.Fatalf("%+v, %v", s, err)
	}
	delete(env, "TAPE_COINS")
	if _, err := readCoinSettings(func(name string) string { return env[name] }); err == nil {
		t.Fatal("no coins and no complaint")
	}
}
