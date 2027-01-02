package main

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// answerAsCoinbase tells `asked` every command and answers a wanted book with a snapshot, unless it does not know the product.
func answerAsCoinbase(asked chan<- string, knows bool) func(context.Context, *websocket.Conn, int) {
	return func(ctx context.Context, conn *websocket.Conn, _ int) {
		for {
			_, data, err := conn.Read(ctx)
			if err != nil {
				return
			}
			asked <- string(data)
			if knows && strings.Contains(string(data), `"type":"subscribe"`) && strings.Contains(string(data), "level2") {
				if strings.Contains(string(data), "level2_batch") {
					say(ctx, conn, `{"type":"snapshot","product_id":"BTC-USD","asks":[["2","1"]],"bids":[["1","1"]]}`)
				} else {
					say(ctx, conn, `{"channel":"l2_data","events":[{"type":"snapshot","product_id":"BIP-20DEC30-CDE","updates":[]}]}`)
				}
			}
			say(ctx, conn, `{"type":"heartbeat"}`)
		}
	}
}

func TestCoinbasesWholeBookComesAgainAtEachFullHour(t *testing.T) {
	for _, s := range []*source{coinbaseSource("BTC-USD"), coinbaseFutureSource("BIP-20DEC30-CDE")} {
		asked := make(chan string, 64)
		server := exchange(t, "", answerAsCoinbase(asked, true))
		s.url = server.URL
		strike := strikes(s)
		struck := false
		tape := listen(t, s, func(tape []string) bool {
			count := 0
			for _, line := range tape {
				if strings.Contains(line, `"snapshot"`) {
					count++
				}
			}
			if count == 1 && !struck {
				struck = true
				strike()
			}
			return count == 2
		})
		if has(tape, "disconnected") {
			t.Errorf("%s: the connection ended: %v", s.name, tape)
		}
		close(asked)
		var said []string
		for command := range asked {
			if !json.Valid([]byte(command)) {
				t.Errorf("%s says %s", s.name, command)
			}
			said = append(said, command)
		}
		all := strings.Join(said, "\n")
		first, again, found := strings.Cut(all, `"type":"unsubscribe"`)
		for _, channel := range []string{"level2", "heartbeat", "ma"} {
			if !strings.Contains(first, `"`+channel) {
				t.Errorf("%s does not ask for %s: %s", s.name, channel, first)
			}
		}
		// The trades go on: asked for twice, they would leave a hole.
		if !found || strings.Contains(again, "matches") || strings.Contains(again, "market_trades") {
			t.Errorf("%s at the full hour: %s", s.name, again)
		}
	}
}

// Seen on 2 January 2027: for a future that it does not know, Coinbase sends its heartbeat and nothing else.
func TestAProductThatCoinbaseDoesNotKnowIsAProblem(t *testing.T) {
	asked := make(chan string, 64)
	s := coinbaseFutureSource("NOPE-20DEC30-CDE")
	s.url, s.pause, s.owedWithin, s.settling = exchange(t, "", answerAsCoinbase(asked, false)).URL, time.Millisecond, 50*time.Millisecond, 0
	tape := listen(t, s, func(tape []string) bool { return has(tape, "disconnected") })
	if !has(tape, "may not know the pair") || s.stats.connected.Load() {
		t.Errorf("connected %v, and the tape says %v", s.stats.connected.Load(), tape)
	}
	why, _, leave := heed([]byte(`{"type":"error","message":"Failed to subscribe","reason":"NOPE-USD is not a valid product"}`))
	if !leave || why != "refused: Failed to subscribe NOPE-USD is not a valid product" {
		t.Errorf("a refusal of the Exchange: %q, leave %v", why, leave)
	}
}

// The full hour gives the book up and asks for it again. When that is not answered the heartbeat goes on, and only a new connection
// brings the book back. The last trades begin with a `snapshot` too, and they are no book.
func TestABookThatDoesNotComeBackMakesTheConnectionAnew(t *testing.T) {
	s := coinbaseFutureSource("BIP-20DEC30-CDE")
	s.url = exchange(t, "", func(ctx context.Context, conn *websocket.Conn, visit int) {
		books := 0
		for {
			_, data, err := conn.Read(ctx)
			if err != nil {
				return
			}
			if strings.Contains(string(data), `"type":"subscribe"`) && strings.Contains(string(data), `"level2"`) {
				if books++; books == 1 {
					say(ctx, conn, `{"channel":"l2_data","events":[{"type":"snapshot","updates":[]}]}`)
				}
			}
			say(ctx, conn, `{"channel":"market_trades","events":[{"type":"snapshot","trades":[]}]}`)
		}
	}).URL
	s.pause, s.owedWithin = time.Millisecond, 200*time.Millisecond
	strike, struck := strikes(s), false
	tape := listen(t, s, func(tape []string) bool {
		if has(tape, "l2_data") && !struck {
			struck = true
			strike()
		}
		return has(tape, "disconnected")
	})
	if !has(tape, "within 200ms") || !has(tape, "l2_data\\\" within") {
		t.Errorf("the tape says %v", tape)
	}
}

func TestABookFromBeforeTheQuestionDoesNotAnswerIt(t *testing.T) {
	var due debt
	for _, step := range []struct {
		name        string
		asked, came int64
		since       int64
	}{
		{"the first book", 10, 20, 0},
		{"the hour strikes while the reader holds a book", 30, 25, 30},
		{"the book of that hour", 0, 40, 0},
		{"a book that nobody asked for", 0, 50, 0},
	} {
		if step.asked > 0 {
			due.owe(step.asked)
		}
		if due.pay(step.came); due.since.Load() != step.since {
			t.Errorf("%s: owed since %d, want %d", step.name, due.since.Load(), step.since)
		}
	}
}

func TestSettingsOfARecorderThatHasATwin(t *testing.T) {
	env := map[string]string{"TAPE_BUCKET": "b", "AWS_REGION": "r", "TAPE_DIR": "d", "TAPE_COINBASE_PAIRS": "btc-usd,ETH-USD", "TAPE_COINBASE_FUTURES": "BIP-20DEC30-CDE"}
	read := func() (coinSettings, error) { return readCoinSettings(func(name string) string { return env[name] }) }
	set, err := read()
	if err != nil || set.prefix() != "live/v1/" || set.port != 8788 {
		t.Fatalf("alone: %v, %s, port %d", err, set.prefix(), set.port)
	}
	var names []string
	for _, s := range coinSources(set, nil) {
		names = append(names, s.name)
	}
	if got := strings.Join(names, " "); got != "coinbase-BTC coinbase-ETH coinbase-BIP-20DEC30-CDE" {
		t.Errorf("streams %s", got)
	}
	env["TAPE_NODE"], env["TAPE_HEALTH_PORT"] = "b", "8789"
	if set, err = read(); err != nil || set.prefix() != "live/v1/node=b/" || set.port != 8789 {
		t.Errorf("with a twin: %v, %s, port %d", err, set.prefix(), set.port)
	}
	for name, wrong := range map[string]string{"TAPE_NODE": "a/b", "TAPE_HEALTH_PORT": "x", "TAPE_COINBASE_PAIRS": "BTC/USD", "TAPE_COINBASE_FUTURES": "BTC-USD"} {
		was := env[name]
		env[name] = wrong
		if _, err := read(); err == nil || !strings.Contains(err.Error(), name) {
			t.Errorf("%s=%s: %v", name, wrong, err)
		}
		env[name] = was
	}
}
