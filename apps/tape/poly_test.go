package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/macanderson/ktrader/apps/tape/match"
)

// Every id, question and price in this file is made up: the repository is public.
const (
	conditionA = "0xaaaa000000000000000000000000000000000000000000000000000000000001"
	conditionB = "0xbbbb000000000000000000000000000000000000000000000000000000000002"
	stranger   = "0xdddd000000000000000000000000000000000000000000000000000000000009"
	assetA1    = "1000000000000000000000000000000000000000000000000000000000000000000000000000001"
	assetA2    = "1000000000000000000000000000000000000000000000000000000000000000000000000000002"
	assetB1    = "2000000000000000000000000000000000000000000000000000000000000000000000000000001"
)

// polymarket is a stand-in for the market channel: it hands each connection to `talk`.
func polymarket(t *testing.T, talk func(ctx context.Context, conn *websocket.Conn, visit int)) string {
	t.Helper()
	var visits atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.CloseNow()
		talk(r.Context(), conn, int(visits.Add(1)))
	}))
	t.Cleanup(server.Close)
	return server.URL
}

func polySay(ctx context.Context, conn *websocket.Conn, texts ...string) {
	for _, text := range texts {
		_ = conn.Write(ctx, websocket.MessageText, []byte(text))
	}
}

func onTape(tape []string, part string) bool {
	return slices.ContainsFunc(tape, func(line string) bool { return strings.Contains(line, part) })
}

// hear gives the next command of the recorder. It answers each PING as Polymarket does and leaves it out.
func hear(ctx context.Context, conn *websocket.Conn) (string, bool) {
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return "", false
		}
		if string(data) != "PING" {
			return string(data), true
		}
		polySay(ctx, conn, "PONG")
	}
}

// answerPings keeps a connection alive until it ends, and gives every other command to `each`.
func answerPings(ctx context.Context, conn *websocket.Conn, each func(command string)) {
	for {
		command, ok := hear(ctx, conn)
		if !ok {
			return
		}
		if each != nil {
			each(command)
		}
	}
}

func testLine(url string) *polyLine {
	l := newPolyLine("poly-00", url)
	l.pause, l.ping, l.settling = time.Millisecond, 20*time.Millisecond, 0
	return l
}

// listenPoly runs a line until `enough` says so and gives what went on the tape, without the times.
func listenPoly(t *testing.T, l *polyLine, enough func(tape []string) bool) []string {
	t.Helper()
	ctx, stop := context.WithTimeout(context.Background(), 20*time.Second)
	defer stop()
	go l.run(ctx)
	go func() {
		for range l.whole {
		}
	}()
	var tape []string
	for f := range l.frames {
		tape = append(tape, string(f.data))
		if enough(tape) {
			stop()
		}
	}
	if !enough(tape) {
		t.Fatalf("the tape never had what the test waits for: %v", tape)
	}
	return tape
}

func commandOf(t *testing.T, text string) polyCommand {
	t.Helper()
	var c polyCommand
	if err := json.Unmarshal([]byte(text), &c); err != nil {
		t.Fatalf("%q is no command: %v", text, err)
	}
	return c
}

func TestEveryEventOfPolymarketIsKeptAsItCame(t *testing.T) {
	events := []string{
		`[{"market":"` + conditionA + `","asset_id":"` + assetA1 + `","timestamp":"1798761600000","hash":"","bids":[{"price":"0.41","size":"30.5"}],"asks":[{"price":"0.44","size":"12"}],"event_type":"book","epoch":"e-1","seq":7,"a_field_of_tomorrow":{"kept":true}}]`,
		`{"market":"` + conditionA + `","price_changes":[{"asset_id":"` + assetA1 + `","price":"0.42","size":"200","side":"BUY","hash":"","best_bid":"0.42","best_ask":"0.44"}],"timestamp":"1798761600100","event_type":"price_change"}`,
		`{"asset_id":"` + assetA1 + `","event_type":"last_trade_price","fee_rate_bps":"0","market":"` + conditionA + `","price":"0.44","side":"BUY","size":"12","timestamp":"1798761600200"}`,
		`{"event_type":"tick_size_change","asset_id":"` + assetA1 + `","market":"` + conditionA + `","old_tick_size":"0.01","new_tick_size":"0.001","timestamp":"1798761600300"}`,
		`{"event_type":"best_bid_ask","market":"` + conditionA + `","asset_id":"` + assetA1 + `","best_bid":"0.42","best_ask":"0.45","spread":"0.03","timestamp":"1798761600400"}`,
		`{"event_type":"new_market","id":"1","question":"A made-up question?","market":"` + conditionA + `","slug":"made-up","assets_ids":["` + assetA1 + `","` + assetA2 + `"],"outcomes":["Up","Down"],"timestamp":"1798761600500"}`,
		`{"event_type":"market_resolved","id":"1","market":"` + conditionA + `","assets_ids":["` + assetA1 + `","` + assetA2 + `"],"winning_asset_id":"` + assetA1 + `","winning_outcome":"Up","timestamp":"1798761600600"}`,
		`{"event_type":"an_event_of_tomorrow","market":"` + conditionA + `"}`,
		`[]`,
	}
	first := make(chan string, 1)
	pings := make(chan struct{}, 1)
	url := polymarket(t, func(ctx context.Context, conn *websocket.Conn, _ int) {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		first <- string(data)
		// The stand-in waits for a PING, so the tape is only whole when the recorder sends them.
		for {
			_, data, err := conn.Read(ctx)
			if err != nil {
				return
			}
			if string(data) == "PING" {
				break
			}
		}
		pings <- struct{}{}
		polySay(ctx, conn, "PONG")
		polySay(ctx, conn, events...)
		answerPings(ctx, conn, nil)
	})
	l := testLine(url)
	l.follow(conditionA, []string{assetA1, assetA2})
	tape := listenPoly(t, l, func(tape []string) bool { return slices.Contains(tape, `[]`) })

	for _, event := range events {
		if !slices.Contains(tape, event) {
			t.Fatalf("%s is not on the tape as it came: %v", event, tape)
		}
	}
	want := `{"assets_ids":["` + assetA1 + `","` + assetA2 + `"],"type":"market","custom_feature_enabled":true}`
	if got := <-first; got != want {
		t.Fatalf("the first command is\n%s, want\n%s", got, want)
	}
	<-pings
	for _, line := range tape {
		if line == "PONG" || strings.Contains(line, "\n") {
			t.Fatalf("%q is on the tape", line)
		}
	}
	if !onTape(tape, `"event":"connected"`) || !onTape(tape, `"event":"subscribe"`) {
		t.Fatalf("the tape does not say what the recorder did: %v", tape)
	}
}

func TestAMarketWithoutATwinLeavesNothingOnTheTape(t *testing.T) {
	theirs := `{"event_type":"new_market","id":"9","question":"A question that has no twin?","market":"` + stranger + `","assets_ids":["9"],"outcomes":["Yes","No"]}`
	theirEnd := `{"event_type":"market_resolved","id":"9","market":"` + stranger + `","assets_ids":["9"],"winning_asset_id":"9","winning_outcome":"Yes"}`
	ours := `{"event_type":"market_resolved","id":"1","market":"` + conditionA + `","assets_ids":["` + assetA1 + `"],"winning_asset_id":"` + assetA1 + `","winning_outcome":"Up"}`
	book := `{"event_type":"book","market":"` + conditionA + `","asset_id":"` + assetA1 + `","bids":[],"asks":[],"timestamp":"1","hash":""}`
	url := polymarket(t, func(ctx context.Context, conn *websocket.Conn, _ int) {
		polySay(ctx, conn, theirs, theirEnd, "["+theirs+","+book+","+theirEnd+"]", "["+theirs+"]", ours)
		answerPings(ctx, conn, nil)
	})
	var over []string
	l := testLine(url)
	l.over = func(condition string) { over = append(over, condition) }
	l.follow(conditionA, []string{assetA1})
	tape := listenPoly(t, l, func(tape []string) bool { return slices.Contains(tape, ours) })

	if onTape(tape, stranger) || onTape(tape, "no twin") {
		t.Fatalf("a market without a twin is on the tape: %v", tape)
	}
	if !slices.Contains(tape, "["+book+"]") {
		t.Fatalf("the book that came with it is lost: %v", tape)
	}
	if got := l.skipped.Load(); got != 5 {
		t.Fatalf("%d events count as left out, want 5", got)
	}
	if !slices.Equal(over, []string{conditionA}) {
		t.Fatalf("the end of the market was passed on as %v", over)
	}
}

func TestItComesBackAfterABreakAndAsksForEverythingAgain(t *testing.T) {
	asked := make(chan string, 8)
	url := polymarket(t, func(ctx context.Context, conn *websocket.Conn, visit int) {
		command, ok := hear(ctx, conn)
		if !ok {
			return
		}
		asked <- command
		switch visit {
		case 1: // hangs up at once
		case 2: // takes the command and says nothing more, not even PONG
			<-ctx.Done()
		default:
			polySay(ctx, conn, `{"event_type":"best_bid_ask","market":"`+conditionA+`","asset_id":"`+assetA1+`"}`)
			answerPings(ctx, conn, nil)
		}
	})
	l := testLine(url)
	l.silence = 200 * time.Millisecond
	l.follow(conditionA, []string{assetA1})
	tape := listenPoly(t, l, func(tape []string) bool { return onTape(tape, "best_bid_ask") })

	breaks := 0
	for _, line := range tape {
		if strings.Contains(line, `"event":"disconnected"`) {
			breaks++
		}
	}
	if breaks != 2 {
		t.Fatalf("%d breaks on the tape, want 2: %v", breaks, tape)
	}
	for visit := 1; visit <= 3; visit++ {
		if c := commandOf(t, <-asked); c.Type != "market" || !c.Custom || !slices.Equal(c.Assets, []string{assetA1}) {
			t.Fatalf("connection %d began with %+v", visit, c)
		}
	}
}

func TestARefusalOfPolymarketShowsOnTheHealthPage(t *testing.T) {
	url := polymarket(t, func(ctx context.Context, conn *websocket.Conn, _ int) {
		if _, ok := hear(ctx, conn); !ok {
			return
		}
		polySay(ctx, conn, "INVALID OPERATION")
		answerPings(ctx, conn, nil)
	})
	l := testLine(url)
	l.settling = time.Hour
	l.follow(conditionA, []string{assetA1})
	tape := listenPoly(t, l, func(tape []string) bool { return onTape(tape, `"event":"disconnected"`) })

	if !onTape(tape, `"event":"refused"`) || !onTape(tape, "INVALID OPERATION") {
		t.Fatalf("the refusal is not on the tape: %v", tape)
	}
	now := time.Now()
	h := lookAtPoly(now, now, []*polyLine{l}, matchState{rows: 1, read: now}, now, 0, 0)
	if h.OK || !strings.Contains(strings.Join(h.Problems, " "), "INVALID OPERATION") {
		t.Fatalf("the page says %+v", h)
	}
}

func TestARefusalThatIsOverLeavesTheHealthPage(t *testing.T) {
	url := polymarket(t, func(ctx context.Context, conn *websocket.Conn, visit int) {
		if _, ok := hear(ctx, conn); !ok {
			return
		}
		if visit == 1 {
			polySay(ctx, conn, "INVALID OPERATION")
		} else if visit == 2 {
			polySay(ctx, conn, `{"event_type":"best_bid_ask","market":"`+conditionA+`","asset_id":"`+assetA1+`"}`)
			// The PONG is a message after the one above: by then the line has settled.
			_, _, _ = conn.Read(ctx)
			polySay(ctx, conn, "PONG")
			_, _, _ = conn.Read(ctx)
			return
		}
		answerPings(ctx, conn, nil)
	})
	l := testLine(url)
	l.follow(conditionA, []string{assetA1})
	// The second break has another reason than the refusal of the first connection.
	tape := listenPoly(t, l, func(tape []string) bool {
		return strings.Count(strings.Join(tape, "\n"), `"event":"disconnected"`) == 2
	})
	if !onTape(tape, "INVALID OPERATION") {
		t.Fatalf("nothing was refused: %v", tape)
	}
	if why := l.refusal.Load().(string); why != "" {
		t.Fatalf("the connection was well again and the page would still say %q", why)
	}
}

func TestAnAnswerThatChangesNothingIsNoRefusal(t *testing.T) {
	url := polymarket(t, func(ctx context.Context, conn *websocket.Conn, _ int) {
		polySay(ctx, conn, "NO NEW ASSETS", `{"event_type":"best_bid_ask","market":"`+conditionA+`","asset_id":"`+assetA1+`"}`)
		answerPings(ctx, conn, nil)
	})
	l := testLine(url)
	l.follow(conditionA, []string{assetA1})
	tape := listenPoly(t, l, func(tape []string) bool { return onTape(tape, "best_bid_ask") })
	if onTape(tape, "disconnected") || !onTape(tape, `"text":"NO NEW ASSETS"`) {
		t.Fatalf("the tape says %v", tape)
	}
}

// hourOf is a stand-in that tells the connection that records (`custom_feature_enabled`) from
// the one that only fetches whole books, and keeps what each was told.
type hourOf struct {
	mu           sync.Mutex
	main, second []string
	// What the second connection answers to each command.
	answer func(c polyCommand) []string
}

func (h *hourOf) talk(t *testing.T) func(ctx context.Context, conn *websocket.Conn, visit int) {
	return func(ctx context.Context, conn *websocket.Conn, _ int) {
		recording := false
		for n := 0; ; n++ {
			command, ok := hear(ctx, conn)
			if !ok {
				return
			}
			c := commandOf(t, command)
			if n == 0 {
				recording = c.Custom
			}
			h.mu.Lock()
			if recording {
				h.main = append(h.main, command)
			} else {
				h.second = append(h.second, command)
			}
			answer := h.answer
			h.mu.Unlock()
			if !recording && answer != nil {
				polySay(ctx, conn, answer(c)...)
			}
		}
	}
}

func (h *hourOf) told() (main, second []string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return slices.Clone(h.main), slices.Clone(h.second)
}

// runHour runs a line whose full hour comes at once and then never again, until `enough` holds
// for what went on the stream of whole books. It gives both streams.
func runHour(t *testing.T, l *polyLine, enough func(whole []string) bool) (tape, whole []string) {
	t.Helper()
	var once atomic.Bool
	l.untilWhole = func() time.Duration {
		if once.CompareAndSwap(false, true) {
			return 30 * time.Millisecond
		}
		return time.Hour
	}
	ctx, stop := context.WithTimeout(context.Background(), 20*time.Second)
	defer stop()
	go l.run(ctx)
	var both sync.WaitGroup
	both.Go(func() {
		for f := range l.frames {
			tape = append(tape, string(f.data))
		}
	})
	for f := range l.whole {
		whole = append(whole, string(f.data))
		if enough(whole) {
			stop()
		}
	}
	both.Wait()
	if !enough(whole) {
		t.Fatalf("the stream of whole books never had what the test waits for: %v", whole)
	}
	return tape, whole
}

func TestEveryFullHourEachBookIsAskedForInFull(t *testing.T) {
	book := `[{"market":"` + conditionA + `","asset_id":"` + assetA1 + `","timestamp":"1798761600000","hash":"made-up","bids":[{"price":"0.41","size":"30.5"}],"asks":[],"event_type":"book"}]`
	stand := &hourOf{answer: func(polyCommand) []string { return []string{book} }}
	l := testLine(polymarket(t, stand.talk(t)))
	l.follow(conditionA, []string{assetA1})
	tape, whole := runHour(t, l, func(whole []string) bool { return onTape(whole, `"event":"whole"`) })

	if l.wholeName != "poly-whole-00" {
		t.Fatalf("the stream of whole books is %q", l.wholeName)
	}
	if !slices.Contains(whole, book) {
		t.Fatalf("the book of the full hour is not on the tape as it came: %v", whole)
	}
	if !onTape(whole, `"assets":1,"books":1,"event":"whole"`) || !onTape(whole, `"event":"subscribe"`) {
		t.Fatalf("the tape does not say what was asked for and what came: %v", whole)
	}
	// Polymarket sends a book only for an asset that it does not send yet. So a second
	// connection asks, without the extra events that the first one records already.
	main, second := stand.told()
	if want := []string{`{"assets_ids":["` + assetA1 + `"],"type":"market"}`}; !slices.Equal(second, want) {
		t.Fatalf("the connection for whole books was told %v, want %v", second, want)
	}
	// The connection that records is never given up: a trade in such a gap would be in no book.
	if len(main) != 1 || commandOf(t, main[0]).Type != "market" || onTape(tape, "unsubscribe") || onTape(tape, "disconnected") {
		t.Fatalf("the connection that records was told %v, and its tape says %v", main, tape)
	}
	now := time.Now()
	h := lookAtPoly(now, now, []*polyLine{l}, matchState{rows: 1, read: now}, now, 0, 0)
	if len(h.Lines) != 1 || h.Lines[0].WholeAsked != 1 || h.Lines[0].WholeCame != 1 {
		t.Fatalf("the page says of the full hour: %+v", h.Lines)
	}
}

func TestBooksThatDoNotComeAtTheFullHourAreAskedForAgainAndSaid(t *testing.T) {
	book := func(asset string) string {
		return `[{"market":"` + conditionA + `","asset_id":"` + asset + `","timestamp":"1","hash":"","bids":[],"asks":[],"event_type":"book"}]`
	}
	// Polymarket answers an asset that it does not know with `[]`, and one that it sends already
	// with NO NEW ASSETS. Neither is a book.
	stand := &hourOf{answer: func(c polyCommand) []string {
		if slices.Contains(c.Assets, assetA1) {
			return []string{book(assetA1), "NO NEW ASSETS"}
		}
		return []string{`[]`}
	}}
	l := testLine(polymarket(t, stand.talk(t)))
	l.wholeWait = 50 * time.Millisecond
	l.follow(conditionA, []string{assetA1, assetA2})
	_, whole := runHour(t, l, func(whole []string) bool { return onTape(whole, `"event":"whole"`) })

	if !onTape(whole, `"assets":2,"books":1,"event":"whole","missing":["`+assetA2+`"]`) {
		t.Fatalf("the tape does not name the book that did not come: %v", whole)
	}
	_, second := stand.told()
	if len(second) != polyWholeTries {
		t.Fatalf("it asked %d times, want %d: %v", len(second), polyWholeTries, second)
	}
	// What came is not asked for twice.
	for _, command := range second[1:] {
		if c := commandOf(t, command); !slices.Equal(c.Assets, []string{assetA2}) {
			t.Fatalf("it asked again for %v", c.Assets)
		}
	}
	// A market that is over has no book any more, so this is counted and is no alarm.
	now := time.Now()
	h := lookAtPoly(now, now, []*polyLine{l}, matchState{rows: 1, read: now}, now, 0, 0)
	if h.Lines[0].WholeAsked != 2 || h.Lines[0].WholeCame != 1 || strings.Contains(strings.Join(h.Problems, " "), "whole") {
		t.Fatalf("the page says %+v, %v", h.Lines, h.Problems)
	}
}

func TestABookThatNobodyAskedForDoesNotCountAtTheFullHour(t *testing.T) {
	book := func(condition, asset string) string {
		return `[{"market":"` + condition + `","asset_id":"` + asset + `","timestamp":"1","hash":"","bids":[],"asks":[],"event_type":"book"}]`
	}
	stand := &hourOf{answer: func(polyCommand) []string { return []string{book(conditionB, assetB1), book(conditionA, assetA1)} }}
	l := testLine(polymarket(t, stand.talk(t)))
	l.follow(conditionA, []string{assetA1})
	_, whole := runHour(t, l, func(whole []string) bool { return onTape(whole, `"event":"whole"`) })
	// Counted, the other book would end the connection before the one that was asked for came.
	if _, second := stand.told(); len(second) != 1 || !onTape(whole, `"assets":1,"books":1,"event":"whole"`) {
		t.Fatalf("it asked %d times, and the tape says %v", len(second), whole)
	}
}

func TestWholeBooksThatAreRefusedAreAskedForAgainAndShowOnTheHealthPage(t *testing.T) {
	book := `[{"market":"` + conditionA + `","asset_id":"` + assetA1 + `","timestamp":"1","hash":"","bids":[],"asks":[],"event_type":"book"}]`
	page := func(l *polyLine) polyHealth {
		now := time.Now()
		return lookAtPoly(now, now, []*polyLine{l}, matchState{rows: 1, read: now}, now, 0, 0)
	}
	// Refused twice, then taken.
	var asked atomic.Int64
	stand := &hourOf{answer: func(polyCommand) []string {
		if asked.Add(1) < 3 {
			return []string{"INVALID OPERATION"}
		}
		return []string{book}
	}}
	l := testLine(polymarket(t, stand.talk(t)))
	l.follow(conditionA, []string{assetA1})
	tape, whole := runHour(t, l, func(whole []string) bool { return onTape(whole, `"event":"whole"`) })
	refusals := 0
	for _, line := range whole {
		if strings.Contains(line, `"event":"no books"`) && strings.Contains(line, "INVALID OPERATION") {
			refusals++
		}
	}
	if refusals != 2 || !slices.Contains(whole, book) || !onTape(whole, `"assets":1,"books":1,"event":"whole"`) {
		t.Fatalf("refused twice and then taken, and the tape says %v", whole)
	}
	// What the second connection is told does not break the first.
	if onTape(tape, "disconnected") || onTape(tape, "refused") {
		t.Fatalf("the connection that records broke: %v", tape)
	}
	if h := page(l); strings.Contains(strings.Join(h.Problems, " "), "whole") {
		t.Fatalf("the books came and the page says %v", h.Problems)
	}

	// Refused for good.
	stand = &hourOf{answer: func(polyCommand) []string { return []string{"INVALID OPERATION"} }}
	l = testLine(polymarket(t, stand.talk(t)))
	l.wholeWithin = 20 * time.Millisecond
	l.follow(conditionA, []string{assetA1})
	_, whole = runHour(t, l, func(whole []string) bool { return onTape(whole, `"event":"whole"`) })
	if !onTape(whole, `"assets":1,"books":0,"event":"whole"`) {
		t.Fatalf("the tape does not say that no book came: %v", whole)
	}
	if h := page(l); h.OK || !strings.Contains(strings.Join(h.Problems, " "), "poly-00 got no whole books: INVALID OPERATION") {
		t.Fatalf("the page says %+v", h)
	}
}

func TestAnAnswerThatNobodyKnowsIsKeptWholeAndBreaksNothing(t *testing.T) {
	notice := "NOTICE " + strings.Repeat("x", 300) + " END"
	after := `{"event_type":"best_bid_ask","market":"` + conditionA + `","asset_id":"` + assetA1 + `"}`
	url := polymarket(t, func(ctx context.Context, conn *websocket.Conn, _ int) {
		polySay(ctx, conn, notice, "", "two\nlines", "\xff\xfe", after)
		answerPings(ctx, conn, nil)
	})
	l := testLine(url)
	l.follow(conditionA, []string{assetA1})
	tape := listenPoly(t, l, func(tape []string) bool { return slices.Contains(tape, after) })

	for _, want := range []string{
		`{"event":"answer","text":"` + notice + `","type":"tape"}`,
		`{"event":"answer","text":"","type":"tape"}`,
		`{"event":"answer","text":"two\nlines","type":"tape"}`,
		// No text: the bytes as they came, in base64.
		`{"base64":"//4=","event":"answer","type":"tape"}`,
	} {
		if !slices.Contains(tape, want) {
			t.Fatalf("%s is not on the tape: %v", want, tape)
		}
	}
	if onTape(tape, "refused") || onTape(tape, "disconnected") {
		t.Fatalf("an answer that nobody knows ended the connection: %v", tape)
	}
	// It may be a refusal in new words, so the page shows it for a while.
	now := time.Now()
	h := lookAtPoly(now, now, []*polyLine{l}, matchState{rows: 1, read: now}, now, 0, 0)
	if h.OK || !strings.Contains(strings.Join(h.Problems, " "), "poly-00 got an answer that nobody knows") || h.Lines[0].Answers != 4 {
		t.Fatalf("the page says %+v", h)
	}
	if h := lookAtPoly(now.Add(2*polyUnknownShown), now, []*polyLine{l}, matchState{rows: 1, read: now}, now.Add(2*polyUnknownShown), 0, 0); strings.Contains(strings.Join(h.Problems, " "), "nobody knows") {
		t.Fatalf("the page still says %v", h.Problems)
	}
}

func TestARefusalIsOnTheTapeWhole(t *testing.T) {
	refusal := "INVALID MESSAGE " + strings.Repeat("y", 300) + " END"
	url := polymarket(t, func(ctx context.Context, conn *websocket.Conn, _ int) {
		polySay(ctx, conn, refusal)
		answerPings(ctx, conn, nil)
	})
	l := testLine(url)
	l.settling = time.Hour
	l.follow(conditionA, []string{assetA1})
	tape := listenPoly(t, l, func(tape []string) bool { return onTape(tape, `"event":"disconnected"`) })
	if !slices.Contains(tape, `{"event":"refused","type":"tape","why":"`+refusal+`"}`) {
		t.Fatalf("the refusal is not on the tape as it came: %v", tape)
	}
	if got := l.refusal.Load().(string); len(got) != 200 || !strings.HasPrefix(refusal, got) {
		t.Fatalf("the page gets %q", got)
	}
}

func TestAMessageWithALineBreakIsOneLineOfTheTape(t *testing.T) {
	broken := "{\"event_type\":\"best_bid_ask\",\n  \"market\":\"" + conditionA + "\",\r\n\"asset_id\":\"" + assetA1 + "\"}\n"
	whole := `{"event_type":"best_bid_ask","market":"` + conditionA + `","asset_id":"` + assetA1 + `"}`
	// No JSON, so no break can be taken out of it without a guess.
	torn := "{\"event_type\":\"an_event_of_tomorrow\",\n\"cut"
	last := `{"event_type":"tick_size_change","market":"` + conditionA + `","asset_id":"` + assetA1 + `"}`
	url := polymarket(t, func(ctx context.Context, conn *websocket.Conn, _ int) {
		polySay(ctx, conn, broken, torn, last)
		answerPings(ctx, conn, nil)
	})
	l := testLine(url)
	l.follow(conditionA, []string{assetA1})
	tape := listenPoly(t, l, func(tape []string) bool { return slices.Contains(tape, last) })

	if !slices.Contains(tape, whole) {
		t.Fatalf("the message is not on the tape with its values as they came: %v", tape)
	}
	if !slices.Contains(tape, `{"event":"unreadable","text":"{\"event_type\":\"an_event_of_tomorrow\",\n\"cut","type":"tape"}`) {
		t.Fatalf("the message that is no JSON is not on the tape: %v", tape)
	}
	// Through the writer of the files: every line has its time of receipt.
	dir := t.TempDir()
	var closed []string
	w := &tapeWriter{dir: dir, stream: "poly-00", closed: func(path string) { closed = append(closed, path) }}
	for i, line := range tape {
		if err := w.write(frame{int64(i + 1), []byte(line)}); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.close(); err != nil {
		t.Fatal(err)
	}
	if len(closed) != 1 {
		t.Fatalf("%d files", len(closed))
	}
	text, err := read(t, closed[0])
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range strings.Split(strings.TrimRight(text, "\n"), "\n") {
		if at, _, ok := strings.Cut(line, "\t"); line != "" && (!ok || strings.Trim(at, "0123456789") != "") {
			t.Fatalf("a line of the file has no time of receipt: %q", line)
		}
	}
}

func TestManyAssetsAreAskedForInBatches(t *testing.T) {
	var assets []string
	for i := range polyBatch + 5 {
		assets = append(assets, "7"+strings.Repeat("0", 5)+string(rune('a'+i%26))+strings.Repeat("1", i/26))
	}
	asked := make(chan polyCommand, 8)
	url := polymarket(t, func(ctx context.Context, conn *websocket.Conn, _ int) {
		answerPings(ctx, conn, func(command string) { asked <- commandOf(t, command) })
	})
	l := testLine(url)
	l.follow(conditionA, assets)
	ctx, stop := context.WithTimeout(context.Background(), 20*time.Second)
	defer stop()
	go l.run(ctx)
	go func() {
		for range l.frames {
		}
	}()
	first, second := <-asked, <-asked
	if first.Type != "market" || len(first.Assets) != polyBatch {
		t.Fatalf("the first command has %d assets and type %q", len(first.Assets), first.Type)
	}
	// Without the flag on both, the later assets would have no best_bid_ask and no market_resolved.
	if !first.Custom || !second.Custom {
		t.Fatalf("custom_feature_enabled is %t on the first command and %t on the later one", first.Custom, second.Custom)
	}
	if second.Operation != "subscribe" || len(second.Assets) != 5 {
		t.Fatalf("the second command has %d assets and operation %q", len(second.Assets), second.Operation)
	}
}

// recording is a hub whose lines talk to a stand-in, with everything they put on the tape.
type recording struct {
	hub *polyHub
	mu  sync.Mutex
	// By stream.
	tape map[string][]string
}

func recordWith(t *testing.T, url string, perLine int) *recording {
	t.Helper()
	ctx, stop := context.WithCancel(context.Background())
	t.Cleanup(stop)
	r := &recording{tape: map[string][]string{}}
	r.hub = newPolyHub(perLine, func(l *polyLine) {
		l.url, l.pause, l.ping, l.settling = url, time.Millisecond, 20*time.Millisecond, 0
		go l.run(ctx)
		for name, frames := range map[string]chan frame{l.name: l.frames, l.wholeName: l.whole} {
			go func() {
				for f := range frames {
					r.mu.Lock()
					r.tape[name] = append(r.tape[name], string(f.data))
					r.mu.Unlock()
				}
			}()
		}
	})
	return r
}

func (r *recording) has(stream, part string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return onTape(r.tape[stream], part)
}

// until waits for the event itself, never for a time.
func untilIt(t *testing.T, what string, done func() bool) {
	t.Helper()
	for begun := time.Now(); !done(); time.Sleep(2 * time.Millisecond) {
		if time.Since(begun) > 20*time.Second {
			t.Fatalf("it never happened: %s", what)
		}
	}
}

func twin(condition, asset string, to int64) matchRow {
	return matchRow{Condition: condition, Asset: asset, Kind: "same", To: to}
}

func TestAListThatChangesIsFollowed(t *testing.T) {
	var mu sync.Mutex
	var asked []polyCommand
	url := polymarket(t, func(ctx context.Context, conn *websocket.Conn, _ int) {
		answerPings(ctx, conn, func(command string) {
			mu.Lock()
			asked = append(asked, commandOf(t, command))
			mu.Unlock()
		})
	})
	said := func(operation, asset string) func() bool {
		return func() bool {
			mu.Lock()
			defer mu.Unlock()
			return slices.ContainsFunc(asked, func(c polyCommand) bool {
				return (c.Operation == operation || operation == "first" && c.Type == "market") && slices.Contains(c.Assets, asset)
			})
		}
	}
	r := recordWith(t, url, 200)
	now := time.UnixMilli(1_798_761_600_000)
	later := now.UnixMilli() + 60_000

	r.hub.apply([]matchRow{twin(conditionA, assetA1, 0), twin(conditionA, assetA2, later)}, true, now)
	untilIt(t, "the first market is asked for", said("first", assetA2))

	// A market comes: the connection that is there takes it.
	r.hub.apply([]matchRow{twin(conditionA, assetA1, 0), twin(conditionA, assetA2, later), twin(conditionB, assetB1, 0)}, true, now)
	untilIt(t, "the new market is asked for", said("subscribe", assetB1))
	if n := len(r.hub.all()); n != 1 {
		t.Fatalf("%d connections for three assets", n)
	}

	// A list that was cut short takes nothing out, however long ago the match of an asset ended.
	r.hub.apply([]matchRow{twin(conditionA, assetA1, 0)}, false, now.Add(polyAfterEnd+2*time.Minute))
	if state, size := r.hub.state(), r.hub.all()[0].size(); state.markets != 2 || state.assets != 3 || size != 3 {
		t.Fatalf("a list that was cut left %d markets and %d assets, %d of them asked for, want 2, 3 and 3", state.markets, state.assets, size)
	}
	// A market leaves the list, and the match of an asset ends.
	// Right after the end of a match its result is still to come.
	r.hub.apply([]matchRow{twin(conditionA, assetA1, 0), twin(conditionA, assetA2, later), twin(conditionB, assetB1, 0)}, true, now.Add(2*time.Minute))
	if got := r.hub.state().assets; got != 3 {
		t.Fatalf("%d assets two minutes after the end of a match, want 3", got)
	}
	r.hub.apply([]matchRow{twin(conditionA, assetA1, 0), twin(conditionA, assetA2, later)}, true, now.Add(polyAfterEnd+2*time.Minute))
	untilIt(t, "the market that left is given up", said("unsubscribe", assetB1))
	untilIt(t, "the asset whose match ended is given up", said("unsubscribe", assetA2))
	if said("unsubscribe", assetA1)() {
		t.Fatal("the market that stays was given up")
	}
	if !r.has("poly-00", `"event":"unsubscribe"`) {
		t.Fatal("the tape does not say what was given up")
	}
}

func TestAMarketThatWasResolvedIsGivenUpAfterAWhileAndNotAskedForAgain(t *testing.T) {
	var mu sync.Mutex
	var asked []polyCommand
	url := polymarket(t, func(ctx context.Context, conn *websocket.Conn, _ int) {
		go polySay(ctx, conn, `{"event_type":"market_resolved","id":"1","market":"`+conditionA+`","assets_ids":["`+assetA1+`"],"winning_asset_id":"`+assetA1+`","winning_outcome":"Up"}`)
		answerPings(ctx, conn, func(command string) {
			mu.Lock()
			asked = append(asked, commandOf(t, command))
			mu.Unlock()
		})
	})
	r := recordWith(t, url, 200)
	rows := []matchRow{twin(conditionA, assetA1, 0), twin(conditionB, assetB1, 0)}
	now := time.UnixMilli(1_798_761_600_000)
	r.hub.apply(rows, true, now)
	untilIt(t, "the end of the market is on the tape", func() bool { return r.has("poly-00", "market_resolved") })
	untilIt(t, "the hub knows of it", func() bool {
		r.hub.mu.Lock()
		defer r.hub.mu.Unlock()
		_, over := r.hub.over[conditionA]
		return over
	})

	// What Polymarket still says about it right after the end is kept.
	r.hub.apply(rows, true, time.Now().Add(polyLinger/2))
	if got := r.hub.all()[0].size(); got != 2 {
		t.Fatalf("%d assets right after the end, want 2", got)
	}
	r.hub.apply(rows, true, time.Now().Add(2*polyLinger))
	untilIt(t, "the resolved market is given up", func() bool {
		mu.Lock()
		defer mu.Unlock()
		return slices.ContainsFunc(asked, func(c polyCommand) bool { return c.Operation == "unsubscribe" && slices.Contains(c.Assets, assetA1) })
	})
	r.hub.apply(rows, true, time.Now().Add(3*polyLinger))
	if got := r.hub.all()[0].size(); got != 1 {
		t.Fatalf("%d assets after the end, want 1", got)
	}
}

func TestAFullConnectionGetsAnotherOne(t *testing.T) {
	url := polymarket(t, func(ctx context.Context, conn *websocket.Conn, _ int) { answerPings(ctx, conn, nil) })
	r := recordWith(t, url, 2)
	r.hub.apply([]matchRow{twin(conditionA, assetA1, 0), twin(conditionA, assetA2, 0), twin(conditionB, assetB1, 0)}, true, time.Now())
	lines := r.hub.all()
	if len(lines) != 2 || lines[0].name != "poly-00" || lines[1].name != "poly-01" {
		t.Fatalf("three assets with room for two make %d connections", len(lines))
	}
	// Both assets of a market are on one connection: one frame can name both.
	if lines[0].size() != 2 || lines[1].size() != 1 {
		t.Fatalf("the connections hold %d and %d assets", lines[0].size(), lines[1].size())
	}
	untilIt(t, "both are connected", func() bool { return r.has("poly-00", "connected") && r.has("poly-01", "connected") })
}

func TestAMarketThatTheListNamesIsPutOnTheTape(t *testing.T) {
	book := func(asset string) string {
		return `[{"event_type":"book","market":"` + conditionB + `","asset_id":"` + asset + `","bids":[],"asks":[],"timestamp":"1","hash":""}]`
	}
	url := polymarket(t, func(ctx context.Context, conn *websocket.Conn, _ int) {
		answerPings(ctx, conn, func(command string) {
			if c := commandOf(t, command); c.Operation != "unsubscribe" {
				for _, asset := range c.Assets {
					polySay(ctx, conn, book(asset))
				}
			}
		})
	})
	list := filepath.Join(t.TempDir(), "match.jsonl")
	write := func(lines ...string) {
		// As the matcher has to write it: whole, under another name, then renamed.
		if err := os.WriteFile(list+".new", []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(list+".new", list); err != nil {
			t.Fatal(err)
		}
	}
	first := `{"condition_id":"` + conditionA + `","asset_id":"` + assetA1 + `","kalshi_ticker":"KXMADEUP-1","kind":"same","differs":"","why":"rule","checked_by":"rules","from_ts":1798761600000,"to_ts":0}`
	write(first)
	r := recordWith(t, url, 200)
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	go r.hub.keep(ctx, list, time.Millisecond)
	untilIt(t, "the first market is on the tape", func() bool { return r.has("poly-00", assetA1+`","bids"`) })

	write(first, `{"condition_id":"`+conditionB+`","asset_id":"`+assetB1+`","kalshi_ticker":"KXMADEUP-2","kind":"near","differs":"settles on another index","from_ts":1798761600000}`)
	untilIt(t, "the market that opened is on the tape", func() bool { return r.has("poly-00", assetB1+`","bids"`) })
	if state := r.hub.state(); state.problem != "" || state.rows != 2 || state.markets != 2 || state.assets != 2 {
		t.Fatalf("the hub says %+v", state)
	}
}

func TestOnlyTwinsOfTheListAreFollowed(t *testing.T) {
	now := time.UnixMilli(1_798_761_600_000)
	rows, whole, problem := parseMatch([]byte(strings.Join([]string{
		`{"condition_id":"` + conditionA + `","asset_id":"` + assetA1 + `","kalshi_ticker":"KXMADEUP-1","kind":"same"}`,
		``,
		`{"condition_id":"` + conditionB + `","asset_id":"` + assetB1 + `","kalshi_ticker":"KXMADEUP-2","kind":"no"}`,
		`{"condition_id":"` + conditionB + `","asset_id":"` + assetA2 + `","kalshi_ticker":"KXMADEUP-2","kind":"near","to_ts":1798671600000}`,
		`{"condition_id":"` + conditionB + `","asset_id":"` + assetB1 + `","kalshi_ticker":"KXMADEUP-2","kind":"near","to_ts":1798761540000}`,
	}, "\n")))
	if !whole || problem != "" || len(rows) != 4 {
		t.Fatalf("%d rows, whole %t, %q", len(rows), whole, problem)
	}
	var live []string
	for _, r := range rows {
		if r.live(now) {
			live = append(live, r.Asset)
		}
	}
	// Not the one that is no twin, and not the one whose match ended more than a day ago.
	if !slices.Equal(live, []string{assetA1, assetB1}) {
		t.Fatalf("followed: %v", live)
	}
}

// The matcher (apps/tape/match) writes the list and this recorder reads it. Neither may change the form alone.
func TestTheListIsReadAsTheMatcherWritesIt(t *testing.T) {
	now := time.UnixMilli(1_798_761_600_000)
	list := filepath.Join(t.TempDir(), "match.jsonl")
	err := match.WriteJSONL(list, []match.Row{
		{ConditionID: conditionA, AssetID: assetA1, KalshiTicker: "KXMADEUP-1", Kind: match.Same, Why: "made up", CheckedBy: "rule:updown",
			FromTS: now.UnixMilli(), ToTS: now.Add(15 * time.Minute).UnixMilli(), KalshiSide: "yes", Family: "updown", Outcome: "Up"},
		{ConditionID: conditionB, AssetID: assetB1, KalshiTicker: "KXMADEUP-2", Kind: match.Near, Differs: "settles on another index",
			FromTS: now.Add(-48 * time.Hour).UnixMilli(), ToTS: now.Add(-47 * time.Hour).UnixMilli()},
	})
	if err != nil {
		t.Fatal(err)
	}
	text, err := os.ReadFile(list)
	if err != nil {
		t.Fatal(err)
	}
	rows, whole, problem := parseMatch(text)
	if !whole || problem != "" || len(rows) != 2 {
		t.Fatalf("%d rows, whole %t, %q", len(rows), whole, problem)
	}
	want := matchRow{Condition: conditionA, Asset: assetA1, Kind: "same", To: now.Add(15 * time.Minute).UnixMilli()}
	if rows[0] != want || !rows[0].live(now) || rows[1].Kind != "near" || rows[1].live(now) {
		t.Fatalf("the rows are read as %+v", rows)
	}
}

func TestAMatchListThatCannotBeReadTakesNothingOut(t *testing.T) {
	good := `{"condition_id":"` + conditionA + `","asset_id":"` + assetA1 + `","kalshi_ticker":"KXMADEUP-1","kind":"same"}`
	for name, text := range map[string]string{
		"a line that is cut":       good + "\n" + `{"condition_id":"` + conditionB,
		"a row without an asset":   good + "\n" + `{"condition_id":"` + conditionB + `","kind":"same"}`,
		"an end in seconds":        good + "\n" + `{"condition_id":"` + conditionB + `","asset_id":"` + assetB1 + `","kind":"same","to_ts":1798761600}`,
		"an empty list":            "\n",
		"a kind that nobody knows": good + "\n" + `{"condition_id":"` + conditionB + `","asset_id":"` + assetB1 + `","kind":"maybe"}`,
	} {
		rows, whole, problem := parseMatch([]byte(text))
		if whole || problem == "" {
			t.Errorf("%s counts as a whole list", name)
		}
		if name != "an empty list" && (len(rows) != 1 || rows[0].Asset != assetA1) {
			t.Errorf("%s: the rows that can be read are %v", name, rows)
		}
	}

	url := polymarket(t, func(ctx context.Context, conn *websocket.Conn, _ int) { answerPings(ctx, conn, nil) })
	r := recordWith(t, url, 200)
	list := filepath.Join(t.TempDir(), "match.jsonl")
	other := `{"condition_id":"` + conditionB + `","asset_id":"` + assetB1 + `","kalshi_ticker":"KXMADEUP-2","kind":"same"}`
	if err := os.WriteFile(list, []byte(good+"\n"+other+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	go r.hub.keep(ctx, list, time.Millisecond)
	untilIt(t, "both markets are followed", func() bool { return r.hub.state().assets == 2 })
	stays := func(what string) {
		t.Helper()
		untilIt(t, "the hub says that "+what, func() bool { return r.hub.state().problem != "" })
		// The list is read every millisecond: what it would take out is out long before this ends.
		for range 20 {
			if state, size := r.hub.state(), r.hub.all()[0].size(); state.markets != 2 || state.assets != 2 || size != 2 {
				t.Fatalf("%s, and %d markets with %d assets are left, %d of them asked for: %+v", what, state.markets, state.assets, size, state)
			}
			time.Sleep(time.Millisecond)
		}
		now := time.Now()
		if h := lookAtPoly(now, now.Add(-time.Hour), r.hub.all(), r.hub.state(), now, 0, 0); h.OK {
			t.Fatalf("%s and the page says ok", what)
		}
	}
	// Written in place and read halfway: the first row is whole, the second one is cut.
	if err := os.WriteFile(list, []byte(good+"\n"+other[:40]), 0o600); err != nil {
		t.Fatal(err)
	}
	stays("the list is cut")
	if err := os.Remove(list); err != nil {
		t.Fatal(err)
	}
	untilIt(t, "the hub says that the list is gone", func() bool { return strings.Contains(r.hub.state().problem, "cannot be read: open") })
	stays("the list is gone")
}

func TestThePageOfPolymarketSaysWhatIsWrong(t *testing.T) {
	now := time.Now()
	started := now.Add(-time.Hour)
	well := matchState{rows: 2, markets: 1, assets: 2, read: now}
	idle := newPolyLine("poly-01", "")
	if h := lookAtPoly(now, started, []*polyLine{idle}, well, now, 0, 0); !h.OK {
		t.Fatalf("a connection with nothing to ask for is a problem: %v", h.Problems)
	}
	busy := newPolyLine("poly-00", "")
	busy.follow(conditionA, []string{assetA1})
	for name, h := range map[string]polyHealth{
		"a connection that is down":           lookAtPoly(now, started, []*polyLine{busy}, well, now, 0, 0),
		"a list of twins that names nothing":  lookAtPoly(now, started, nil, matchState{read: now}, now, 0, 0),
		"a list of twins that was never read": lookAtPoly(now, started, nil, matchState{rows: 2}, now, 0, 0),
		"a list of events that does not come": lookAtPoly(now, started, nil, well, now.Add(-3*polyListEvery-time.Minute), 0, 0),
		"a bucket that takes nothing":         lookAtPoly(now, started, nil, well, now, 3, now.Add(-11*time.Minute).UnixNano()),
	} {
		if h.OK {
			t.Errorf("%s and the page says ok", name)
		}
	}
	if h := lookAtPoly(now, started, nil, well, now, 3, now.UnixNano()); !h.OK || h.Markets != 1 || h.Assets != 2 {
		t.Fatalf("the page says %+v", h)
	}
}

func TestPolymarketSettingsNeedNoKey(t *testing.T) {
	env := map[string]string{"TAPE_BUCKET": "b", "AWS_REGION": "r", "TAPE_DIR": "/d", "TAPE_POLY_MATCH": "/d/match.jsonl"}
	s, err := readPolySettings(func(name string) string { return env[name] })
	if err != nil || s.perLine != 200 || s.port != 8788 || s.match != "/d/match.jsonl" {
		t.Fatalf("%+v, %v", s, err)
	}
	env["TAPE_POLY_ASSETS"], env["TAPE_HEALTH_PORT"] = "350", "8790"
	if s, err = readPolySettings(func(name string) string { return env[name] }); err != nil || s.perLine != 350 || s.port != 8790 {
		t.Fatalf("%+v, %v", s, err)
	}
	env["TAPE_POLY_ASSETS"] = "0"
	if _, err := readPolySettings(func(name string) string { return env[name] }); err == nil {
		t.Fatal("no asset on a connection and no complaint")
	}
	delete(env, "TAPE_POLY_ASSETS")
	delete(env, "TAPE_POLY_MATCH")
	if _, err := readPolySettings(func(name string) string { return env[name] }); err == nil || !strings.Contains(err.Error(), "TAPE_POLY_MATCH") {
		t.Fatalf("no list of twins and the complaint is %v", err)
	}
}
