// One connection to Polymarket's market channel: what it asks for, and what of the answer goes
// on the tape. poly.go has the map and the format.
//
// Seen on the real channel on 31 December 2026, and in no document: the first book comes as an
// array. `PONG`, `NO NEW ASSETS` (every asset of a command is sent already), `INVALID OPERATION`
// (also for a second first command) and `INVALID MESSAGE` come as plain text, and the connection
// stays open after each. `unsubscribe` has no answer. An unknown asset is answered with `[]`.
// `new_market` comes for every market that Polymarket makes, whatever was asked for.
//
// Map: polyLine and what it wants. run, connect, speak: the connection that records. books,
// wholeBooks, fetchBooks: the whole books of each full hour, over a second connection. sift:
// what of a message goes on the tape. oneLine, plain: the forms of a line.
package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/coder/websocket"
)

const (
	polyURL = "wss://ws-subscriptions-clob.polymarket.com/ws/market"
	// Polymarket's documents ask for the text PING every 10 seconds.
	polyPing = 10 * time.Second
	// Assets in one command. An id has up to 78 digits, so a command stays under 20 kB.
	polyBatch = 200
	polyDial  = 15 * time.Second
	// How often the whole books of one full hour are asked for without an error, until each came.
	polyWholeTries = 3
	// How long the health page shows a plain text of Polymarket that nobody knows.
	polyUnknownShown = 10 * time.Minute
	// How much of a refusal or an unknown answer the health page shows. The tape has all of it.
	polyShown = 200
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
	client    *http.Client
	frames    chan frame
	stats     lineStats
	// What Polymarket refused last. Empty: it is well.
	refusal atomic.Value
	// Events about markets without a twin, which were left out.
	skipped atomic.Int64
	// Plain texts that are no known answer and no refusal, the last one, and when it came in ns.
	answers   atomic.Int64
	unknown   atomic.Value
	unknownAt atomic.Int64

	// The stream of the whole books of each full hour, and its frames (books).
	wholeName string
	whole     chan frame
	// How long the second connection waits for the books it asked for, and how long after the
	// full hour a connection that fails is still tried again.
	wholeWait, wholeWithin time.Duration
	// Of the last full hour: assets asked for, books that came, and why none came. Empty: it is well.
	wholeAsked, wholeCame atomic.Int64
	wholeProblem          atomic.Value
	// How long without a word, PONG included, until the connection counts as broken.
	silence time.Duration
	pause   time.Duration
	ping    time.Duration
	// How long a new connection must hold before it counts as good.
	settling time.Duration
	// How long until the next full hour, when every book is asked for in full.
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
	l := &polyLine{name: name, url: url, client: &http.Client{}, frames: make(chan frame, queueLength), silence: silence, pause: time.Second,
		ping: polyPing, settling: 5 * time.Second, want: map[string]string{}, markets: map[string]int{}, wake: make(chan struct{}, 1),
		wholeName: strings.Replace(name, "poly-", "poly-whole-", 1), whole: make(chan frame, queueLength), wholeWait: 10 * time.Second, wholeWithin: 30 * time.Minute}
	l.untilWhole = func() time.Duration {
		now := time.Now()
		return now.Truncate(time.Hour).Add(time.Hour).Sub(now)
	}
	l.refusal.Store("")
	l.unknown.Store("")
	l.wholeProblem.Store("")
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
	// It ends before its frames are closed.
	var hours sync.WaitGroup
	hours.Go(func() { l.books(ctx) })
	defer func() {
		hours.Wait()
		l.whole <- note(time.Now(), "stopped", nil)
		close(l.whole)
	}()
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
	conn, _, err := websocket.Dial(dialCtx, l.url, &websocket.DialOptions{CompressionMode: websocket.CompressionDisabled, HTTPClient: l.client})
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
			short := refusal[:min(len(refusal), polyShown)]
			l.refusal.Store(short)
			l.stats.refused.Add(1)
			l.note("refused", map[string]any{"why": refusal})
			// What was asked for may not be sent now. A new connection asks for all of it again.
			return errors.New(short)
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

// speak sends every command of one connection: what is wanted, and the PINGs. An asset that is
// wanted is never given up: what Polymarket has for it in such a gap would be sent to nobody,
// and a trade in it is in no book (books has the full hour).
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
	// update makes `have` what is wanted.
	update := func() bool {
		add, drop := l.changes(have)
		for batch := range slices.Chunk(drop, polyBatch) {
			if !command("unsubscribe", batch) {
				return false
			}
		}
		for batch := range slices.Chunk(add, polyBatch) {
			if !command("subscribe", batch) {
				return false
			}
		}
		return true
	}
	if !update() {
		return
	}
	ping := time.NewTicker(l.ping)
	defer ping.Stop()
	for {
		ok := true
		select {
		case <-ctx.Done():
			return
		case <-l.wake:
			ok = update()
		case <-ping.C:
			ok = send([]byte("PING"))
		}
		if !ok {
			return
		}
	}
}

// changes is what to ask for and what to give up, each sorted.
func (l *polyLine) changes(have map[string]bool) (add, drop []string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for asset := range l.want {
		if !have[asset] {
			add = append(add, asset)
		}
	}
	for asset := range have {
		if _, wanted := l.want[asset]; !wanted {
			drop = append(drop, asset)
		}
	}
	slices.Sort(add)
	slices.Sort(drop)
	return add, drop
}

// books gets the whole book of every wanted asset at each full hour, so that an hour can be read alone.
func (l *polyLine) books(ctx context.Context) {
	for sleep(ctx, l.untilWhole()) {
		l.wholeBooks(ctx)
	}
}

// wholeBooks asks for the book of every wanted asset over a second connection, and puts what
// comes on the stream `wholeName`. Polymarket sends a book only for an asset that it does not
// send yet on that connection, and the connection that records must not give one up (speak).
// A book that did not come is asked for again, polyWholeTries times in all: a market that is
// over has no book. A connection that fails or is refused is tried again for wholeWithin, and
// the health page says so meanwhile. Then the note `whole` says what was asked for and what came.
func (l *polyLine) wholeBooks(ctx context.Context) {
	l.mu.Lock()
	left := make([]string, 0, len(l.want))
	for asset := range l.want {
		left = append(left, asset)
	}
	l.mu.Unlock()
	if len(left) == 0 {
		return
	}
	slices.Sort(left)
	asked, began := len(left), time.Now()
	why := ""
	for failures, silent := 0, 0; silent < polyWholeTries; {
		came, err := l.fetchBooks(ctx, left)
		if ctx.Err() != nil {
			return
		}
		left = slices.DeleteFunc(left, func(asset string) bool { return came[asset] })
		if len(left) == 0 {
			why = ""
			break
		}
		wait := time.Duration(0)
		if err == nil {
			why, failures = "", 0
			if silent++; silent < polyWholeTries {
				wait = waitAfter(silent, l.pause, rand.Float64())
			}
		} else {
			failures++
			wait = waitAfter(failures, l.pause, rand.Float64())
			why = err.Error()
			why = why[:min(len(why), polyShown)]
			l.whole <- note(time.Now(), "no books", map[string]any{"why": err.Error(), "again_after_ms": wait.Milliseconds()})
			if time.Since(began)+wait > l.wholeWithin {
				break
			}
		}
		l.wholeProblem.Store(why)
		if !sleep(ctx, wait) {
			return
		}
	}
	l.wholeAsked.Store(int64(asked))
	l.wholeCame.Store(int64(asked - len(left)))
	l.wholeProblem.Store(why)
	l.whole <- note(time.Now(), "whole", map[string]any{"assets": asked, "books": asked - len(left), "missing": left, "ms": time.Since(began).Milliseconds()})
}

// fetchBooks opens a connection, asks for `assets`, and keeps what comes until each has its book
// or wholeWait is over. came: the assets whose book came. Silence is no error: the caller counts.
func (l *polyLine) fetchBooks(parent context.Context, assets []string) (came map[string]bool, err error) {
	came = map[string]bool{}
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	dialCtx, dialed := context.WithTimeout(ctx, polyDial)
	defer dialed()
	conn, _, err := websocket.Dial(dialCtx, l.url, &websocket.DialOptions{CompressionMode: websocket.CompressionDisabled, HTTPClient: l.client})
	if err != nil {
		return came, err
	}
	defer conn.CloseNow()
	conn.SetReadLimit(64 << 20)
	// No `custom_feature_enabled`: the connection that records has those events already.
	first := true
	for batch := range slices.Chunk(assets, polyBatch) {
		c := polyCommand{Assets: batch, Operation: "subscribe"}
		if first {
			c, first = polyCommand{Assets: batch, Type: "market"}, false
		}
		text, err := json.Marshal(c)
		if err != nil {
			return came, err
		}
		l.whole <- note(time.Now(), "subscribe", map[string]any{"assets": batch})
		if err := conn.Write(ctx, websocket.MessageText, text); err != nil {
			return came, err
		}
	}
	readCtx, read := context.WithTimeout(ctx, l.wholeWait)
	defer read()
	for waiting := len(assets); waiting > 0; {
		_, data, err := conn.Read(readCtx)
		at := time.Now().UnixNano()
		if err != nil {
			if parent.Err() == nil && errors.Is(readCtx.Err(), context.DeadlineExceeded) {
				return came, nil
			}
			return came, err
		}
		keep, _, refusal := l.sift(data)
		if keep != nil {
			l.whole <- frame{at, keep}
			for _, asset := range booksIn(keep) {
				if !came[asset] && slices.Contains(assets, asset) {
					came[asset] = true
					waiting--
				}
			}
		}
		if refusal != "" {
			l.whole <- note(time.Now(), "refused", map[string]any{"why": refusal})
			return came, errors.New(refusal)
		}
	}
	return came, nil
}

// booksIn gives the assets whose `book` is in one message: an event, or an array of events.
func booksIn(data []byte) (assets []string) {
	type head struct {
		Type  string `json:"event_type"`
		Asset string `json:"asset_id"`
	}
	var many []head
	if json.Unmarshal(data, &many) != nil {
		var one head
		if json.Unmarshal(data, &one) != nil {
			return nil
		}
		many = []head{one}
	}
	for _, event := range many {
		if event.Type == "book" && event.Asset != "" {
			assets = append(assets, event.Asset)
		}
	}
	return assets
}

var polyLife = [][]byte{[]byte(`"new_market"`), []byte(`"market_resolved"`)}

// sift decides what of one message goes on the tape. keep is nil for none of it. ended: followed
// markets that it says are resolved. refusal: Polymarket did not take a command, in its whole text.
//
// Polymarket sends `new_market` and `market_resolved` for every market. The owner records
// only markets with a twin on Kalshi (decision 3 of 31 December 2026), so those of other
// markets are left out and counted, and everything else stays as it came.
//
// A plain text is `PONG` (left out), a refusal (it begins with `INVALID`), or an answer: that one
// is kept whole in a note, the empty one too, and ends no connection. One that nobody knows may
// be a refusal in new words, so it is counted and the health page shows it for polyUnknownShown.
func (l *polyLine) sift(data []byte) (keep []byte, ended []string, refusal string) {
	text := bytes.TrimSpace(data)
	if len(text) == 0 || text[0] != '{' && text[0] != '[' {
		switch {
		case string(text) == "PONG":
			return nil, nil, ""
		case bytes.HasPrefix(text, []byte("INVALID")):
			return nil, nil, string(text)
		case string(text) != "NO NEW ASSETS":
			l.answers.Add(1)
			l.unknown.Store(string(bytes.ToValidUTF8(text[:min(len(text), polyShown)], []byte("?"))))
			l.unknownAt.Store(time.Now().UnixNano())
		}
		return plain("answer", data), nil, ""
	}
	line, ok := oneLine(data)
	if !ok {
		return plain("unreadable", data), nil, ""
	}
	data = line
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

// plain is a note with a text of Polymarket that is no JSON, whole. Bytes that are no text
// stand in `base64` instead, so that nothing of them is changed.
func plain(event string, text []byte) []byte {
	if utf8.Valid(text) {
		return note(time.Now(), event, map[string]any{"text": string(text)}).data
	}
	return note(time.Now(), event, map[string]any{"base64": base64.StdEncoding.EncodeToString(text)}).data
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
