// One connection to Kalshi, from dial to break, again and again. Every frame goes to the
// tape as it came, before anything looks into it.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

const (
	batchSize = 1000
	// Kalshi turns down order book commands that come too fast (code 27).
	commandSpacing = 250 * time.Millisecond
	answerWithin   = 20 * time.Second
	// Kalshi pings after 10 quiet seconds.
	silence = 25 * time.Second
	// Frames that wait for the disk. When it is full reading stops, and Kalshi hangs up after 15 s.
	queueLength = 1 << 16
	tooFast     = 27
)

type line struct {
	name  string
	creds credentials
	// Subscribed as they are, once per connection. Without one this line carries order books.
	channels []map[string]any
	// Called with every message of a market's life. May be nil.
	onLife func(envelope)

	frames chan frame
	stats  lineStats

	mu    sync.Mutex
	books *books
	// Books to ask for in full again.
	stale []string
}

type lineStats struct {
	connected                             atomic.Bool
	want, have, refused                   atomic.Int64
	frames, bytes, missed, breaks, lagSum atomic.Int64
	lagMax, lagCount, heard, full         atomic.Int64
}

func newLine(name string, creds credentials) *line {
	return &line{name: name, creds: creds, frames: make(chan frame, queueLength), books: newBooks()}
}

func (l *line) follow(tickers ...string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, ticker := range tickers {
		l.books.add(ticker)
	}
}

func (l *line) forget(ticker string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.books.drop(ticker)
}

// refresh asks for every book in full, so that each hour can be read without the one before.
func (l *line) refresh() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.stale = l.books.held()
}

func (l *line) note(event string, fields map[string]any) {
	l.frames <- note(time.Now(), event, fields)
}

func (l *line) run(ctx context.Context) {
	pause := time.Second
	for ctx.Err() == nil {
		began := time.Now()
		err := l.connect(ctx)
		l.stats.connected.Store(false)
		if ctx.Err() != nil {
			break
		}
		l.stats.breaks.Add(1)
		l.note("disconnected", map[string]any{"why": fmt.Sprint(err)})
		if time.Since(began) > time.Minute {
			pause = time.Second
		}
		// Not all lines at once: Kalshi also limits how fast connections are opened.
		sleep(ctx, pause+time.Duration(rand.Int64N(int64(pause))))
		pause = min(2*pause, 30*time.Second)
	}
	l.note("stopped", nil)
	close(l.frames)
}

func (l *line) connect(parent context.Context) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	headers, err := l.creds.headers(socketPath, time.Now())
	if err != nil {
		return err
	}
	var heard atomic.Int64
	heard.Store(time.Now().UnixNano())
	dialCtx, dialed := context.WithTimeout(ctx, 15*time.Second)
	defer dialed()
	conn, _, err := websocket.Dial(dialCtx, socketURL, &websocket.DialOptions{
		HTTPHeader:      headers,
		CompressionMode: websocket.CompressionDisabled,
		HTTPClient:      &http.Client{},
		OnPingReceived: func(context.Context, []byte) bool {
			heard.Store(time.Now().UnixNano())
			return true
		},
	})
	if err != nil {
		return err
	}
	defer conn.CloseNow()
	conn.SetReadLimit(256 << 20)

	l.mu.Lock()
	l.books.disconnected()
	l.stale = nil
	l.mu.Unlock()
	l.note("connected", nil)
	l.stats.connected.Store(true)

	answers := make(chan envelope, 64)
	failed := make(chan error, 2)
	go func() { failed <- l.command(ctx, conn, answers) }()
	go func() {
		for sleep(ctx, time.Second) {
			if time.Since(time.Unix(0, heard.Load())) > silence {
				failed <- fmt.Errorf("silent for %s", silence)
				conn.CloseNow()
				return
			}
		}
	}()

	seen := sequences{}
	for {
		_, data, err := conn.Read(ctx)
		at := time.Now().UnixNano()
		if err != nil {
			select {
			case first := <-failed:
				if first != nil {
					return first
				}
			default:
			}
			return err
		}
		heard.Store(at)
		l.keep(frame{at, data})
		var e envelope
		if err := json.Unmarshal(data, &e); err != nil {
			l.note("unreadable", map[string]any{"why": err.Error()})
			continue
		}
		l.measure(at, len(data), e.Sent)
		if missing := seen.see(e.SID, e.Seq); missing > 0 {
			l.stats.missed.Add(missing)
			l.note("gap", map[string]any{"sid": e.SID, "seq": e.Seq, "missing": missing})
			l.refresh()
		}
		switch e.Type {
		case "subscribed", "ok", "error":
			if e.Type == "error" && e.ID == 0 {
				return fmt.Errorf("kalshi ended a subscription: %d %s", e.Msg.Code, e.Msg.Text)
			}
			select {
			case answers <- e:
			case <-ctx.Done():
				return ctx.Err()
			}
		case "unsubscribed":
			return fmt.Errorf("kalshi unsubscribed %d", e.SID)
		case "market_lifecycle_v2", "multivariate_market_lifecycle":
			if l.onLife != nil {
				l.onLife(e)
			}
		}
	}
}

func (l *line) keep(f frame) {
	select {
	case l.frames <- f:
	default:
		l.stats.full.Add(1)
		l.frames <- f
	}
}

func (l *line) measure(at int64, size int, sent int64) {
	s := &l.stats
	s.frames.Add(1)
	s.bytes.Add(int64(size))
	s.heard.Store(at)
	if sent == 0 {
		return
	}
	lag := at/int64(time.Millisecond) - sent
	s.lagSum.Add(lag)
	s.lagCount.Add(1)
	if lag > s.lagMax.Load() {
		s.lagMax.Store(lag)
	}
}

// command sends one command at a time and waits for its answer. It returns only when the
// connection has to be made anew.
func (l *line) command(ctx context.Context, conn *websocket.Conn, answers <-chan envelope) (err error) {
	defer func() {
		if err != nil {
			conn.CloseNow()
		}
	}()
	var id int64
	ask := func(cmd string, params map[string]any) (envelope, error) {
		id++
		text, err := json.Marshal(map[string]any{"id": id, "cmd": cmd, "params": params})
		if err != nil {
			return envelope{}, err
		}
		if err := conn.Write(ctx, websocket.MessageText, text); err != nil {
			return envelope{}, err
		}
		late := time.NewTimer(answerWithin)
		defer late.Stop()
		for {
			select {
			case <-ctx.Done():
				return envelope{}, ctx.Err()
			case <-late.C:
				return envelope{}, fmt.Errorf("no answer to %s in %s", cmd, answerWithin)
			case e := <-answers:
				if e.ID == id {
					return e, nil
				}
			}
		}
	}

	for _, params := range l.channels {
		e, err := ask("subscribe", params)
		if err != nil {
			return err
		}
		if e.Type == "error" {
			// One channel that this key may not read must not cost the others.
			l.note("refused", map[string]any{"channels": params["channels"], "code": e.Msg.Code, "why": e.Msg.Text})
		}
	}

	var sid int64
	size := batchSize
	for sleep(ctx, commandSpacing) {
		l.mu.Lock()
		batch := l.books.missing(size)
		var stale []string
		if len(batch) == 0 {
			n := min(batchSize, len(l.stale))
			stale, l.stale = l.stale[:n], l.stale[n:]
		}
		l.stats.want.Store(int64(len(l.books.want)))
		l.stats.have.Store(int64(len(l.books.have)))
		l.stats.refused.Store(int64(len(l.books.refused)))
		l.mu.Unlock()

		if len(stale) > 0 {
			// Answered with the books themselves, which carry no id. Nothing to wait for.
			id++
			text, err := json.Marshal(map[string]any{"id": id, "cmd": "update_subscription", "params": map[string]any{
				"sids": []int64{sid}, "action": "get_snapshot", "market_tickers": stale}})
			if err != nil {
				return err
			}
			if err := conn.Write(ctx, websocket.MessageText, text); err != nil {
				return err
			}
			continue
		}
		if len(batch) == 0 {
			continue
		}
		var e envelope
		if sid == 0 {
			e, err = ask("subscribe", map[string]any{"channels": []string{"orderbook_delta"},
				"market_tickers": batch, "use_yes_price": true, "skip_ticker_ack": true})
		} else {
			e, err = ask("update_subscription", map[string]any{"sids": []int64{sid},
				"action": "add_markets", "market_tickers": batch})
		}
		if err != nil {
			return err
		}
		if e.Type != "error" {
			if e.Msg.SID != 0 {
				sid = e.Msg.SID
			}
			l.mu.Lock()
			l.books.confirmed(batch)
			l.mu.Unlock()
			size = min(size*2, batchSize)
			continue
		}
		if e.Msg.Code == tooFast {
			sleep(ctx, time.Second)
			continue
		}
		// One bad market spoils its batch: halve until it stands alone.
		if len(batch) > 1 {
			size = max(1, len(batch)/2)
			continue
		}
		l.note("refused", map[string]any{"market": batch[0], "code": e.Msg.Code, "why": e.Msg.Text})
		l.mu.Lock()
		l.books.refused[batch[0]] = struct{}{}
		l.mu.Unlock()
	}
	return ctx.Err()
}
