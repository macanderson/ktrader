// What Coinbase wants to hear, for `tape coins`: the whole book of a pair with every change of it, and every trade.
// Its public market data may be used (docs/adr/0013), for the owner alone and never shown to a customer.
//
// Two addresses. The Exchange has the coins against the dollar, and Advanced Trade the futures, such as
// BIP-20DEC30-CDE. Both send a heartbeat every second, and a new `snapshot` when a book is given up and asked for
// again (tried on 2 January 2027), which is how every hour can be read alone.
package main

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"
)

const (
	coinbaseURL       = "wss://ws-feed.exchange.coinbase.com"
	coinbaseFutureURL = "wss://advanced-trade-ws.coinbase.com"
)

var (
	coinbasePair   = regexp.MustCompile(`^[A-Z0-9]+-[A-Z0-9]+$`)
	coinbaseFuture = regexp.MustCompile(`^[A-Z0-9]+-[A-Z0-9]+-CDE$`)
)

func coinbaseName(product string) string { return "coinbase-" + strings.TrimSuffix(product, "-USD") }

func newCoinbase(product, url string) *source {
	s := newSource(coinbaseName(product), url)
	s.pairs = fixed(product)
	// For a future that it does not know, Coinbase refuses nothing and goes on with its heartbeat.
<<<<<<< HEAD
	s.owed, s.owedWithin = `"snapshot"`, 30*time.Second
=======
	s.owed, s.owedWithin = []string{`"snapshot"`}, 30*time.Second
>>>>>>> pr/576
	return s
}

// coinbaseSource: `level2_batch` has every price of the book, not the best 50 alone. Changes come 20 times a second.
func coinbaseSource(product string) *source {
	s := newCoinbase(product, coinbaseURL)
	say := func(kind string, pairs []string, channels ...string) string {
		text, _ := json.Marshal(map[string]any{"type": kind, "product_ids": pairs, "channels": channels})
		return string(text)
	}
	s.subscribe = func(pairs []string) []string {
		return []string{say("subscribe", pairs, "level2_batch", "matches", "heartbeat")}
	}
	s.again = func(_, _, wanted []string) []string {
		return []string{say("unsubscribe", wanted, "level2_batch"), say("subscribe", wanted, "level2_batch")}
	}
	return s
}

func coinbaseFutureSource(product string) *source {
	s := newCoinbase(product, coinbaseFutureURL)
<<<<<<< HEAD
=======
	// The trades begin with a `snapshot` too, of the last ones.
	s.owed = append(s.owed, `"l2_data"`)
>>>>>>> pr/576
	say := func(kind, channel string, pairs []string) string {
		products, _ := json.Marshal(pairs)
		return fmt.Sprintf(`{"type":%q,"product_ids":%s,"channel":%q}`, kind, products, channel)
	}
	s.subscribe = func(pairs []string) []string {
		return []string{say("subscribe", "level2", pairs), say("subscribe", "market_trades", pairs), `{"type":"subscribe","channel":"heartbeats"}`}
	}
	s.again = func(_, _, wanted []string) []string {
		return []string{say("unsubscribe", "level2", wanted), say("subscribe", "level2", wanted)}
	}
	return s
}
