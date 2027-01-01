// Finds a connection to Bitstamp that answers every heartbeat and gives no orders any more.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"
)

// watchOrders ends with an error when the exchange changes its book and this connection gives no order of it.
// The answer to a heartbeat does not show that, and a quiet pair looks the same: gold went a minute without an
// order on 1 January 2027. The book over REST names the time of its last change (`microtimestamp`), at most 4
// milliseconds after the order that changed it (1,063 looks at quiet moments of that day), and it stands still while nobody trades. It can be ahead of the
// socket for a moment, so the next look decides.
//
// Only orders are watched. Trades can be away for hours, and `diff_order_book` leaves out an order that came
// and went at once. Both can be worked out from the orders and the whole book of each hour.
func (s *source) watchOrders(ctx context.Context, pair string) error {
	// The time of the first book, while this connection has given no order. And the change that an order has to show.
	var first, owed time.Time
	for sleep(ctx, s.beat) {
		if _, quiet := s.lastOrder(); quiet < s.silence {
			owed = time.Time{}
			continue
		}
		book, err := getJSON(ctx, s.book(pair), "the book")
		// Only now, so that an order that came during the request counts.
		order, _ := s.lastOrder()
		changed, last := changedAt(book), changedAt(order)
		// No book, or an order without a time: nothing can be said. `wholeBooks` tells of a book that does not come.
		if err != nil || order != nil && last.IsZero() {
			continue
		}
		if order == nil {
			if first.IsZero() {
				first = changed
			}
			last = first
		}
		missed := func(change time.Time) bool { return change.Sub(last) > s.silence }
		if missed(owed) {
			why := fmt.Sprintf("the book changed %s after the last order that came", owed.Sub(last).Round(time.Second))
			s.mu.Lock()
			s.orderless = why
			s.mu.Unlock()
			return errors.New("no orders: " + why)
		}
		if owed = (time.Time{}); missed(changed) {
			owed = changed
		}
	}
	return nil
}

func (s *source) lastOrder() (order []byte, quiet time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.order, time.Since(s.orderAt)
}

// changedAt reads Bitstamp's own time from a frame with an order, or from a whole book. Zero: it has none.
func changedAt(said []byte) time.Time {
	var at struct {
		Micro string `json:"microtimestamp"`
		Data  struct {
			Micro string `json:"microtimestamp"`
		} `json:"data"`
	}
	_ = json.Unmarshal(said, &at)
	micro, err := strconv.ParseInt(at.Micro+at.Data.Micro, 10, 64)
	if err != nil {
		return time.Time{}
	}
	return time.UnixMicro(micro)
}
