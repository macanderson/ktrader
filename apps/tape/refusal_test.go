// What a line does when Kalshi breaks the connection or refuses a command. The stand-in for
// Kalshi is in line_test.go.
package main

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"
)

type tapeNote struct {
	Type   string `json:"type"`
	Event  string `json:"event"`
	Action string `json:"action"`
	Market string `json:"market"`
	Code   int    `json:"code"`
	Again  *int64 `json:"again_after_ms"`
}

// notes are the recorder's own lines of one kind on a tape.
func notes(t *testing.T, taped []string, event string) (found []tapeNote) {
	t.Helper()
	for _, text := range taped {
		var n tapeNote
		if err := json.Unmarshal([]byte(text), &n); err != nil {
			t.Fatal(err)
		}
		if n.Type == "tape" && n.Event == event {
			found = append(found, n)
		}
	}
	return found
}

// waits are the milliseconds after which the same was to be tried again.
func waits(found []tapeNote) (ms []int64) {
	for _, n := range found {
		if n.Again != nil {
			ms = append(ms, *n.Again)
		}
	}
	return ms
}

// problems is what the health page says about this line.
func problems(l *line) (found []string) {
	for _, problem := range look(settings{}, time.Now(), []*line{l}, &store{}).Problems {
		if strings.HasPrefix(problem, l.name) {
			found = append(found, problem)
		}
	}
	return found
}

func TestEveryBreakWaitsLongerAndForItsTurn(t *testing.T) {
	gate := &pacer{}
	l := newLine("books-00", credentials{}, gate)
	f, stop := start(t, l)
	for range 2 {
		f.say(`{"type":"error","sid":7,"msg":{"code":25,"msg":"overflow"}}`)
		f.accept()
	}
	// From here on the next turn is an hour away.
	gate.mu.Lock()
	gate.every, gate.next = time.Hour, time.Now().Add(time.Hour)
	gate.mu.Unlock()
	f.say(`{"type":"error","sid":7,"msg":{"code":25,"msg":"overflow"}}`)
	until(t, func() bool {
		gate.mu.Lock()
		defer gate.mu.Unlock()
		return time.Until(gate.next) > 90*time.Minute
	})
	if l.stats.connected.Load() || len(f.conns) > 0 {
		t.Fatal("it did not wait for its turn")
	}
	if got := waits(notes(t, stop(), "disconnected")); !slices.Equal(got, []int64{1, 2, 4}) {
		t.Fatalf("waited %v ms", got)
	}
}

func TestAReasonThatPassesCostsNoChannel(t *testing.T) {
	l := newLine("trades", credentials{}, &pacer{})
	l.channels = []map[string]any{{"channels": []string{"trade"}}}
	f, stop := start(t, l)
	for _, code := range []int{channelError, tookTooLong, tooFast} {
		f.fail(f.next(), code)
	}
	c := f.next()
	if c.Cmd != "subscribe" || !slices.Equal(c.Params.Channels, []string{"trade"}) {
		t.Fatalf("asks for %s %v", c.Cmd, c.Params.Channels)
	}
	if got := problems(l); !slices.Equal(got, []string{"trades waits: Kalshi did not take 3 commands in a row"}) {
		t.Fatalf("health says %v", got)
	}
	f.subscribed(c)
	until(t, func() bool { return len(problems(l)) == 0 })
	if got := waits(notes(t, stop(), "refused")); !slices.Equal(got, []int64{1, 2, 4}) {
		t.Fatalf("waited %v ms", got)
	}
}

func TestAReasonThatPassesCostsNoBook(t *testing.T) {
	l := newLine("books-00", credentials{}, &pacer{})
	l.follow("A", "B")
	f, _ := start(t, l)
	for _, code := range []int{channelError, tooFast} {
		c := f.next()
		want(t, c, "subscribe", "", "A", "B")
		f.fail(c, code)
	}
	c := f.next()
	want(t, c, "subscribe", "", "A", "B")
	f.subscribed(c)

	l.follow("C")
	c = f.next()
	want(t, c, "update_subscription", "add_markets", "C")
	f.fail(c, tookTooLong)
	c = f.next()
	want(t, c, "update_subscription", "add_markets", "C")
	f.ok(c)
	until(t, func() bool { return l.stats.have.Load() == 3 })

	l.forget("C")
	c = f.next()
	want(t, c, "update_subscription", "delete_markets", "C")
	f.fail(c, channelError)
	want(t, f.next(), "update_subscription", "delete_markets", "C")
}

func TestARefusedRequestForFullBooksIsNotedAndMadeAgain(t *testing.T) {
	l := newLine("books-00", credentials{}, &pacer{})
	l.follow("A", "B", "C")
	f, stop := start(t, l)
	f.subscribed(f.next())
	until(t, func() bool { return l.stats.have.Load() == 3 })

	l.refresh()
	c := f.next()
	want(t, c, "update_subscription", "get_snapshot", "A", "B", "C")
	// One book came before Kalshi gave up on the others.
	f.book(c, "B")
	f.fail(c, tookTooLong)
	c = f.next()
	want(t, c, "update_subscription", "get_snapshot", "A", "C")
	f.fail(c, channelError)
	c = f.next()
	want(t, c, "update_subscription", "get_snapshot", "A", "C")
	f.book(c, "A")
	f.book(c, "C")
	f.heard(l)
	l.mu.Lock()
	owed := len(l.asked)
	l.mu.Unlock()
	if owed > 0 {
		t.Fatalf("still waits for the books of %d requests", owed)
	}
	found := notes(t, stop(), "refused")
	if len(found) != 2 || found[0].Action != "get_snapshot" || !slices.Equal(waits(found), []int64{1, 2}) {
		t.Fatalf("the tape says %+v", found)
	}
}

func TestTheMarketThatSpoilsARequestForFullBooksIsFound(t *testing.T) {
	l := newLine("books-00", credentials{}, &pacer{})
	l.follow("A", "B", "BAD", "C", "D")
	f, stop := start(t, l)
	f.subscribed(f.next())
	until(t, func() bool { return l.stats.have.Load() == 5 })

	l.refresh()
	full, alone := map[string]bool{}, false
	for !alone || len(full) < 4 {
		c := f.next()
		if slices.Contains(c.Params.Tickers, "BAD") {
			alone = alone || len(c.Params.Tickers) == 1
			f.fail(c, 11)
			continue
		}
		for _, ticker := range c.Params.Tickers {
			full[ticker] = true
			f.book(c, ticker)
		}
	}
	f.heard(l)
	found := notes(t, stop(), "refused")
	last := found[len(found)-1]
	if last.Market != "BAD" || last.Code != 11 || last.Again != nil {
		t.Fatalf("the tape says %+v", found)
	}
}
