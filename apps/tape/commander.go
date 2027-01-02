// The commands of one connection: subscribe the channels, then add, remove and refresh
// books, one command at a time.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/coder/websocket"
)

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
		if e.Type != "error" || !passes(e.Msg.Code) {
			c.l.mu.Lock()
			c.l.patience.accepted()
			c.l.mu.Unlock()
		}
		return e, nil
	}
}

// wait is over when the next command may go out: after the usual time, and after the wait
// that a refusal asked for. false: the connection ended first.
func (c *commander) wait() bool {
	for left := c.l.spacing; left > 0; {
		if !sleep(c.ctx, left) {
			return false
		}
		c.l.mu.Lock()
		left = c.l.patience.left(time.Now())
		c.l.mu.Unlock()
	}
	return true
}

func (c *commander) subscribeChannel(params map[string]any) error {
	for {
		e, err := c.ask("subscribe", params)
		if err != nil || e.Type != "error" {
			return err
		}
		if !c.l.putOff(e, map[string]any{"channels": params["channels"]}) {
			// One channel that this key may not read must not cost the others.
			c.l.stats.channelsRefused.Add(1)
			return nil
		}
		if !c.wait() {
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
	default:
		next := l.heed(e, "add_markets", batch)
		c.suspects = append(c.suspects, next...)
		if len(next) == 0 {
			l.mu.Lock()
			l.books.refuse(batch[0])
			l.mu.Unlock()
		}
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
	if e.Type == "error" && l.putOff(e, map[string]any{"action": "delete_markets", "markets": len(batch)}) {
		l.mu.Lock()
		l.books.putBackEnded(batch)
		l.mu.Unlock()
	}
	return true, nil
}

// snapshot asks for one batch of books in full. Kalshi answers with the books themselves,
// so there is nothing to wait for. `askAgain` takes a refusal.
func (c *commander) snapshot() (bool, error) {
	l := c.l
	if c.sid == 0 {
		return false, nil
	}
	var batch []string
	l.mu.Lock()
	for len(batch) == 0 && len(l.stale) > 0 {
		last := len(l.stale) - 1
		batch, l.stale = l.books.subscribed(l.stale[last]), l.stale[:last]
	}
	if len(batch) > 0 {
		c.id++
		owed := make(map[string]struct{}, len(batch))
		for _, ticker := range batch {
			owed[ticker] = struct{}{}
		}
		l.asked[c.id] = owed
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
	for c.wait() {
		l.mu.Lock()
		l.stats.want.Store(int64(len(l.books.want)))
		l.stats.have.Store(int64(len(l.books.have)))
		l.stats.refused.Store(int64(len(l.books.refused)))
<<<<<<< HEAD
		whole := !l.whole && c.sid != 0 && len(l.books.todo) == 0 && len(c.suspects) == 0 && l.listsUnread() == 0
=======
		if l.askedAll.IsZero() && c.sid != 0 && len(l.books.todo) == 0 && len(c.suspects) == 0 && l.listsUnread() == 0 {
			l.askedAll = time.Now()
		}
		whole := !l.whole && !l.askedAll.IsZero() && time.Since(l.askedAll) >= l.settle
		if l.torn && len(l.stale) == 0 {
			if l.mended.IsZero() {
				l.mended = time.Now()
			}
			l.torn = time.Since(l.mended) < l.settle
		}
>>>>>>> pr/576
		l.whole = l.whole || whole
		have, missing := len(l.books.have), len(l.books.todo)
		lacking := !l.whole && (len(l.books.want) > 0 || l.unlisted != nil) && time.Since(l.lacked) >= l.lackingEvery
		if lacking {
			l.lacked = time.Now()
		}
		l.mu.Unlock()
		// A start needs 85 minutes until it knows every combo. While it lacks books the lake takes them from the
		// other node (apps/lake/fill.go), and that one may not be restarted (`/health/whole`).
		if whole {
			l.note("whole", map[string]any{"markets": have})
		}
		if lacking {
			l.note("lacking", map[string]any{"markets": have, "missing": missing, "lists_unread": l.listsUnread()})
		}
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
