// One connection to Polymarket's market channel: what it asks for, and what of the answer goes
// on the tape. poly.go has the map and the format.
//
// Seen on the real channel on 31 December 2026, and in no document: the first book comes as an
// array. `PONG`, `NO NEW ASSETS` (every asset of a command is sent already), `INVALID OPERATION`
// (also for a second first command) and `INVALID MESSAGE` come as plain text, and the connection
// stays open after each. `unsubscribe` has no answer. An unknown asset is answered with `[]`.
// `new_market` comes for every market that Polymarket makes, whatever was asked for.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"net/http"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

const (
	polyURL = "wss://ws-subscriptions-clob.polymarket.com/ws/market"
	// Polymarket's documents ask for the text PING every 10 seconds.
	polyPing = 10 * time.Second
	// Assets in one command. An id has up to 78 digits, so a command stays under 20 kB.
	polyBatch = 200
	polyDial  = 15 * time.Second
)

// polyCommand is what the channel takes. The first one of a connection has `type`, the later ones `operation`.
type polyCommand struct {
	Assets    []string `json:"assets_ids"`
	Type      string   `json:"type,omitempty"`
	Operation string   `json:"operation,omitempty"`
	// Without it Polymarket sends no best_bid_ask, new_market or market_resolved.
	Custom bool `json:"custom_feature_enabled,omitempty"`
}

type polyLine struct {
	name, url string
	frames    chan frame
	stats     lineStats
	// What Polymarket refused last. Empty: it is well.
	refusal atomic.Value
	// Events about markets without a twin, which were left out.
	skipped atomic.Int64
	// How long without a word, PONG included, until the connection counts as broken.
	silence time.Duration
	pause   time.Duration
	ping    time.Duration
	// How long a new connection must hold before it counts as good.
	settling time.Duration
	// How long until every book is asked for in full again.
	untilWhole func() time.Duration
	// Called with the condition of a followed market that Polymarket says is resolved. May be nil.
	over func(condition string)

	mu sync.Mutex
	// Asset to condition: what this connection has to send.
	want map[string]string
	// How many wanted assets each condition has.
	markets map[string]int
	// Holds one token while `want` has changed.
	wake chan struct{}
}

func newPolyLine(name, url string) *polyLine {
	l := &polyLine{name: name, url: url, frames: make(chan frame, queueLength), silence: silence, pause: time.Second,
		ping: polyPing, settling: 5 * time.Second, want: map[string]string{}, markets: map[string]int{}, wake: make(chan struct{}, 1)}
	l.untilWhole = func() time.Duration {
		now := time.Now()
		return now.Truncate(time.Hour).Add(time.Hour).Sub(now)
	}
	l.refusal.Store("")
	return l
}

// changed tells the connection that `want` is another one now. Call it with the lock held.
func (l *polyLine) changed(before int) {
	if len(l.want) == before {
		return
	}
	l.stats.want.Store(int64(len(l.want)))
	select {
	case l.wake <- struct{}{}:
	default:
	}
}

func (l *polyLine) follow(condition string, assets []string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	before := len(l.want)
	for _, asset := range assets {
		if _, known := l.want[asset]; !known {
			l.want[asset] = condition
			l.markets[condition]++
		}
	}
	l.changed(before)
}

// forget gives up the named assets of a market, or all of them when none is named.
func (l *polyLine) forget(condition string, assets ...string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	before := len(l.want)
	for asset, of := range l.want {
		if of == condition && (len(assets) == 0 || slices.Contains(assets, asset)) {
			delete(l.want, asset)
			if l.markets[condition]--; l.markets[condition] == 0 {
				delete(l.markets, condition)
			}
		}
	}
	l.changed(before)
}

func (l *polyLine) size() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.want)
}

func (l *polyLine) owns(condition string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.markets[condition] > 0
}

func (l *polyLine) note(event string, fields map[string]any) {
	l.frames <- note(time.Now(), event, fields)
}

func (l *polyLine) run(ctx context.Context) {
	for failures := 1; l.hasWork(ctx); failures++ {
		began := time.Now()
		err := l.connect(ctx)
		l.stats.connected.Store(false)
		if ctx.Err() != nil {
			break
		}
		l.stats.breaks.Add(1)
		if time.Since(began) > time.Minute {
			failures = 1
		}
		wait := waitAfter(failures, l.pause, rand.Float64())
		l.note("disconnected", map[string]any{"why": fmt.Sprint(err), "again_after_ms": wait.Milliseconds()})
		sleep(ctx, wait)
	}
	l.note("stopped", nil)
	close(l.frames)
}

// hasWork waits until there is something to ask for: Polymarket takes no first command without an asset.
func (l *polyLine) hasWork(ctx context.Context) bool {
	for ctx.Err() == nil {
		if l.size() > 0 {
			return true
		}
		select {
		case <-ctx.Done():
		case <-l.wake:
		}
	}
	return false
}

func (l *polyLine) connect(parent context.Context) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	dialCtx, dialed := context.WithTimeout(ctx, polyDial)
	defer dialed()
	conn, _, err := websocket.Dial(dialCtx, l.url, &websocket.DialOptions{CompressionMode: websocket.CompressionDisabled, HTTPClient: &http.Client{}})
	if err != nil {
		return err
	}
	// The goroutine of this connection ends before the next one starts, and before the frames are closed.
	var workers sync.WaitGroup
	defer func() {
		cancel()
		conn.CloseNow()
		workers.Wait()
	}()
	conn.SetReadLimit(64 << 20)
	began := time.Now()
	l.note("connected", nil)
	workers.Go(func() { l.speak(ctx, conn) })
	for {
		readCtx, read := context.WithTimeout(ctx, l.silence)
		_, data, err := conn.Read(readCtx)
		read()
		at := time.Now().UnixNano()
		if err != nil {
			return err
		}
		l.stats.heard.Store(at)
		keep, ended, refusal := l.sift(data)
		if keep != nil {
			l.frames <- frame{at, keep}
			l.stats.frames.Add(1)
			l.stats.bytes.Add(int64(len(keep)))
		}
		if refusal != "" {
			l.refusal.Store(refusal)
			l.stats.refused.Add(1)
			l.note("refused", map[string]any{"why": refusal})
			// What was asked for may not be sent now. A new connection asks for all of it again.
			return errors.New(refusal)
		}
		for _, condition := range ended {
			if l.over != nil {
				l.over(condition)
			}
		}
		// A refusal comes within a second. Until then nothing says that this connection is good.
		if at-began.UnixNano() >= int64(l.settling) {
			l.refusal.Store("")
			l.stats.connected.Store(true)
		}
	}
}

// speak sends every command of one connection: what is wanted, the PINGs, and every full hour all of it anew.
func (l *polyLine) speak(ctx context.Context, conn *websocket.Conn) {
	send := func(text []byte) bool {
		if err := conn.Write(ctx, websocket.MessageText, text); err != nil {
			// The reader then ends the connection.
			conn.CloseNow()
			return false
		}
		return true
	}
	have := map[string]bool{}
	first := true
	// The note goes on the tape before the command leaves, so the answer stands behind it.
	command := func(operation string, assets []string) bool {
		c := polyCommand{Assets: assets, Operation: operation, Custom: operation == "subscribe"}
		if operation == "subscribe" && first {
			c.Operation, c.Type, first = "", "market", false
		}
		text, err := json.Marshal(c)
		if err != nil {
			return false
		}
		l.note(operation, map[string]any{"assets": assets})
		for _, asset := range assets {
			if operation == "subscribe" {
				have[asset] = true
			} else {
				delete(have, asset)
			}
		}
		l.stats.have.Store(int64(len(have)))
		return send(text)
	}
	// update makes `have` what is wanted. whole: every book is asked for again too. Polymarket
	// sends a book only for an asset that it does not send yet, so each batch is given up first.
	update := func(whole bool) bool {
		add, drop, again := l.changes(have)
		for batch := range slices.Chunk(drop, polyBatch) {
			if !command("unsubscribe", batch) {
				return false
			}
		}
		if whole {
			for batch := range slices.Chunk(again, polyBatch) {
				if !command("unsubscribe", batch) || !command("subscribe", batch) {
					return false
				}
			}
		}
		for batch := range slices.Chunk(add, polyBatch) {
			if !command("subscribe", batch) {
				return false
			}
		}
		return true
	}
	if !update(false) {
		return
	}
	ping := time.NewTicker(l.ping)
	defer ping.Stop()
	hour := time.NewTimer(l.untilWhole())
	defer hour.Stop()
	for {
		ok := true
		select {
		case <-ctx.Done():
			return
		case <-l.wake:
			ok = update(false)
		case <-ping.C:
			ok = send([]byte("PING"))
		case <-hour.C:
			ok = update(true)
			hour.Reset(l.untilWhole())
		}
		if !ok {
			return
		}
	}
}

// changes is what to ask for, what to give up, and what is sent and stays wanted, each sorted.
func (l *polyLine) changes(have map[string]bool) (add, drop, again []string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for asset := range l.want {
		if !have[asset] {
			add = append(add, asset)
		}
	}
	for asset := range have {
		if _, wanted := l.want[asset]; wanted {
			again = append(again, asset)
		} else {
			drop = append(drop, asset)
		}
	}
	slices.Sort(add)
	slices.Sort(drop)
	slices.Sort(again)
	return add, drop, again
}

var polyLife = [][]byte{[]byte(`"new_market"`), []byte(`"market_resolved"`)}

// sift decides what of one message goes on the tape. keep is nil for none of it. ended: followed
// markets that it says are resolved. refusal: Polymarket did not take a command.
//
// Polymarket sends `new_market` and `market_resolved` for every market. The owner records
// only markets with a twin on Kalshi (decision 3 of 31 December 2026), so those of other
// markets are left out and counted, and everything else stays as it came.
func (l *polyLine) sift(data []byte) (keep []byte, ended []string, refusal string) {
	text := bytes.TrimSpace(data)
	if len(text) == 0 || text[0] != '{' && text[0] != '[' {
		switch string(text) {
		case "PONG":
			return nil, nil, ""
		case "NO NEW ASSETS":
			return note(time.Now(), "answer", map[string]any{"text": string(text)}).data, nil, ""
		}
		return nil, nil, string(text[:min(len(text), 200)])
	}
	if !bytes.Contains(data, polyLife[0]) && !bytes.Contains(data, polyLife[1]) {
		return data, nil, ""
	}
	ours := func(one []byte) bool {
		var head struct {
			Type   string `json:"event_type"`
			Market string `json:"market"`
		}
		// What cannot be read is kept: the tape drops nothing that it does not know.
		if json.Unmarshal(one, &head) != nil || head.Type != "new_market" && head.Type != "market_resolved" {
			return true
		}
		if !l.owns(head.Market) {
			l.skipped.Add(1)
			return false
		}
		if head.Type == "market_resolved" {
			ended = append(ended, head.Market)
		}
		return true
	}
	if text[0] == '{' {
		if ours(data) {
			return data, ended, ""
		}
		return nil, nil, ""
	}
	var all []json.RawMessage
	if json.Unmarshal(data, &all) != nil {
		return data, nil, ""
	}
	kept := all[:0:0]
	for _, one := range all {
		if ours(one) {
			kept = append(kept, one)
		}
	}
	switch len(kept) {
	case len(all):
		return data, ended, ""
	case 0:
		return nil, nil, ""
	}
	// Each event that stays is unchanged. Only the array around them is new.
	keep = []byte{'['}
	for i, one := range kept {
		if i > 0 {
			keep = append(keep, ',')
		}
		keep = append(keep, one...)
	}
	return append(keep, ']'), ended, ""
}

// oneLine gives a message as one line of the tape: a line break inside it would end the line,
// and the rest would stand there without a time of receipt. A break between two fields of JSON
// is taken out, which changes no value. ok is false when a break stays, in a text that is no JSON.
func oneLine(data []byte) (line []byte, ok bool) {
	if !bytes.ContainsAny(data, "\n\r") {
		return data, true
	}
	var tight bytes.Buffer
	if json.Compact(&tight, data) != nil || bytes.ContainsAny(tight.Bytes(), "\n\r") {
		return nil, false
	}
	return tight.Bytes(), true
}
