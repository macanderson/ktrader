package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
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
		"TAPE_KRAKEN_TOKEN_CONNECTIONS": "many",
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

// answerAsKraken is a stand-in for Kraken's socket: one answer for each symbol of a command, a `snapshot`
// for each book that is subscribed, a refusal for a pair in `unknown`, and a heartbeat that never stops.
// The frames are made up and hold no price.
func answerAsKraken(asked chan<- string, unknown ...string) func(ctx context.Context, conn *websocket.Conn, visit int) {
	return func(ctx context.Context, conn *websocket.Conn, _ int) {
		go func() {
			for sleep(ctx, 10*time.Millisecond) {
				say(ctx, conn, `{"channel":"heartbeat"}`)
			}
		}()
		for {
			_, data, err := conn.Read(ctx)
			if err != nil {
				return
			}
			asked <- string(data)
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
				if slices.Contains(unknown, symbol) {
					say(ctx, conn, fmt.Sprintf(`{"error":"Currency pair not supported %s","method":%q,"success":false,"symbol":%q}`, symbol, command.Method, symbol))
					continue
				}
				say(ctx, conn, fmt.Sprintf(`{"method":%q,"result":{"channel":%q,"symbol":%q},"success":true}`, command.Method, command.Params.Channel, symbol))
				if command.Method == "subscribe" && command.Params.Channel == "book" {
					say(ctx, conn, fmt.Sprintf(`{"channel":"book","type":"snapshot","data":[{"symbol":%q,"bids":[],"asks":[]}]}`, symbol))
				}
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
	for _, broken := range []string{"", `{"error":["EGeneral:Internal error"],"result":{}}`, `{"error":[],"result":{}}`, `<html>`} {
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

// Kraken bans an address for ten minutes after about 150 new connections in ten minutes.
func TestAnExchangeNeverSeesMoreNewConnectionsThanItAllows(t *testing.T) {
	gate := &dialGate{}
	start := time.Unix(1_800_000_000, 0)
	var at []time.Time
	// Every connection of the machine breaks at once and keeps failing: 400 ask in the same moment.
	for range 400 {
		at = append(at, start.Add(gate.wait(start)))
	}
	if !at[dialsAtOnce-1].Equal(start) {
		t.Fatalf("a start of %d connections has to wait %s", dialsAtOnce, at[dialsAtOnce-1].Sub(start))
	}
	for i := range at {
		within := 0
		for _, other := range at[i:] {
			if other.Sub(at[i]) < 10*time.Minute {
				within++
			}
		}
		if within >= 150 {
			t.Fatalf("%d new connections within ten minutes from %s", within, at[i].Sub(start))
		}
	}
	// Time that passed gives the turns back, and never more than at the start.
	later := at[len(at)-1].Add(24 * time.Hour)
	for i := range dialsAtOnce + 1 {
		if wait := gate.wait(later); (wait > 0) != (i == dialsAtOnce) {
			t.Fatalf("a day later, connection %d waits %s", i+1, wait)
		}
	}
}

// Seen on Kraken: an `unsubscribe` of `instrument` that does not name the tokens is refused.
func TestKrakensInstrumentsAreGivenUpAsTheyWereAskedFor(t *testing.T) {
	s := krakenInstruments()
	hourly := s.again(nil, nil)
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
