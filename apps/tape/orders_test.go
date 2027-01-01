package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// bitstampStandIn answers every heartbeat, as Bitstamp does whatever its channels do. `order` may give the time of an order
// to send with the answer, and `book` the time of the last change of the book over REST, 0 for a book without one.
// A time below 0 is one that cannot be read. Times are made up.
func bitstampStandIn(t *testing.T, book func(nth int) int64, order func(visit, nth int) int64) *source {
	t.Helper()
	var visits, books atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/book" {
			if at := book(int(books.Add(1))); at > 0 {
				_, _ = fmt.Fprintf(w, `{"microtimestamp":"%d","bids":[],"asks":[]}`, at)
			} else {
				_, _ = w.Write([]byte(`{"bids":[],"asks":[]}`))
			}
			return
		}
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer conn.CloseNow()
		visit, beats := int(visits.Add(1)), 0
		for {
			_, data, err := conn.Read(r.Context())
			if err != nil {
				return
			}
			if string(data) != bitstampHeartbeat {
				continue
			}
			say(r.Context(), conn, `{"event":"bts:heartbeat","channel":"","data":{"status":"success"}}`)
			beats++
			if at := order(visit, beats); at < 0 {
				say(r.Context(), conn, `{"data":{"id":1,"microtimestamp":"?"},"channel":"live_orders_btcusd","event":"order_created"}`)
			} else if at > 0 {
				say(r.Context(), conn, fmt.Sprintf(`{"data":{"id":1,"microtimestamp":"%d"},"channel":"live_orders_btcusd","event":"order_created"}`, at))
			}
		}
	}))
	t.Cleanup(server.Close)
	s := bitstampSource("btcusd")
	s.url, s.book = server.URL, func(string) string { return server.URL + "/book" }
	s.beat, s.pause, s.silence = 20*time.Millisecond, time.Millisecond, 400*time.Millisecond
	return s
}

const madeUpMicro = 1_800_000_000_000_000

func TestAConnectionWhoseOrdersStopWhileItAnswersIsMadeAnew(t *testing.T) {
	const second = int64(1_000_000)
	for name, first := range map[string]int64{"after an order": madeUpMicro, "before the first order": 0} {
		// The book goes on by a second with each look.
		s := bitstampStandIn(t, func(nth int) int64 { return madeUpMicro + int64(nth)*second }, func(visit, nth int) int64 {
			switch {
			case visit == 1 && nth == 1:
				return first
			case visit == 1:
				return 0
			}
			return madeUpMicro + 1000*second
		})
		var missing []string
		tape := listen(t, s, func(tape []string) bool {
			if has(tape, `"event":"disconnected"`) && missing == nil {
				missing = s.missing()
			}
			return missing != nil && has(tape, "order_created") && len(s.missing()) == 0
		})
		if !has(tape, `"why":"no orders: the book changed`) {
			t.Fatalf("%s: the orders stopped, and the tape does not say why the connection was made anew: %v", name, tape)
		}
		if len(missing) != 1 || !strings.Contains(missing[0], "bitstamp-BTC gets no orders") {
			t.Fatalf("%s: while no orders come the page has to say so: %v", name, missing)
		}
		if left := s.missing(); len(left) != 0 {
			t.Fatalf("%s: orders come again and the page says %v", name, left)
		}
	}
}

func TestAQuietPairKeepsItsConnection(t *testing.T) {
	const second = int64(1_000_000)
	for name, c := range map[string]struct {
		book  func(nth int) int64
		order func(visit, nth int) int64
	}{
		// Seen on Bitstamp: the book's time is up to two milliseconds after the order's.
		"nobody trades": {func(int) int64 { return madeUpMicro + 2000 }, func(_, nth int) int64 {
			if nth == 1 {
				return madeUpMicro
			}
			return 0
		}},
		"no order since it was made": {func(int) int64 { return madeUpMicro }, func(int, int) int64 { return 0 }},
		"an order whose time cannot be read": {func(int) int64 { return madeUpMicro }, func(_, nth int) int64 {
			if nth == 1 {
				return -1
			}
			return 0
		}},
		"first a book without a time": {func(nth int) int64 {
			if nth < 4 {
				return 0
			}
			return madeUpMicro
		}, func(int, int) int64 { return 0 }},
	} {
		var looks atomic.Int64
		s := bitstampStandIn(t, func(nth int) int64 { looks.Store(int64(nth)); return c.book(nth) }, c.order)
		tape := listen(t, s, func(tape []string) bool { return looks.Load() > 10 || has(tape, "disconnected") })
		if has(tape, "disconnected") || len(s.missing()) != 0 {
			t.Fatalf("%s: a quiet pair lost its connection: %v", name, tape)
		}
	}
}

// The book over REST can be ahead of the socket: a pair that was quiet for a while, and the first order is on its way.
func TestAnOrderThatComesALittleAfterTheBookIsNotMissed(t *testing.T) {
	const ahead = madeUpMicro + 60_000_000
	var looks, due atomic.Int64
	var s *source
	s = bitstampStandIn(t, func(nth int) int64 {
		looks.Store(int64(nth))
		// The first is the whole book of the connection, and the second a look at the quiet pair.
		if nth <= 2 {
			return madeUpMicro
		}
		// The third is ahead. The order of it comes before the fourth is answered, and not earlier.
		if nth > 3 {
			due.CompareAndSwap(0, ahead)
			until(t, func() bool { order, _ := s.lastOrder(); return changedAt(order).UnixMicro() == ahead })
		}
		return ahead
	}, func(_, nth int) int64 {
		if nth == 1 {
			return madeUpMicro
		}
		return due.Swap(0)
	})
	tape := listen(t, s, func(tape []string) bool { return looks.Load() > 6 || has(tape, "disconnected") })
	if has(tape, "disconnected") {
		t.Fatalf("an order that came after the book did: %v", tape)
	}
}
