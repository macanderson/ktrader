// What one connection wants from Kalshi, what Kalshi confirmed, and whether anything
// went missing. No I/O and no clock, so tests drive it directly.
package main

import (
	"hash/fnv"
	"maps"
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
	// Wanted, not confirmed and not turned down. Kept up to date with every change: to find
	// them by a walk over `want` holds the lock so long that the news of combos comes late.
	todo map[string]struct{}
	// Markets that Kalshi turned down on their own. Tried again after a reconnect, when the
	// list of open markets has them, and when the news says `created` or `activated`.
	refused map[string]struct{}
	// Markets that the news named since they were last asked for. A refusal that is still
	// on its way is older than that news.
	revived map[string]struct{}
	// Markets that ended and are still part of the subscription.
	ended map[string]struct{}
}

func newBooks() *books {
	return &books{want: map[string]struct{}{}, have: map[string]struct{}{}, todo: map[string]struct{}{},
		refused: map[string]struct{}{},
		revived: map[string]struct{}{}, ended: map[string]struct{}{}}
}

func (b *books) add(ticker string) {
	b.want[ticker] = struct{}{}
	delete(b.ended, ticker)
	b.note(ticker)
}

// note brings `todo` up to date after a change of this market.
func (b *books) note(ticker string) {
	if b.isMissing(ticker) {
		b.todo[ticker] = struct{}{}
	} else {
		delete(b.todo, ticker)
	}
}

func (b *books) drop(ticker string) {
	if _, have := b.have[ticker]; have {
		b.ended[ticker] = struct{}{}
	}
	delete(b.want, ticker)
	delete(b.have, ticker)
	delete(b.refused, ticker)
	delete(b.revived, ticker)
	b.note(ticker)
}

func (b *books) refuse(ticker string) {
	_, want := b.want[ticker]
	if _, revived := b.revived[ticker]; want && !revived {
		b.refused[ticker] = struct{}{}
		b.note(ticker)
	}
}

// reopen asks once more for a market that was turned down. No `revived` entry: the list calls
// this for every open market there is.
func (b *books) reopen(ticker string) {
	b.add(ticker)
	delete(b.refused, ticker)
	b.note(ticker)
}

func (b *books) retry(ticker string) {
	delete(b.refused, ticker)
	b.revived[ticker] = struct{}{}
	b.note(ticker)
}

// sent notes that these markets are being asked for now.
func (b *books) sent(batch []string) {
	for _, ticker := range batch {
		delete(b.revived, ticker)
	}
}

func (b *books) disconnected() {
	clear(b.have)
	clear(b.refused)
	clear(b.revived)
	clear(b.ended)
	b.todo = maps.Clone(b.want)
}

func (b *books) isMissing(ticker string) bool {
	_, want := b.want[ticker]
	_, have := b.have[ticker]
	_, refused := b.refused[ticker]
	return want && !have && !refused
}

// missing is the next batch to ask for, at most `limit`.
func (b *books) missing(limit int) []string {
	batch := make([]string, 0, min(limit, len(b.todo)))
	for ticker := range b.todo {
		if len(batch) == limit {
			break
		}
		batch = append(batch, ticker)
	}
	return batch
}

// stillMissing keeps the tickers of an earlier batch that are still to be asked for.
func (b *books) stillMissing(tickers []string) []string {
	return keepIf(tickers, b.isMissing)
}

// subscribed keeps the tickers that are part of the subscription.
func (b *books) subscribed(tickers []string) []string {
	return keepIf(tickers, func(ticker string) bool {
		_, have := b.have[ticker]
		return have
	})
}

func keepIf(tickers []string, keep func(string) bool) []string {
	kept := make([]string, 0, len(tickers))
	for _, ticker := range tickers {
		if keep(ticker) {
			kept = append(kept, ticker)
		}
	}
	return kept
}

func (b *books) confirmed(batch []string) {
	for _, ticker := range batch {
		// It can have ended while the command was on its way.
		if _, want := b.want[ticker]; want {
			b.have[ticker] = struct{}{}
		} else {
			b.ended[ticker] = struct{}{}
		}
		b.note(ticker)
	}
}

// takeEnded hands over at most `limit` ended markets, to be unsubscribed.
func (b *books) takeEnded(limit int) []string {
	batch := make([]string, 0, min(limit, len(b.ended)))
	for ticker := range b.ended {
		if len(batch) == limit {
			break
		}
		batch = append(batch, ticker)
		delete(b.ended, ticker)
	}
	return batch
}

func (b *books) putBackEnded(batch []string) {
	for _, ticker := range batch {
		if _, want := b.want[ticker]; !want {
			b.ended[ticker] = struct{}{}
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
