package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// exchange is a stand-in: it hands each connection to `talk` and answers REST with `book`.
func exchange(t *testing.T, book string, talk func(ctx context.Context, conn *websocket.Conn, visit int)) *httptest.Server {
	t.Helper()
	var visits atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/book" {
			_, _ = w.Write([]byte(book))
			return
		}
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.CloseNow()
		talk(r.Context(), conn, int(visits.Add(1)))
	}))
	t.Cleanup(server.Close)
	return server
}

func say(ctx context.Context, conn *websocket.Conn, texts ...string) {
	for _, text := range texts {
		_ = conn.Write(ctx, websocket.MessageText, []byte(text))
	}
}

// listen runs a source until `enough` says so and gives what went on the tape, without the times.
func listen(t *testing.T, s *source, enough func(tape []string) bool) []string {
	t.Helper()
	ctx, stop := context.WithTimeout(context.Background(), 20*time.Second)
	defer stop()
	go s.run(ctx)
	var tape []string
	for f := range s.frames {
		tape = append(tape, string(f.data))
		if enough(tape) {
			stop()
		}
	}
	return tape
}

func has(tape []string, part string) bool {
	return slices.ContainsFunc(tape, func(line string) bool { return strings.Contains(line, part) })
}

func TestEveryWordOfAnExchangeIsKeptAsItCame(t *testing.T) {
	asked := make(chan string, 3)
	order := `{"data":{"id":1,"price_str":"51333.92"},"channel":"live_orders_btcusd","event":"order_created"}`
	server := exchange(t, "{\n\"microtimestamp\": \"7\", \"bids\": []}", func(ctx context.Context, conn *websocket.Conn, _ int) {
		for range 3 {
			_, data, err := conn.Read(ctx)
			if err != nil {
				return
			}
			asked <- string(data)
		}
		say(ctx, conn, order)
		<-ctx.Done()
	})
	s := bitstampSource("btcusd")
	s.url, s.book = server.URL, func(string) string { return server.URL + "/book" }
	tape := listen(t, s, func(tape []string) bool { return has(tape, "order_created") && has(tape, `"event":"book"`) })
	if !slices.Contains(tape, order) {
		t.Fatalf("the order is not on the tape as it came: %v", tape)
	}
	for _, channel := range []string{"live_trades_btcusd", "live_orders_btcusd", "diff_order_book_btcusd"} {
		if got := <-asked; !strings.Contains(got, channel) || !json.Valid([]byte(got)) {
			t.Fatalf("asked for %s, want %s", got, channel)
		}
	}
	for _, line := range tape {
		if strings.Contains(line, "\n") {
			t.Fatalf("a line break inside a line: %q", line)
		}
	}
	if !has(tape, `"microtimestamp":"7"`) {
		t.Fatalf("the whole book is not on the tape: %v", tape)
	}
	// Bitstamp's answer does not name the pair, so the note does.
	if book := notes(t, tape, "book"); len(book) == 0 || !has(tape, `"pair":"btcusd"`) {
		t.Fatalf("the whole book does not say whose it is: %v", tape)
	}
}

func TestItComesBackWhenTheExchangeAsksOrBreaks(t *testing.T) {
	server := exchange(t, "", func(ctx context.Context, conn *websocket.Conn, visit int) {
		switch visit {
		case 1:
			say(ctx, conn, `{"event":"bts:request_reconnect","channel":"","data":""}`)
			<-ctx.Done()
		case 2: // hangs up at once
		case 3: // says nothing
			<-ctx.Done()
		default:
			say(ctx, conn, `{"channel":"heartbeat"}`)
			<-ctx.Done()
		}
	})
	s := krakenSource("kraken-BTC", fixed("BTC/USD"))
	s.url, s.pause, s.silence = server.URL, time.Millisecond, 200*time.Millisecond
	tape := listen(t, s, func(tape []string) bool { return has(tape, "heartbeat") })
	breaks := 0
	for _, line := range tape {
		if strings.Contains(line, `"event":"disconnected"`) {
			breaks++
		}
	}
	if breaks < 3 {
		t.Fatalf("%d breaks on the tape, want 3: %v", breaks, tape)
	}
}

func TestARefusalShowsOnTheHealthPage(t *testing.T) {
	server := exchange(t, "", func(ctx context.Context, conn *websocket.Conn, _ int) {
		say(ctx, conn, `{"error":"Currency pair not supported","method":"subscribe","success":false}`)
		<-ctx.Done()
	})
	s := krakenSource("kraken-NOPE", fixed("NOPE/USD"))
	s.url, s.pause = server.URL, time.Millisecond
	listen(t, s, func(tape []string) bool { return has(tape, "disconnected") })
	h := lookAtCoins(time.Now(), time.Now(), []*source{s}, nil, 0, 0)
	if h.OK || !strings.Contains(strings.Join(h.Problems, " "), "Currency pair not supported") {
		t.Fatalf("the page says %+v", h)
	}
}

func TestAPriceIsNoRefusal(t *testing.T) {
	for _, text := range []string{
		`{"channel":"book","type":"update","data":[{"symbol":"BTC/USD","bids":[],"asks":[],"checksum":1}]}`,
		`{"method":"subscribe","result":{"channel":"book"},"success":true}`,
		`{"event":"bts:subscription_succeeded","channel":"live_trades_btcusd","data":{}}`,
	} {
		if why, pair, leave := heed([]byte(text)); why != "" || pair != "" || leave {
			t.Fatalf("%s counts as %q", text, why)
		}
	}
}

func TestTheBucketThatTakesNothingIsAProblem(t *testing.T) {
	now := time.Now()
	if h := lookAtCoins(now, now.Add(-time.Hour), nil, nil, 3, now.Add(-11*time.Minute).UnixNano()); h.OK {
		t.Fatal("three files wait for 11 minutes and the page says ok")
	}
	if h := lookAtCoins(now, now.Add(-time.Hour), nil, nil, 3, now.UnixNano()); !h.OK {
		t.Fatalf("the page says %v", h.Problems)
	}
}

// bookProblem is what the page says about a connected source an hour and a bit after `from`.
func bookProblem(s *source, from, now time.Time) string {
	s.stats.connected.Store(true)
	return strings.Join(lookAtCoins(now, from, []*source{s}, nil, 0, 0).Problems, " ")
}

func TestABookThatDoesNotComeIsAProblem(t *testing.T) {
	refusing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	}))
	defer refusing.Close()
	s := bitstampSource("btcusd")
	s.book, s.pause = func(string) string { return refusing.URL }, time.Millisecond
	var logged bytes.Buffer
	before := log.Writer()
	log.SetOutput(&logged)
	defer log.SetOutput(before)
	ctx, stop := context.WithTimeout(context.Background(), 20*time.Second)
	defer stop()
	ended := make(chan struct{})
	started := time.Now()
	go func() {
		defer close(ended)
		s.wholeBooks(ctx, s.wanted())
	}()
	if f := <-s.frames; !strings.Contains(string(f.data), `"event":"no book"`) {
		t.Fatalf("the tape says %s", f.data)
	}
	stop()
	for {
		select {
		case <-s.frames:
			continue
		case <-ended:
		}
		break
	}
	if said := logged.String(); !strings.Contains(said, "bitstamp-BTC: no full book: the book did not come: 403") {
		t.Fatalf("the log says %q", said)
	}
	if said := bookProblem(s, started, started.Add(time.Minute)); said != "" {
		t.Fatalf("after a minute the page says %q", said)
	}
	if said := bookProblem(s, started, started.Add(66*time.Minute)); !strings.Contains(said, "bitstamp-BTC has had no full book for 66 minutes") {
		t.Fatalf("with no book at all the page says %q", said)
	}
}

func TestABookAgesFromWhenItCame(t *testing.T) {
	server := exchange(t, `{"microtimestamp":"7"}`, nil)
	s := bitstampSource("btcusd")
	s.book = func(string) string { return server.URL + "/book" }
	s.wholeBooks(context.Background(), s.wanted())
	now := time.Now()
	long := now.Add(-24 * time.Hour)
	if said := bookProblem(s, long, now); said != "" {
		t.Fatalf("just after a book the page says %q", said)
	}
	if said := bookProblem(s, long, now.Add(66*time.Minute)); !strings.Contains(said, "no full book") {
		t.Fatalf("an hour and more after the last book the page says %q", said)
	}
	// Kraken sends its book on the socket, so there is none to miss.
	if said := bookProblem(krakenSource("kraken-BTC", fixed("BTC/USD")), long, now); said != "" {
		t.Fatalf("Kraken has no book to ask for, and the page says %q", said)
	}
}

func TestCoinSettingsNeedNoKalshiKey(t *testing.T) {
	env := map[string]string{"TAPE_BUCKET": "b", "AWS_REGION": "r", "TAPE_DIR": "/d",
		"TAPE_KRAKEN_PAIRS": " BTC/USD, USD/JPY ,PAXG/USD,", "TAPE_BITSTAMP_PAIRS": "btcusd, EURUSD", "TAPE_KRAKEN_TOKEN_CONNECTIONS": "2"}
	read := func() (coinSettings, error) { return readCoinSettings(func(name string) string { return env[name] }) }
	s, err := read()
	if err != nil || !slices.Equal(s.kraken, []string{"BTC/USD", "USD/JPY", "PAXG/USD"}) || !slices.Equal(s.bitstamp, []string{"btcusd", "eurusd"}) {
		t.Fatalf("%+v, %v", s, err)
	}
	var names []string
	for _, source := range coinSources(s, &tokenList{}) {
		names = append(names, source.name)
	}
	// `kraken-BTC` and `bitstamp-BTC` are the names that the tape has had from its first day.
	want := []string{"kraken-BTC", "kraken-USDJPY", "kraken-PAXG", "kraken-instrument", "kraken-tokens-00", "kraken-tokens-01", "bitstamp-BTC", "bitstamp-EUR"}
	if !slices.Equal(names, want) {
		t.Fatalf("streams %v, want %v", names, want)
	}
	for name, value := range map[string]string{
		"TAPE_COINS":                    "BTC",     // the setting of before: its message has to name the new ones
		"TAPE_KRAKEN_PAIRS":             "BTCUSD",  // not Kraken's spelling
		"TAPE_BITSTAMP_PAIRS":           "btc/usd", // not Bitstamp's
		"TAPE_KRAKEN_TOKEN_CONNECTIONS": "100",     // the streams have two digits
	} {
		old, had := env[name]
		env[name] = value
		if _, err := read(); err == nil || !strings.Contains(err.Error(), "TAPE_") {
			t.Fatalf("%s=%s and no complaint that names a setting: %v", name, value, err)
		}
		if delete(env, name); had {
			env[name] = old
		}
	}
	for text, good := range map[string]bool{"99": true, "0": true, "-1": false, "many": false} {
		env["TAPE_KRAKEN_TOKEN_CONNECTIONS"] = text
		if _, err := read(); (err == nil) != good {
			t.Fatalf("%s connections for tokens: %v", text, err)
		}
	}
	// The same pair twice would be two writers of one file.
	env["TAPE_BITSTAMP_PAIRS"] = "btcusd,BTCUSD"
	if _, err := read(); err == nil {
		t.Fatal("a pair twice and no complaint")
	}
	delete(env, "TAPE_KRAKEN_PAIRS")
	delete(env, "TAPE_BITSTAMP_PAIRS")
	delete(env, "TAPE_KRAKEN_TOKEN_CONNECTIONS")
	if _, err := read(); err == nil {
		t.Fatal("no pairs and no complaint")
	}
}

// krakenStandIn answers as Kraken's socket does: one answer for each symbol of a command, a `snapshot` for
// each book that is subscribed, and a heartbeat that never stops. It keeps what a connection holds, so a
// second `subscribe` is "Already subscribed" and an `unsubscribe` of nothing is "Subscription Not Found",
// in Kraken's own words of 31 December 2026. The frames are made up and hold no price.
type krakenStandIn struct {
	asked chan<- string
	// Pairs that Kraken does not have.
	unknown []string
	// Says so for one command of one pair. `nth` counts the commands with this method, channel and pair. nil: never.
	refuses func(method, channel, symbol string, nth int) bool
}

func answerAsKraken(asked chan<- string, unknown ...string) func(ctx context.Context, conn *websocket.Conn, visit int) {
	return krakenStandIn{asked: asked, unknown: unknown}.talk
}

func (k krakenStandIn) talk(ctx context.Context, conn *websocket.Conn, _ int) {
	go func() {
		for sleep(ctx, 10*time.Millisecond) {
			say(ctx, conn, `{"channel":"heartbeat"}`)
		}
	}()
	holds, times := map[string]bool{}, map[string]int{}
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		k.asked <- string(data)
		var command struct {
			Method string `json:"method"`
			Params struct {
				Channel string   `json:"channel"`
				Symbol  []string `json:"symbol"`
			} `json:"params"`
		}
		if err := json.Unmarshal(data, &command); err != nil {
			say(ctx, conn, `{"error":"not JSON","success":false}`)
			continue
		}
		for _, symbol := range command.Params.Symbol {
			subscription := command.Params.Channel + " " + symbol
			times[command.Method+" "+subscription]++
			refusal := ""
			switch {
			case slices.Contains(k.unknown, symbol), k.refuses != nil && k.refuses(command.Method, command.Params.Channel, symbol, times[command.Method+" "+subscription]):
				say(ctx, conn, fmt.Sprintf(`{"error":"Currency pair not supported %s","method":%q,"success":false,"symbol":%q}`, symbol, command.Method, symbol))
				continue
			case command.Method == "subscribe" && holds[subscription]:
				refusal = "Already subscribed"
			case command.Method == "unsubscribe" && !holds[subscription]:
				refusal = "Subscription Not Found"
			}
			if refusal != "" {
				// Kraken calls a refused `unsubscribe` a `subscribe` too.
				say(ctx, conn, fmt.Sprintf(`{"error":%q,"method":"subscribe","success":false,"symbol":%q}`, refusal, symbol))
				continue
			}
			holds[subscription] = command.Method == "subscribe"
			say(ctx, conn, fmt.Sprintf(`{"method":%q,"result":{"channel":%q,"symbol":%q},"success":true}`, command.Method, command.Params.Channel, symbol))
			if command.Method == "subscribe" && command.Params.Channel == "book" {
				say(ctx, conn, fmt.Sprintf(`{"channel":"book","type":"snapshot","data":[{"symbol":%q,"bids":[],"asks":[]}]}`, symbol))
			}
		}
	}
}

// wholeBooks counts Kraken's `snapshot` of one pair on the tape.
func wholeBooks(tape []string, pair string) (count int) {
	for _, line := range tape {
		if strings.Contains(line, `"type":"snapshot"`) && strings.Contains(line, fmt.Sprintf(`"symbol":%q`, pair)) {
			count++
		}
	}
	return count
}

// strikes gives a source an hour that the test strikes, in place of the clock's.
func strikes(s *source) (strike func()) {
	hours := make(chan struct{}, 8)
	s.hour = func(ctx context.Context, run func()) {
		for {
			select {
			case <-ctx.Done():
				return
			case <-hours:
				run()
			}
		}
	}
	return func() { hours <- struct{}{} }
}

func TestEveryPairOfAKrakenConnectionGetsAWholeBookAtEachFullHour(t *testing.T) {
	asked := make(chan string, 64)
	server := exchange(t, "", answerAsKraken(asked))
	var mu sync.Mutex
	listed := []string{"AAPLx/USD", "BRK.Bx/USD"}
	s := krakenSource("kraken-tokens-00", func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(listed)
	})
	s.url = server.URL
	strike := strikes(s)
	var once sync.Once
	tape := listen(t, s, func(tape []string) bool {
		if wholeBooks(tape, "AAPLx/USD") >= 1 && wholeBooks(tape, "BRK.Bx/USD") >= 1 {
			// Kraken lists a new token, and then the hour is full.
			once.Do(func() {
				mu.Lock()
				listed = append(listed, "NEWx/USD")
				mu.Unlock()
				strike()
			})
		}
		return wholeBooks(tape, "AAPLx/USD") >= 2 && wholeBooks(tape, "BRK.Bx/USD") >= 2 && wholeBooks(tape, "NEWx/USD") >= 1
	})
	for pair, want := range map[string]int{"AAPLx/USD": 2, "BRK.Bx/USD": 2, "NEWx/USD": 1} {
		if got := wholeBooks(tape, pair); got != want {
			t.Fatalf("%d whole books of %s, want %d: %v", got, pair, want, tape)
		}
	}
	close(asked)
	var commands []string
	for command := range asked {
		if !json.Valid([]byte(command)) {
			t.Fatalf("Kraken was told something that is no JSON: %s", command)
		}
		commands = append(commands, command)
	}
	for _, want := range []string{
		`{"method":"subscribe","params":{"channel":"trade","symbol":["AAPLx/USD","BRK.Bx/USD"],"snapshot":true}}`,
		// 1000 is the deepest book without a key.
		`{"method":"subscribe","params":{"channel":"book","symbol":["AAPLx/USD","BRK.Bx/USD"],"depth":1000}}`,
		`{"method":"unsubscribe","params":{"channel":"book","symbol":["AAPLx/USD","BRK.Bx/USD"],"depth":1000}}`,
		// Trades of the old pairs go on. Only the new pair is asked for.
		`{"method":"subscribe","params":{"channel":"trade","symbol":["NEWx/USD"],"snapshot":true}}`,
		`{"method":"subscribe","params":{"channel":"book","symbol":["AAPLx/USD","BRK.Bx/USD","NEWx/USD"],"depth":1000}}`,
	} {
		if !slices.Contains(commands, want) {
			t.Fatalf("Kraken was not told %s, only %v", want, commands)
		}
	}
	if has(tape, `"event":"disconnected"`) {
		t.Fatalf("the hour broke the connection: %v", tape)
	}
}

func TestBitstampsWholeBookComesAgainAtEachFullHourAndNamesItsPair(t *testing.T) {
	server := exchange(t, `{"microtimestamp":"7","bids":[],"asks":[]}`, func(ctx context.Context, conn *websocket.Conn, _ int) {
		<-ctx.Done()
	})
	s := bitstampSource("paxgusd")
	s.url, s.book = server.URL, func(pair string) string { return server.URL + "/book?" + pair }
	strike := strikes(s)
	var once sync.Once
	tape := listen(t, s, func(tape []string) bool {
		if has(tape, `"event":"book"`) {
			once.Do(strike)
		}
		return len(notes(t, tape, "book")) >= 2
	})
	// One when the connection is made, one at the full hour.
	if books := len(notes(t, tape, "book")); books != 2 {
		t.Fatalf("%d whole books on the tape, want one at the start and one at the full hour: %v", books, tape)
	}
	for _, line := range tape {
		if strings.Contains(line, `"event":"book"`) && !strings.Contains(line, `"pair":"paxgusd"`) {
			t.Fatalf("a whole book that does not say whose it is: %s", line)
		}
	}
}

// Gold on Bitstamp can go minutes without an order. Its connection is alive all the same.
func TestAPairThatNobodyTradesDoesNotCountAsSilent(t *testing.T) {
	server := exchange(t, `{"microtimestamp":"7","bids":[],"asks":[]}`, func(ctx context.Context, conn *websocket.Conn, _ int) {
		for {
			_, data, err := conn.Read(ctx)
			if err != nil {
				return
			}
			// As Bitstamp answers: only when it is asked.
			if string(data) == `{"event":"bts:heartbeat"}` {
				say(ctx, conn, `{"event":"bts:heartbeat","channel":"","data":{"status":"success"}}`)
			}
		}
	})
	s := bitstampSource("paxgusd")
	s.url, s.book = server.URL, func(string) string { return server.URL + "/book" }
	// Two seconds, so that a slow machine does not break the connection by itself.
	s.silence, s.beat, s.settling, s.pause = 2*time.Second, 100*time.Millisecond, 0, time.Millisecond
	var page coinHealth
	alive := func(tape []string) (answers int) {
		for _, line := range tape {
			if strings.Contains(line, `"status":"success"`) {
				answers++
			}
		}
		return answers
	}
	tape := listen(t, s, func(tape []string) bool {
		// 25 answers are two and a half seconds without a word about the market: longer than `silence`.
		if alive(tape) >= 25 && page.Lines == nil {
			page = lookAtCoins(time.Now(), time.Now(), []*source{s}, nil, 0, 0)
		}
		return page.Lines != nil || has(tape, `"event":"disconnected"`)
	})
	if has(tape, `"event":"disconnected"`) {
		t.Fatalf("a quiet pair counts as a broken connection: %v", tape)
	}
	if !page.OK || !page.Complete {
		t.Fatalf("a quiet pair is a problem on the health page: %+v", page)
	}
}

func TestAPairThatKrakenRefusesDoesNotStopTheOthersOfItsConnection(t *testing.T) {
	asked := make(chan string, 64)
	server := exchange(t, "", answerAsKraken(asked, "GONEx/USD"))
	s := krakenSource("kraken-tokens-00", fixed("AAPLx/USD", "GONEx/USD"))
	s.url, s.settling = server.URL, 0
	strike := strikes(s)
	var once sync.Once
	var page coinHealth
	tape := listen(t, s, func(tape []string) bool {
		if wholeBooks(tape, "AAPLx/USD") >= 1 {
			once.Do(strike)
		}
		// After the hour: the refused pair was asked for again and refused again, the other has its second whole book.
		if wholeBooks(tape, "AAPLx/USD") >= 2 && s.stats.connected.Load() && page.Lines == nil {
			if h := lookAtCoins(time.Now(), time.Now(), []*source{s}, nil, 0, 0); len(h.Missing) > 0 {
				page = h
			}
		}
		return page.Lines != nil
	})
	if has(tape, `"event":"disconnected"`) {
		t.Fatalf("one refused pair broke the connection of the others: %v", tape)
	}
	if !page.OK || page.Complete || !strings.Contains(strings.Join(page.Missing, " "), "GONEx/USD") || !strings.Contains(strings.Join(page.Missing, " "), "Currency pair not supported") {
		t.Fatalf("the page has to be ok, not complete, and name the pair and Kraken's reason: %+v", page)
	}
	close(asked)
	again := 0
	for command := range asked {
		// The book of a refused pair is not there to be given up: Kraken would refuse that too.
		if strings.Contains(command, `"unsubscribe"`) && strings.Contains(command, "GONEx/USD") {
			t.Fatalf("gave up a book that Kraken never gave: %s", command)
		}
		if strings.Contains(command, `"subscribe"`) && strings.Contains(command, `"trade"`) && strings.Contains(command, "GONEx/USD") {
			again++
		}
	}
	if again < 2 {
		t.Fatalf("the refused pair was asked for %d times, want again at the full hour", again)
	}
}

func TestABitstampBookThatDoesNotComeShowsAsMissing(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/book" {
			http.NotFound(w, r)
			return
		}
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer conn.CloseNow()
		<-r.Context().Done()
	}))
	t.Cleanup(server.Close)
	// Bitstamp's socket accepts any name of a channel and then says nothing. Only the book over REST tells.
	s := bitstampSource("nopeusd")
	s.url, s.book, s.pause = server.URL, func(string) string { return server.URL + "/book" }, time.Millisecond
	var page coinHealth
	listen(t, s, func(tape []string) bool {
		page = lookAtCoins(time.Now(), time.Now(), []*source{s}, nil, 0, 0)
		return has(tape, `"event":"no book"`) && len(page.Missing) > 0
	})
	if page.Complete || !strings.Contains(strings.Join(page.Missing, " "), "nopeusd") {
		t.Fatalf("a pair without a whole book has to show as missing: %+v", page)
	}
}

func TestKrakensListOfTokensIsSharedOutAndKeptWhenItDoesNotCome(t *testing.T) {
	var answer atomic.Value
	var all []string
	rows := map[string]map[string]string{}
	for i := range 40 {
		// Made-up names in Kraken's form: `wsname` is what its socket calls the pair.
		pair := fmt.Sprintf("T%02dx/USD", i)
		all = append(all, pair)
		rows[strings.ReplaceAll(pair, "/", "")] = map[string]string{"wsname": pair, "aclass_base": "tokenized_asset", "status": "online"}
	}
	good, _ := json.Marshal(map[string]any{"error": []string{}, "result": rows})
	answer.Store(string(good))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if text := answer.Load().(string); text != "" {
			_, _ = w.Write([]byte(text))
			return
		}
		w.WriteHeader(http.StatusBadGateway)
	}))
	t.Cleanup(server.Close)
	list := &tokenList{address: server.URL}
	now := time.Now()
	if h := lookAtCoins(now, now, nil, list, 0, 0); h.OK {
		t.Fatal("no list of tokens yet, so no token is recorded, and the page says ok")
	}
	if err := list.read(context.Background()); err != nil {
		t.Fatal(err)
	}
	shared := func() (got []string) {
		const parts = 4
		for part := range parts {
			mine := list.share(part, parts)()
			if len(mine) == 0 {
				t.Fatalf("connection %d of %d has no pair of 40", part, parts)
			}
			for _, pair := range mine {
				// The same rule as for Kalshi's books: a pair stays in its stream when the list changes.
				if shardOf(pair, parts) != part {
					t.Fatalf("%s is on connection %d", pair, part)
				}
			}
			got = append(got, mine...)
		}
		sort.Strings(got)
		return got
	}
	if got := shared(); !slices.Equal(got, all) {
		t.Fatalf("the connections hold %v, want each of %v once", got, all)
	}
	if h := lookAtCoins(now, now, nil, list, 0, 0); !h.OK || !h.Complete {
		t.Fatalf("the list came and the page says %+v", h)
	}
	for _, broken := range []string{"", `{"error":["EGeneral:Internal error"],"result":{}}`,
		// An error beside some pairs: the rest of the list may be missing.
		`{"error":["EGeneral:Internal error"],"result":{"T00xUSD":{"wsname":"T00x/USD"}}}`, `{"error":[],"result":{}}`, `<html>`} {
		answer.Store(broken)
		if err := list.read(context.Background()); err == nil {
			t.Fatalf("%q counts as a list", broken)
		}
		// A list that does not come takes no pair away.
		if got := shared(); !slices.Equal(got, all) {
			t.Fatalf("after %q the connections hold %v", broken, got)
		}
		if h := lookAtCoins(now, now, nil, list, 0, 0); !h.OK || h.Complete || len(h.Missing) != 1 {
			t.Fatalf("an old list still records, but new tokens may be missing: %+v", h)
		}
	}
}

// Seen on Kraken: an `unsubscribe` of `instrument` that does not name the tokens is refused.
func TestKrakensInstrumentsAreGivenUpAsTheyWereAskedFor(t *testing.T) {
	s := krakenInstruments()
	hourly := s.again(nil, nil, nil)
	want := []string{
		`{"method":"unsubscribe","params":{"channel":"instrument","include_tokenized_assets":true}}`,
		`{"method":"subscribe","params":{"channel":"instrument","include_tokenized_assets":true,"snapshot":true}}`,
	}
	if !slices.Equal(hourly, want) || !slices.Equal(s.subscribe(nil), want[1:]) {
		t.Fatalf("Kraken is told %v at the full hour, want %v", hourly, want)
	}
}

// Kraken's own words, with made-up pairs. Only a pair that Kraken does not have may stay refused on a
// connection that goes on.
func TestOnlyAPairThatKrakenDoesNotHaveStaysRefusedOnItsConnection(t *testing.T) {
	why, pair, leave := heed([]byte(`{"error":"Currency pair not supported GONEx/USD","method":"subscribe","success":false,"symbol":"GONEx/USD"}`))
	if pair != "GONEx/USD" || leave || !strings.Contains(why, "Currency pair not supported") {
		t.Fatalf("%q, %q, %t", why, pair, leave)
	}
	for _, text := range []string{
		// The book of this pair was not given up, so it would get no whole book at this hour.
		`{"error":"Already subscribed","method":"subscribe","success":false,"symbol":"AAPLx/USD"}`,
		// Kraken's answer to an `unsubscribe` that it refuses.
		`{"error":"Subscription Not Found","method":"subscribe","success":false,"symbol":"AAPLx/USD"}`,
		`{"error":"Subscription Not Found","method":"subscribe","success":false}`,
	} {
		if why, pair, leave := heed([]byte(text)); why == "" || pair != "" || !leave {
			t.Fatalf("%s needs a new connection, got %q, %q, %t", text, why, pair, leave)
		}
	}
}

func TestARefusalOfAPairThatIsNoLongerWantedIsNothingMissing(t *testing.T) {
	s := krakenSource("kraken-tokens-00", fixed("AAPLx/USD"))
	s.held = s.wanted()
	if leave := s.refuse("GONEx/USD", "refused: Currency pair not supported GONEx/USD"); leave || len(s.missing()) != 0 {
		t.Fatalf("a pair that left the list counts as missing: %v, leave %t", s.missing(), leave)
	}
	if leave := s.refuse("AAPLx/USD", "refused: Currency pair not supported AAPLx/USD"); !leave || len(s.missing()) != 1 {
		t.Fatalf("the only pair of a connection is refused: %v, leave %t", s.missing(), leave)
	}
}

// tokenServer is a stand-in for Kraken's REST list of tokens. `answer` gives the pairs for the nth request, or
// none for a list that does not come. The names are made up.
func tokenServer(t *testing.T, answer func(nth int) []string) *httptest.Server {
	t.Helper()
	var asked atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		pairs := answer(int(asked.Add(1)))
		if len(pairs) == 0 {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		rows := map[string]map[string]string{}
		for _, pair := range pairs {
			rows[strings.ReplaceAll(pair, "/", "")] = map[string]string{"wsname": pair}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"error": []string{}, "result": rows})
	}))
	t.Cleanup(server.Close)
	return server
}

func TestKrakensListOfTokensIsReadAgainSoThatANewTokenIsFound(t *testing.T) {
	server := tokenServer(t, func(nth int) []string {
		if nth < 3 {
			return []string{"AAPLx/USD"}
		}
		return []string{"AAPLx/USD", "NEWx/USD"}
	})
	list := &tokenList{address: server.URL, every: time.Millisecond, again: time.Hour}
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	go list.keep(ctx)
	until(t, func() bool { return slices.Equal(list.share(0, 1)(), []string{"AAPLx/USD", "NEWx/USD"}) })
}

// One request that fails must not look like ten minutes without the list: five such minutes mail the owner.
func TestAListOfTokensThatDidNotComeIsAskedForAgainWithinSeconds(t *testing.T) {
	list := &tokenList{every: tokensEvery, again: tokensAgain}
	if wait := list.wait(0, 1); wait != 10*time.Minute {
		t.Fatalf("after a list that came, the next is read in %s, want ten minutes", wait)
	}
	// The same after the first list and after the hundredth: `keep` counts only the failures in a row.
	for failures, most := range map[int]time.Duration{1: 2 * time.Second, 2: 4 * time.Second, 100: time.Minute} {
		if wait := list.wait(failures, 1); wait <= 0 || wait > most {
			t.Fatalf("after %d failures the list is asked for again in %s, want at most %s", failures, wait, most)
		}
	}
	// Never later than a list that came would be read again.
	if wait := (&tokenList{every: time.Second, again: time.Minute}).wait(1, 1); wait != time.Second {
		t.Fatalf("a failure makes the next reading later: %s", wait)
	}

	// `keep` with the real ten minutes: the list fails once, at the start, and the page is well within the test's time.
	server := tokenServer(t, func(nth int) []string {
		if nth == 1 {
			return nil
		}
		return []string{"AAPLx/USD"}
	})
	list = &tokenList{address: server.URL, every: tokensEvery, again: time.Millisecond}
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	go list.keep(ctx)
	until(t, func() bool {
		h := lookAtCoins(time.Now(), time.Now(), nil, list, 0, 0)
		return h.OK && h.Complete
	})

	// A failure after a list that came: the old list stays, and the readings go on.
	server = tokenServer(t, func(nth int) []string {
		if nth == 2 {
			return nil
		}
		// The earlier pairs stay. A list of `T3x/USD` alone is replaced a millisecond later, and `until`, which
		// looks once a millisecond, can miss it.
		var pairs []string
		for n := range nth {
			pairs = append(pairs, fmt.Sprintf("T%dx/USD", n+1))
		}
		return pairs
	})
	list = &tokenList{address: server.URL, every: time.Millisecond, again: time.Millisecond}
	go list.keep(ctx)
	until(t, func() bool { return slices.Contains(list.share(0, 1)(), "T3x/USD") })
}

func TestTheRecorderReadsKrakensListOnlyWhenTokensAreWanted(t *testing.T) {
	var asked atomic.Int64
	server := tokenServer(t, func(nth int) []string {
		asked.Store(int64(nth))
		return []string{"AAPLx/USD", "SPYx/USD", "QQQx/USD"}
	})
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	set := coinSettings{kraken: []string{"BTC/USD"}}
	if tokens := followTokens(ctx, set, server.URL); tokens != nil || asked.Load() != 0 {
		t.Fatalf("no token is wanted, and the list is %v after %d requests", tokens, asked.Load())
	}
	set.tokenConnections = 2
	tokens := followTokens(ctx, set, server.URL)
	if tokens.every != tokensEvery || tokens.again != tokensAgain {
		t.Fatalf("the list is read every %s, and %s after a failure", tokens.every, tokens.again)
	}
	// Nobody else reads the list: the connections for tokens get their pairs from this one.
	until(t, func() bool {
		var held []string
		for _, s := range coinSources(set, tokens) {
			if strings.HasPrefix(s.name, "kraken-tokens-") {
				held = append(held, s.wanted()...)
			}
		}
		sort.Strings(held)
		return slices.Equal(held, []string{"AAPLx/USD", "QQQx/USD", "SPYx/USD"})
	})
}

func TestAllConnectionsToOneExchangeShareOneLimitOfNewConnections(t *testing.T) {
	set := coinSettings{kraken: []string{"BTC/USD", "USD/JPY"}, bitstamp: []string{"btcusd", "eurusd"}, tokenConnections: 2}
	gates := map[string]*dialGate{}
	// The named pairs go first, in the order of the lists, and the tokens last.
	ranks := map[string]int{"kraken-BTC": 0, "kraken-USDJPY": 1, "kraken-instrument": 2, "kraken-tokens-00": 3, "kraken-tokens-01": 4, "bitstamp-BTC": 0, "bitstamp-EUR": 1}
	for _, s := range coinSources(set, &tokenList{}) {
		if want, found := ranks[s.name]; !found || s.rank != want {
			t.Fatalf("%s goes as number %d, want %d", s.name, s.rank, want)
		}
		exchange, _, _ := strings.Cut(s.name, "-")
		if first, found := gates[exchange]; found && first != s.gate {
			t.Fatalf("%s opens its connections past the limit of the others on %s", s.name, exchange)
		}
		gates[exchange] = s.gate
	}
	if len(gates) != 2 || gates["kraken"] == gates["bitstamp"] {
		t.Fatalf("each exchange counts its own connections: %v", gates)
	}
}

func TestANewConnectionWaitsForItsTurn(t *testing.T) {
	var visits atomic.Int64
	server := exchange(t, "", func(ctx context.Context, _ *websocket.Conn, _ int) {
		visits.Add(1)
		<-ctx.Done()
	})
	s := krakenSource("kraken-BTC", fixed("BTC/USD"))
	// Every turn of the next hour is taken.
	busy := time.Now().Add(time.Hour)
	s.url, s.gate.next = server.URL, busy
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	ended := make(chan error, 1)
	go func() { ended <- s.connect(ctx, s.wanted()) }()
	until(t, func() bool {
		s.gate.mu.Lock()
		defer s.gate.mu.Unlock()
		return s.gate.waiting[s.rank]
	})
	// It is in the line, and its turn is an hour from now. A moment for a connection that does not wait to show.
	time.Sleep(50 * time.Millisecond)
	stop()
	if err := <-ended; err == nil || visits.Load() != 0 || len(s.frames) != 0 {
		t.Fatalf("a connection went out before its turn: %d at the exchange, %d lines on the tape, %v", visits.Load(), len(s.frames), err)
	}
}

func TestAConnectionWithoutAPairWaitsForOneAndIsNoProblem(t *testing.T) {
	asked := make(chan string, 64)
	var visits atomic.Int64
	talk := answerAsKraken(asked)
	server := exchange(t, "", func(ctx context.Context, conn *websocket.Conn, visit int) {
		visits.Add(1)
		talk(ctx, conn, visit)
	})
	// Kraken's list of tokens has not come at the first three looks.
	var looks, visitsWithoutAPair atomic.Int64
	s := krakenSource("kraken-tokens-00", func() []string {
		if looks.Add(1) <= 3 {
			visitsWithoutAPair.Store(visits.Load())
			return nil
		}
		return []string{"AAPLx/USD"}
	})
	s.url, s.pause = server.URL, time.Millisecond
	if h := lookAtCoins(time.Now(), time.Now(), []*source{s}, nil, 0, 0); !h.OK || !h.Complete {
		t.Fatalf("a connection that has no pair to hold is not one that fails: %+v", h)
	}
	looks.Store(0)
	tape := listen(t, s, func(tape []string) bool { return wholeBooks(tape, "AAPLx/USD") >= 1 })
	if visitsWithoutAPair.Load() != 0 {
		t.Fatal("a connection was made for no pair")
	}
	if wholeBooks(tape, "AAPLx/USD") != 1 || has(tape, `"event":"disconnected"`) {
		t.Fatalf("the pair that came is not recorded: %v", tape)
	}
	close(asked)
	for command := range asked {
		if !strings.Contains(command, "AAPLx/USD") {
			t.Fatalf("Kraken was asked for no pair: %s", command)
		}
	}
	// A connection that has pairs, or needs none, and is down: that is a problem.
	instruments := krakenInstruments()
	if h := lookAtCoins(time.Now(), time.Now(), []*source{s, instruments}, nil, 0, 0); h.OK || len(h.Problems) != 2 {
		t.Fatalf("two connections are down and the page says %+v", h)
	}
}

func TestAListThatIsEmptyAtTheFullHourTakesNoPairAway(t *testing.T) {
	listed := []string{"AAPLx/USD", "SPYx/USD"}
	s := krakenSource("kraken-tokens-00", func() []string { return listed })
	s.held = s.wanted()
	// The list did not come.
	listed = nil
	held, _, wanted := s.nextHour()
	if want := []string{"AAPLx/USD", "SPYx/USD"}; !slices.Equal(held, want) || !slices.Equal(wanted, want) {
		t.Fatalf("at the full hour it gives up %v and asks for %v, want both %v", held, wanted, want)
	}
	// And the hour after that, it still holds them.
	if held, _, wanted := s.nextHour(); len(held) != 2 || len(wanted) != 2 {
		t.Fatalf("an hour later it gives up %v and asks for %v", held, wanted)
	}
}

// The alarms of the machine read the first two pages: tape-heartbeat.sh asks for exactly these paths. The third is for
// terraform/live/platform/up.mjs.
func TestThePagesSayWhetherAllIsRecordedAndWhetherEveryPairIs(t *testing.T) {
	free, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := free.Addr().(*net.TCPAddr).Port
	free.Close()
	s := krakenSource("kraken-tokens-00", fixed("AAPLx/USD", "GONEx/USD"))
	s.stats.connected.Store(true)
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	go reportCoins(ctx, coinSettings{port: port}, []*source{s}, nil, &store{})
	get := func(path string) (status int, page coinHealth) {
		t.Helper()
		var answer *http.Response
		until(t, func() bool {
			answer, err = http.Get(fmt.Sprintf("http://127.0.0.1:%d%s", port, path))
			return err == nil
		})
		defer answer.Body.Close()
		if answer.StatusCode != http.StatusNotFound {
			if err := json.NewDecoder(answer.Body).Decode(&page); err != nil {
				t.Fatal(err)
			}
		}
		return answer.StatusCode, page
	}
	for _, path := range []string{"/health", "/health/complete"} {
		if status, page := get(path); status != http.StatusOK || !page.OK || !page.Complete {
			t.Fatalf("all is recorded, and %s answers %d with %+v", path, status, page)
		}
	}
	// One pair is refused: the sign of life stays, and the other page tells.
	s.held = s.wanted()
	s.refuse("GONEx/USD", "refused: Currency pair not supported GONEx/USD")
	if status, page := get("/health"); status != http.StatusOK || !page.OK {
		t.Fatalf("a refused pair takes the sign of life away: %d, %+v", status, page)
	}
	if status, page := get("/health/whole"); status != http.StatusServiceUnavailable || len(page.Lacking) != 1 {
		t.Fatalf("a source that has heard nothing is not whole: %d, %+v", status, page)
	}
	// Five minutes later it has its books. The refused pair holds no upgrade up.
	s.stats.since.Store(time.Now().Add(-5 * time.Minute).UnixNano())
	if h := lookAtCoins(time.Now(), time.Now().Add(-5*time.Minute), []*source{s}, nil, 0, 0); len(h.Lacking) != 0 || len(h.Missing) == 0 {
		t.Fatalf("after five minutes: %+v", h)
	}
	s.stats.since.Store(time.Now().UnixNano())
	if h := lookAtCoins(time.Now(), time.Now().Add(-time.Hour), []*source{s}, nil, 0, 0); len(h.Lacking) != 1 {
		t.Fatalf("a connection that just began is not whole: %+v", h)
	}
	// Bitstamp's book comes over REST: one of the connection before does not count.
	b := bitstampSource("btcusd")
	b.stats.connected.Store(true)
	b.stats.since.Store(time.Now().Add(-5 * time.Minute).UnixNano())
	for ago, lacking := range map[time.Duration]int{time.Minute: 0, 10 * time.Minute: 1} {
		b.booked.Store(time.Now().Add(-ago).UnixNano())
		if h := lookAtCoins(time.Now(), time.Now().Add(-time.Hour), []*source{b}, nil, 0, 0); len(h.Lacking) != lacking {
			t.Fatalf("its book came %s ago: %+v", ago, h)
		}
	}
	if status, page := get("/health/complete"); status != http.StatusServiceUnavailable || page.Complete || !strings.Contains(strings.Join(page.Missing, " "), "GONEx/USD") {
		t.Fatalf("a refused pair has to answer 503 and be named: %d, %+v", status, page)
	}
	// The connection is down: no sign of life.
	s.stats.connected.Store(false)
	if status, page := get("/health"); status != http.StatusServiceUnavailable || page.OK {
		t.Fatalf("a connection is down, and /health answers %d with %+v", status, page)
	}
}

// Kraken's refusal names the pair and not the channel. Its answer to a `subscribe` that it takes names both.
func TestOnlyKrakensOwnWordSaysThatAPairHasItsTrades(t *testing.T) {
	// The form of docs.kraken.com/api/docs/websocket-v2/trade, with a made-up pair.
	given := `{"method":"subscribe","result":{"channel":"trade","snapshot":true,"symbol":"AAPLx/USD"},"success":true,"time_in":"2026-12-31T09:21:10.428340Z","time_out":"2026-12-31T09:21:10.428375Z"}`
	if pair := tradesGiven([]byte(given)); pair != "AAPLx/USD" {
		t.Fatalf("Kraken gives the trades of AAPLx/USD, heard %q", pair)
	}
	for _, text := range []string{
		`{"method":"subscribe","result":{"channel":"book","depth":1000,"snapshot":true,"symbol":"AAPLx/USD"},"success":true}`,
		`{"method":"unsubscribe","result":{"channel":"trade","symbol":"AAPLx/USD"},"success":true}`,
		`{"error":"Already subscribed","method":"subscribe","success":false,"symbol":"AAPLx/USD"}`,
		`{"channel":"trade","type":"update","data":[{"symbol":"AAPLx/USD","side":"buy","trade_id":1}]}`,
		`{"channel":"heartbeat"}`,
	} {
		if pair := tradesGiven([]byte(text)); pair != "" {
			t.Fatalf("%s counts as the trades of %q", text, pair)
		}
	}
}

// hours runs a Kraken connection through full hours. `before` is called ahead of each strike, with the
// number of the hour from 1, and the run ends when every pair has its whole books of `want`.
func hours(t *testing.T, s *source, want map[string]int, before func(hour int)) []string {
	t.Helper()
	strike := strikes(s)
	struck := 0
	return listen(t, s, func(tape []string) bool {
		if has(tape, `"event":"disconnected"`) {
			return true
		}
		// The first pair is on the list at every hour: its books count the hours that are done.
		if wholeBooks(tape, "AAPLx/USD") == struck+1 && struck+1 < want["AAPLx/USD"] {
			struck++
			before(struck)
			strike()
		}
		for pair, books := range want {
			if wholeBooks(tape, pair) < books {
				return false
			}
		}
		return true
	})
}

// Seen on Kraken on 31 December 2026: trades that are asked for twice are "Already subscribed", and that
// answer costs the connection, with up to 58 pairs.
func TestATokenThatLeavesKrakensListAndComesBackKeepsItsConnection(t *testing.T) {
	asked := make(chan string, 64)
	server := exchange(t, "", answerAsKraken(asked))
	var mu sync.Mutex
	listed := []string{"AAPLx/USD", "BACKx/USD"}
	s := krakenSource("kraken-tokens-00", func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(listed)
	})
	s.url = server.URL
	want := map[string]int{"AAPLx/USD": 3, "BACKx/USD": 2}
	tape := hours(t, s, want, func(hour int) {
		mu.Lock()
		defer mu.Unlock()
		// Gone at the first full hour, back at the second.
		listed = [][]string{{"AAPLx/USD"}, {"AAPLx/USD", "BACKx/USD"}}[hour-1]
	})
	if has(tape, `"event":"disconnected"`) || has(tape, `"success":false`) {
		t.Fatalf("a token that came back broke the connection of the others: %v", tape)
	}
	for pair, books := range want {
		if got := wholeBooks(tape, pair); got != books {
			t.Fatalf("%d whole books of %s, want %d: %v", got, pair, books, tape)
		}
	}
	close(asked)
	trades := 0
	for command := range asked {
		if strings.Contains(command, `"channel":"trade"`) && strings.Contains(command, "BACKx/USD") {
			trades++
		}
	}
	// Its trades went on while it was off the list, so they are asked for once.
	if trades != 1 {
		t.Fatalf("the trades of the token were asked for %d times, want once", trades)
	}
}

func TestAPairThatLosesItsBookAtAFullHourKeepsItsTradesAndItsConnection(t *testing.T) {
	asked := make(chan string, 64)
	// Kraken refuses the book of one pair at the first full hour, and gives it again at the second.
	kraken := krakenStandIn{asked: asked, refuses: func(method, channel, symbol string, nth int) bool {
		return method == "subscribe" && channel == "book" && symbol == "LATEx/USD" && nth == 2
	}}
	server := exchange(t, "", kraken.talk)
	s := krakenSource("kraken-tokens-00", fixed("AAPLx/USD", "LATEx/USD"))
	s.url = server.URL
	var refused []string
	want := map[string]int{"AAPLx/USD": 3, "LATEx/USD": 2}
	tape := hours(t, s, want, func(hour int) {
		if hour == 2 {
			// The refusal comes after the book of the other pair.
			until(t, func() bool { return len(s.missing()) > 0 })
			refused = s.missing()
		}
	})
	if has(tape, `"event":"disconnected"`) || has(tape, "Already subscribed") {
		t.Fatalf("a pair that lost its book broke the connection of the others: %v", tape)
	}
	if len(refused) != 1 || !strings.Contains(refused[0], "LATEx/USD") {
		t.Fatalf("during the hour without its book the pair has to show as missing: %v", refused)
	}
	for pair, books := range want {
		if got := wholeBooks(tape, pair); got != books {
			t.Fatalf("%d whole books of %s, want %d: %v", got, pair, books, tape)
		}
	}
	if missing := s.missing(); len(missing) != 0 {
		t.Fatalf("the book came back and the pair still shows as missing: %v", missing)
	}
}

// secondVisit runs a Kraken connection whose first visit ends when `over` says so. `first` and `second` answer.
func secondVisit(t *testing.T, s *source, first, second krakenStandIn, over <-chan struct{}) {
	t.Helper()
	server := exchange(t, "", func(ctx context.Context, conn *websocket.Conn, visit int) {
		if visit > 1 {
			second.talk(ctx, conn, visit)
			return
		}
		go func() {
			<-over
			conn.CloseNow()
		}()
		first.talk(ctx, conn, visit)
	})
	s.url, s.pause = server.URL, time.Millisecond
}

func TestANewConnectionForgetsWhichTradesTheOldOneHad(t *testing.T) {
	asked, askedAgain, over := make(chan string, 64), make(chan string, 64), make(chan struct{})
	var mu sync.Mutex
	listed := []string{"AAPLx/USD", "BACKx/USD"}
	list := func(pairs ...string) {
		mu.Lock()
		defer mu.Unlock()
		listed = pairs
	}
	s := krakenSource("kraken-tokens-00", func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(listed)
	})
	secondVisit(t, s, krakenStandIn{asked: asked}, krakenStandIn{asked: askedAgain}, over)
	strike := strikes(s)
	var left, back sync.Once
	tape := listen(t, s, func(tape []string) bool {
		if wholeBooks(tape, "BACKx/USD") == 1 {
			// It leaves the list, and the connection breaks.
			left.Do(func() { list("AAPLx/USD"); close(over) })
		}
		if wholeBooks(tape, "AAPLx/USD") == 2 {
			// It is back on the list at the full hour of the new connection.
			back.Do(func() { list("AAPLx/USD", "BACKx/USD"); strike() })
		}
		return wholeBooks(tape, "BACKx/USD") >= 2
	})
	if has(tape, `"success":false`) {
		t.Fatalf("Kraken refused something: %v", tape)
	}
	close(askedAgain)
	var commands []string
	for command := range askedAgain {
		commands = append(commands, command)
	}
	if want := `{"method":"subscribe","params":{"channel":"trade","symbol":["BACKx/USD"],"snapshot":true}}`; !slices.Contains(commands, want) {
		t.Fatalf("the new connection never had the trades of the token, and did not ask for them: %v", commands)
	}
}

func TestANewConnectionForgetsWhatTheOldOneWasRefused(t *testing.T) {
	asked, over := make(chan string, 64), make(chan struct{})
	s := krakenSource("kraken-tokens-00", fixed("AAPLx/USD", "LATEx/USD"))
	secondVisit(t, s, krakenStandIn{asked: asked, unknown: []string{"LATEx/USD"}}, krakenStandIn{asked: asked}, over)
	var broke sync.Once
	listen(t, s, func(tape []string) bool {
		if len(s.missing()) > 0 {
			broke.Do(func() { close(over) })
		}
		return wholeBooks(tape, "LATEx/USD") > 0
	})
	if missing := s.missing(); len(missing) != 0 {
		t.Fatalf("the new connection has every pair, and the page says %v", missing)
	}
}

func TestARefusalLeavesTheHealthPageWhenTheConnectionIsWell(t *testing.T) {
	server := exchange(t, "", func(ctx context.Context, conn *websocket.Conn, visit int) {
		if visit == 1 {
			say(ctx, conn, `{"error":"Currency pair not supported","method":"subscribe","success":false}`)
		}
		for sleep(ctx, time.Millisecond) {
			say(ctx, conn, `{"channel":"heartbeat"}`)
		}
	})
	s := krakenSource("kraken-BTC", fixed("BTC/USD"))
	s.url, s.pause, s.settling = server.URL, time.Millisecond, 0
	refused := false
	listen(t, s, func([]string) bool {
		refused = refused || s.refusal.Load() != ""
		return refused && s.stats.connected.Load()
	})
	// The next break has another reason, or none that is known.
	if why := s.refusal.Load(); why != "" {
		t.Fatalf("the connection is well, and the page would still give as the reason of the next break %q", why)
	}
}

func TestABitstampBookThatComesAfterAFailureIsNoLongerMissing(t *testing.T) {
	var asked atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if asked.Add(1) == 1 {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		_, _ = w.Write([]byte(`{"microtimestamp":"7"}`))
	}))
	t.Cleanup(server.Close)
	s := bitstampSource("btcusd")
	s.book, s.pause = func(string) string { return server.URL }, time.Millisecond
	s.wholeBooks(t.Context(), s.wanted())
	if said := string((<-s.frames).data); !strings.Contains(said, `"event":"no book"`) {
		t.Fatalf("the first try failed and the tape says %s", said)
	}
	if missing := s.missing(); len(missing) != 0 {
		t.Fatalf("the book came, and it still shows as missing: %v", missing)
	}
}

func TestAnErrorOfBitstampMakesTheConnectionAnew(t *testing.T) {
	why, pair, leave := heed([]byte(`{"event":"bts:error","channel":"","data":{"code":null,"message":"Bad subscription string."}}`))
	if why != "refused: Bad subscription string." || pair != "" || !leave {
		t.Fatalf("%q, %q, %t", why, pair, leave)
	}
}

func TestBitstampIsAskedForASignOfLifeWellWithinTheSilence(t *testing.T) {
	// One answer may be lost.
	if s := bitstampSource("paxgusd"); s.heartbeat == "" || s.beat <= 0 || 2*s.beat >= s.silence {
		t.Fatalf("asked every %s, and broken after %s of silence", s.beat, s.silence)
	}
}

func TestKrakensInstrumentsAreRecordedWithWhateverIsRecordedOfKraken(t *testing.T) {
	for _, c := range []struct {
		set  coinSettings
		want bool
	}{
		{coinSettings{kraken: []string{"BTC/USD"}}, true},
		{coinSettings{tokenConnections: 1}, true},
		{coinSettings{bitstamp: []string{"btcusd"}}, false},
	} {
		got := slices.ContainsFunc(coinSources(c.set, &tokenList{}), func(s *source) bool { return s.name == "kraken-instrument" })
		if got != c.want {
			t.Fatalf("%+v: kraken-instrument is %t, want %t", c.set, got, c.want)
		}
	}
}

func TestNothingIsGivenUpWhenNoBookIsHeld(t *testing.T) {
	got := krakenSource("kraken-tokens-00", nil).again(nil, []string{"AAPLx/USD"}, []string{"AAPLx/USD"})
	if want := []string{`{"method":"subscribe","params":{"channel":"book","symbol":["AAPLx/USD"],"depth":1000}}`}; !slices.Equal(got, want) {
		t.Fatalf("Kraken is told %v, want %v", got, want)
	}
}

func TestANewTokenIsRecordedAsSoonAsKrakenListsIt(t *testing.T) {
	asked := make(chan string, 64)
	server := exchange(t, "", answerAsKraken(asked))
	// The third list has a new token and lacks an old one: that is given up at the full hour and not before.
	lists := [][]string{{"AAPLx/USD", "GOESx/USD"}, {"AAPLx/USD", "GOESx/USD"}, {"AAPLx/USD", "NEWx/USD"}}
	rest := tokenServer(t, func(nth int) []string { return lists[nth-1] })
	list := &tokenList{address: rest.URL}
	read := func() {
		if err := list.read(t.Context()); err != nil {
			t.Error(err)
		}
	}
	read()
	s := coinSources(coinSettings{tokenConnections: 1}, list)[1]
	s.url = server.URL
	strike := strikes(s)
	var listed, hour sync.Once
	tape := listen(t, s, func(tape []string) bool {
		if wholeBooks(tape, "GOESx/USD") == 1 {
			listed.Do(func() { read(); read() })
		}
		// No hour was struck until the new token has its book.
		if wholeBooks(tape, "NEWx/USD") == 1 {
			hour.Do(strike)
		}
		return wholeBooks(tape, "AAPLx/USD") >= 2 && wholeBooks(tape, "NEWx/USD") >= 2
	})
	if has(tape, `"event":"disconnected"`) || has(tape, `"success":false`) {
		t.Fatalf("the new token cost the connection of the others: %v", tape)
	}
	close(asked)
	var commands []string
	for command := range asked {
		commands = append(commands, command)
	}
	want := []string{
		`{"method":"subscribe","params":{"channel":"trade","symbol":["AAPLx/USD","GOESx/USD"],"snapshot":true}}`,
		`{"method":"subscribe","params":{"channel":"book","symbol":["AAPLx/USD","GOESx/USD"],"depth":1000}}`,
		`{"method":"subscribe","params":{"channel":"trade","symbol":["NEWx/USD"],"snapshot":true}}`,
		`{"method":"subscribe","params":{"channel":"book","symbol":["NEWx/USD"],"depth":1000}}`,
		// The full hour.
		`{"method":"unsubscribe","params":{"channel":"book","symbol":["AAPLx/USD","GOESx/USD","NEWx/USD"],"depth":1000}}`,
		`{"method":"subscribe","params":{"channel":"book","symbol":["AAPLx/USD","NEWx/USD"],"depth":1000}}`,
	}
	if !slices.Equal(commands, want) {
		t.Fatalf("Kraken was told\n%s\nwant\n%s", strings.Join(commands, "\n"), strings.Join(want, "\n"))
	}
}
