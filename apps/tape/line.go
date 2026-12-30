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
	// Kalshi's error codes that ask for the same command again.
	tookTooLong = 18
	tooFast     = 27
)

type line struct {
	name  string
	creds credentials
	url   string
	// The wait between two order book commands.
	spacing time.Duration
	// Subscribed as they are, once per connection. Without one this line carries order books.
	channels []map[string]any
	// Called with every message of a market's life. May be nil.
	onLife func(envelope)

	frames chan frame
	stats  lineStats

	// The id of the command that waits for its answer. 0 when none does.
	awaiting atomic.Int64

	mu    sync.Mutex
	books *books
	// Books to ask for in full again.
	stale []string
	// Requests for full books that Kalshi has not answered, by command id.
	asked map[int64][]string
}

type lineStats struct {
	connected                             atomic.Bool
	want, have, refused, channelsRefused  atomic.Int64
	frames, bytes, missed, breaks, lagSum atomic.Int64
	lagMax, lagCount, heard, full         atomic.Int64
}

func newLine(name string, creds credentials) *line {
	return &line{name: name, creds: creds, url: socketURL, spacing: commandSpacing,
		frames: make(chan frame, queueLength), books: newBooks(), asked: map[int64][]string{}}
}

func (l *line) follow(tickers ...string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, ticker := range tickers {
		l.books.add(ticker)
	}
}

// revive follows a market that the news says is new or trades again. Kalshi may have
// turned it down before it opened, so it is asked for once more.
func (l *line) revive(ticker string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.books.add(ticker)
	l.books.retry(ticker)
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
	conn, _, err := websocket.Dial(dialCtx, l.url, &websocket.DialOptions{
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
	// The goroutines of this connection end before the next one starts, and before the
	// frames are closed: they write notes and change the set of books.
	var workers sync.WaitGroup
	defer func() {
		cancel()
		conn.CloseNow()
		workers.Wait()
	}()
	conn.SetReadLimit(256 << 20)

	l.mu.Lock()
	l.books.disconnected()
	l.stale = nil
	clear(l.asked)
	l.mu.Unlock()
	l.awaiting.Store(0)
	l.stats.channelsRefused.Store(0)
	l.note("connected", nil)
	l.stats.connected.Store(true)

	// One command waits at a time, so one place is enough and reading never stops here.
	answers := make(chan envelope, 1)
	failed := make(chan error, 2)
	workers.Go(func() { failed <- l.command(ctx, conn, answers) })
	workers.Go(func() {
		for sleep(ctx, time.Second) {
			if time.Since(time.Unix(0, heard.Load())) > silence {
				failed <- fmt.Errorf("silent for %s", silence)
				conn.CloseNow()
				return
			}
		}
	})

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
			if e.ID != 0 && l.awaiting.CompareAndSwap(e.ID, 0) {
				answers <- e
			} else if e.Type == "error" {
				l.askAgain(e.ID, e.Msg.Code)
			}
		case "orderbook_snapshot":
			if e.ID != 0 {
				l.mu.Lock()
				delete(l.asked, e.ID)
				l.mu.Unlock()
			}
		case "unsubscribed":
			return fmt.Errorf("kalshi unsubscribed %d", e.SID)
		case "market_lifecycle_v2", "multivariate_market_lifecycle", "cover_market_lifecycle":
			if l.onLife != nil {
				l.onLife(e)
			}
		}
	}
}

// askAgain puts back the books of a request that Kalshi could not take yet.
func (l *line) askAgain(id int64, code int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if code == tooFast || code == tookTooLong {
		l.stale = append(l.stale, l.asked[id]...)
	}
	delete(l.asked, id)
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

// commander sends the commands of one connection, one at a time.
type commander struct {
	l       *line
	ctx     context.Context
	conn    *websocket.Conn
	answers <-chan envelope
	id, sid int64
	// Halves of a batch that Kalshi turned down, to find the market that spoils it.
	suspects [][]string
}

func (c *commander) send(cmd string, params map[string]any) error {
	text, err := json.Marshal(map[string]any{"id": c.id, "cmd": cmd, "params": params})
	if err != nil {
		return err
	}
	return c.conn.Write(c.ctx, websocket.MessageText, text)
}

// ask sends a command and waits for its answer.
func (c *commander) ask(cmd string, params map[string]any) (envelope, error) {
	c.id++
	c.l.awaiting.Store(c.id)
	if err := c.send(cmd, params); err != nil {
		return envelope{}, err
	}
	late := time.NewTimer(answerWithin)
	defer late.Stop()
	select {
	case <-c.ctx.Done():
		return envelope{}, c.ctx.Err()
	case <-late.C:
		return envelope{}, fmt.Errorf("no answer to %s in %s", cmd, answerWithin)
	case e := <-c.answers:
		return e, nil
	}
}

func (c *commander) subscribeChannel(params map[string]any) error {
	for {
		e, err := c.ask("subscribe", params)
		if err != nil || e.Type != "error" {
			return err
		}
		if e.Msg.Code != tooFast {
			// One channel that this key may not read must not cost the others.
			c.l.stats.channelsRefused.Add(1)
			c.l.note("refused", map[string]any{"channels": params["channels"], "code": e.Msg.Code, "why": e.Msg.Text})
			return nil
		}
		if !sleep(c.ctx, time.Second) {
			return c.ctx.Err()
		}
	}
}

// add asks for the books of one batch of markets. false: there was nothing to ask for.
func (c *commander) add() (bool, error) {
	l := c.l
	var batch []string
	l.mu.Lock()
	for len(batch) == 0 && len(c.suspects) > 0 {
		last := len(c.suspects) - 1
		batch, c.suspects = l.books.stillMissing(c.suspects[last]), c.suspects[:last]
	}
	if len(batch) == 0 {
		batch = l.books.missing(batchSize)
	}
	l.books.sent(batch)
	l.mu.Unlock()
	if len(batch) == 0 {
		return false, nil
	}
	var e envelope
	var err error
	if c.sid == 0 {
		e, err = c.ask("subscribe", map[string]any{"channels": []string{"orderbook_delta"},
			"market_tickers": batch, "use_yes_price": true, "skip_ticker_ack": true})
	} else {
		e, err = c.ask("update_subscription", map[string]any{"sids": []int64{c.sid},
			"action": "add_markets", "market_tickers": batch})
	}
	switch {
	case err != nil:
		return true, err
	case e.Type != "error":
		if c.sid == 0 {
			// "subscribed" names it in the message, "ok" beside it.
			c.sid = max(e.Msg.SID, e.SID)
		}
		l.mu.Lock()
		l.books.confirmed(batch)
		l.mu.Unlock()
	case e.Msg.Code == tooFast || e.Msg.Code == tookTooLong:
		c.suspects = append(c.suspects, batch)
		sleep(c.ctx, time.Second)
	case len(batch) > 1:
		// One bad market spoils its batch: halve until it stands alone.
		half := len(batch) / 2
		c.suspects = append(c.suspects, batch[half:], batch[:half])
	default:
		l.note("refused", map[string]any{"market": batch[0], "code": e.Msg.Code, "why": e.Msg.Text})
		l.mu.Lock()
		l.books.refuse(batch[0])
		l.mu.Unlock()
	}
	return true, nil
}

// remove takes ended markets out of the subscription, which holds at most 500,000.
func (c *commander) remove() (bool, error) {
	l := c.l
	if c.sid == 0 {
		return false, nil
	}
	l.mu.Lock()
	// Kalshi may end a subscription that is left without a market.
	var batch []string
	if len(l.books.have) > 0 {
		batch = l.books.takeEnded(batchSize)
	}
	l.mu.Unlock()
	if len(batch) == 0 {
		return false, nil
	}
	e, err := c.ask("update_subscription", map[string]any{"sids": []int64{c.sid},
		"action": "delete_markets", "market_tickers": batch})
	if err != nil {
		return true, err
	}
	if e.Type == "error" {
		if e.Msg.Code == tooFast || e.Msg.Code == tookTooLong {
			l.mu.Lock()
			l.books.putBackEnded(batch)
			l.mu.Unlock()
		} else {
			l.note("refused", map[string]any{"action": "delete_markets", "code": e.Msg.Code, "why": e.Msg.Text})
		}
	}
	return true, nil
}

// snapshot asks for one batch of books in full. Kalshi answers with the books themselves,
// so there is nothing to wait for.
func (c *commander) snapshot() (bool, error) {
	l := c.l
	if c.sid == 0 {
		return false, nil
	}
	var batch []string
	l.mu.Lock()
	for len(batch) == 0 && len(l.stale) > 0 {
		n := min(batchSize, len(l.stale))
		batch = l.books.subscribed(l.stale[:n])
		l.stale = l.stale[n:]
	}
	if len(batch) > 0 {
		c.id++
		l.asked[c.id] = batch
	}
	l.mu.Unlock()
	if len(batch) == 0 {
		return false, nil
	}
	return true, c.send("update_subscription", map[string]any{
		"sids": []int64{c.sid}, "action": "get_snapshot", "market_tickers": batch})
}

// command subscribes and then keeps the books up to date. It returns only when the
// connection has to be made anew.
func (l *line) command(ctx context.Context, conn *websocket.Conn, answers <-chan envelope) (err error) {
	defer func() {
		if err != nil {
			conn.CloseNow()
		}
	}()
	c := &commander{l: l, ctx: ctx, conn: conn, answers: answers}
	for _, params := range l.channels {
		if err := c.subscribeChannel(params); err != nil {
			return err
		}
	}
	// The jobs take turns, so that a stream of new markets cannot hold back the others.
	jobs := []func() (bool, error){c.add, c.remove, c.snapshot}
	turn := 0
	for sleep(ctx, l.spacing) {
		l.mu.Lock()
		l.stats.want.Store(int64(len(l.books.want)))
		l.stats.have.Store(int64(len(l.books.have)))
		l.stats.refused.Store(int64(len(l.books.refused)))
		l.mu.Unlock()
		for i := range jobs {
			job := (turn + i) % len(jobs)
			did, err := jobs[job]()
			if err != nil {
				return err
			}
			if did {
				turn = job + 1
				break
			}
		}
	}
	return ctx.Err()
}
