// What one connection wants from Kalshi, what Kalshi confirmed, and whether anything
// went missing. No I/O and no clock, so tests drive it directly.
package main

import (
	"hash/fnv"
	"sort"
)

// envelope is the part of a frame that every message shares.
type envelope struct {
	Type string `json:"type"`
	ID   int64  `json:"id"`
	SID  int64  `json:"sid"`
	Seq  int64  `json:"seq"`
	Sent int64  `json:"sending_ts_ms"`
	Msg  struct {
		Channel string `json:"channel"`
		SID     int64  `json:"sid"`
		Code    int    `json:"code"`
		Text    string `json:"msg"`
		Ticker  string `json:"market_ticker"`
		Event   string `json:"event_type"`
	} `json:"msg"`
}

// shardOf keeps a market on the same connection for good.
func shardOf(ticker string, shards int) int {
	h := fnv.New32a()
	h.Write([]byte(ticker))
	return int(h.Sum32() % uint32(shards))
}

// sequences finds holes. Numbers count per subscription (`sid`).
type sequences map[int64]int64

// see returns how many messages are missing before this one. A repeat is no hole.
func (s sequences) see(sid, seq int64) int64 {
	if sid == 0 || seq == 0 {
		return 0
	}
	last, known := s[sid]
	if known && seq <= last {
		return 0
	}
	s[sid] = seq
	if !known {
		return 0
	}
	return seq - last - 1
}

// books is the set of markets of one connection.
type books struct {
	want map[string]struct{}
	have map[string]struct{}
	// Markets that Kalshi turned down on their own. Tried again after a reconnect.
	refused map[string]struct{}
}

func newBooks() *books {
	return &books{want: map[string]struct{}{}, have: map[string]struct{}{}, refused: map[string]struct{}{}}
}

func (b *books) add(ticker string) { b.want[ticker] = struct{}{} }

func (b *books) drop(ticker string) {
	delete(b.want, ticker)
	delete(b.have, ticker)
	delete(b.refused, ticker)
}

func (b *books) disconnected() {
	b.have = map[string]struct{}{}
	b.refused = map[string]struct{}{}
}

// missing is the next batch to ask for, at most `limit`.
func (b *books) missing(limit int) []string {
	batch := make([]string, 0, min(limit, len(b.want)))
	for ticker := range b.want {
		if len(batch) == limit {
			break
		}
		_, have := b.have[ticker]
		_, refused := b.refused[ticker]
		if !have && !refused {
			batch = append(batch, ticker)
		}
	}
	return batch
}

func (b *books) confirmed(batch []string) {
	for _, ticker := range batch {
		// It can have ended while the command was on its way.
		if _, want := b.want[ticker]; want {
			b.have[ticker] = struct{}{}
		}
	}
}

func (b *books) held() []string {
	all := make([]string, 0, len(b.have))
	for ticker := range b.have {
		all = append(all, ticker)
	}
	sort.Strings(all)
	return all
}
