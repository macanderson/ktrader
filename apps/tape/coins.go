// `tape coins` records what the price sources say in public: every change of the order book and every trade
// of each pair on Kraken, Bitstamp and Coinbase (coinbase.go). Coins, currencies, gold, and the stocks and funds that Kraken lists as
// tokens. No key, reads only. It shares the files and the bucket code with the recorder of Kalshi, and can
// run beside it on the same machine. README.md, "The coins".
//
// The parts, in this order: `source` (one connection, one stream) and what Kraken and Bitstamp want to
// hear. `run` and `connect`. `heed` and the pairs that an exchange refuses. The whole book over REST.
// `tokenList`, Kraken's list of tokens. Settings. `recordCoins`. Health. The limit of new connections
// is in dial.go, and how a connection without orders is found out in orders.go.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/rand/v2"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/coder/websocket"
)

const (
	krakenURL = "wss://ws.kraken.com/v2"
	// Every pair whose base is a stock or a fund as a token. `wsname` in the answer is the pair's name on the socket.
	krakenTokensURL  = "https://api.kraken.com/0/public/AssetPairs?aclass_base=tokenized_asset"
	bitstampURL      = "wss://ws.bitstamp.net"
	bitstampBooksURL = "https://www.bitstamp.net/api/v2/order_book/%s/?group=2"
	// 1000 is the deepest book that Kraken gives without a key.
	krakenDeep = `,"depth":1000`
	// Bitstamp says nothing while nobody trades a pair, and answers this. www.bitstamp.net/websocket/v2, "Heartbeat".
	bitstampHeartbeat = `{"event":"bts:heartbeat"}`
	// How often Kraken's list of tokens is read. A new token is recorded from then on.
	tokensEvery = 10 * time.Minute
	// The first wait for a list that did not come. It grows as in wait.go.
	tokensAgain = time.Second
	// A whole book is asked for every full hour. Older than this, and one of those did not come.
	bookWithin = 65 * time.Minute
)

// source is one connection to one exchange and one stream of files. The frames name their pair, the stream does not have to.
type source struct {
	name, url string
	// The pairs to hold. Asked at each connection, at each full hour and after `changed`, because Kraken's list
	// of tokens grows. nil: a stream without pairs. No pair: nothing to connect for yet.
	pairs func() []string
	// Gives a channel that is closed when `pairs` has other ones. nil: they never change.
	changed func() <-chan struct{}
	// What the exchange wants to hear for these pairs after connecting, in this order. The answers and everything after go on the tape.
	subscribe func(pairs []string) []string
	// What it wants to hear every full hour, so that an hour can be read alone. `held` have a book on this
	// connection, `trading` have their trades on it. nil: nothing.
	again func(held, trading, wanted []string) []string
	// Where REST has the whole book of a pair, for an exchange whose socket only sends changes. nil: nowhere.
	book func(pair string) string
	// Sent every `beat`, and the answer is the sign of life of a pair that nobody trades. Empty: the exchange speaks by itself.
	heartbeat string
	beat      time.Duration
	// In every frame that has an order, for an exchange whose heartbeat does not say that orders still come.
	// Empty: it does (`watchOrders`).
	orders string
<<<<<<< HEAD
	// What has to come within `owedWithin` of connecting, for an exchange that does not say when it refuses. Empty: nothing.
	owed       string
=======
	// What has to come within `owedWithin` of connecting and of each `again`, for an exchange that does not say when it
	// refuses: text that stands near the start of a whole book and of nothing else. Empty: nothing.
	owed       []string
>>>>>>> pr/576
	owedWithin time.Duration
	// Runs at every full hour. Tests strike the hour themselves.
	hour func(ctx context.Context, run func())
	// Shared by all connections to one exchange, each with a rank of its own: the lowest goes first.
	gate *dialGate
	rank int
	// The last try ended unheard, and after another source was heard (`dialGate.failed`).
	outrun bool
	// Tests give one with a network of their own.
	client *http.Client

	frames chan frame
	stats  lineStats
	// When the last whole book of every pair had come over REST, in nanoseconds. 0: none yet.
	booked atomic.Int64
	// What the exchange refused last, when that ended the connection. Empty: it is well.
	refusal atomic.Value
	// How long without a word until the connection counts as broken.
	silence time.Duration
	pause   time.Duration
	// How long a new connection must hold before it counts as good.
	settling time.Duration

	mu sync.Mutex
	// What this connection asked for.
	held []string
	// The pairs whose trades this connection has, by the exchange's own word (`tradesGiven`).
	trading []string
	// The pairs of it that the exchange refused, and those whose whole book REST did not give, each with the reason.
	refused, bookless map[string]string
	// The last order that this connection gave, and when. At first: when it was made.
	order   []byte
	orderAt time.Time
	// Why the last connection that gave no orders was given up. Empty: orders come.
	orderless string
}

func fixed(pairs ...string) func() []string { return func() []string { return pairs } }

func krakenSay(method, channel string, pairs []string, more string) string {
	symbols, _ := json.Marshal(pairs)
	return fmt.Sprintf(`{"method":%q,"params":{"channel":%q,"symbol":%s%s}}`, method, channel, symbols, more)
}

// krakenSource holds any number of pairs on one connection. Kraken sends a heartbeat every second, so a pair
// that nobody trades does not make it silent.
func krakenSource(name string, pairs func() []string) *source {
	const last50 = `,"snapshot":true`
	s := newSource(name, krakenURL)
	s.pairs = pairs
	s.subscribe = func(pairs []string) []string {
		return []string{krakenSay("subscribe", "trade", pairs, last50), krakenSay("subscribe", "book", pairs, krakenDeep)}
	}
	// A book that is subscribed again starts with a `snapshot`. Trades go on, and only a pair without them is
	// asked for. Trades that are asked for twice are "Already subscribed", and that costs the connection
	// (`heed`). So `trading` decides and not `held`: a token that left the list keeps its trades, and a pair
	// can lose its book alone.
	s.again = func(held, trading, wanted []string) (all []string) {
		if len(held) > 0 {
			all = append(all, krakenSay("unsubscribe", "book", held, krakenDeep))
		}
		added := slices.DeleteFunc(slices.Clone(wanted), func(pair string) bool { return slices.Contains(trading, pair) })
		if len(added) > 0 {
			all = append(all, krakenSay("subscribe", "trade", added, last50))
		}
		return append(all, krakenSay("subscribe", "book", wanted, krakenDeep))
	}
	return s
}

// krakenInstruments is what Kraken says of every asset and pair: the steps of price and size, the status,
// and how much of a share one token is (`multiplier`). Tokens are left out unless they are asked for.
func krakenInstruments() *source {
	// Kraken finds the subscription to give up only when `include_tokenized_assets` is named again. Its
	// documents do not say so. Without it: "Subscription Not Found", and no new `snapshot` at the full hour.
	const which = `"channel":"instrument","include_tokenized_assets":true`
	s := newSource("kraken-instrument", krakenURL)
	s.subscribe = func([]string) []string {
		return []string{`{"method":"subscribe","params":{` + which + `,"snapshot":true}}`}
	}
	s.again = func(_, _, _ []string) []string {
		return append([]string{`{"method":"unsubscribe","params":{` + which + `}}`}, s.subscribe(nil)...)
	}
	return s
}

// bitstampSource holds one pair. An answer of Bitstamp does not always name its channel, so a refusal
// could not be laid on one pair of several.
func bitstampSource(pair string) *source {
	s := newSource(bitstampName(pair), bitstampURL)
	s.pairs = fixed(pair)
	s.subscribe = func(pairs []string) (all []string) {
		for _, pair := range pairs {
			// live_orders has each single order: placed, changed, taken away. diff_order_book has the sum at each price.
			for _, channel := range []string{"live_trades", "live_orders", "diff_order_book"} {
				all = append(all, fmt.Sprintf(`{"event":"bts:subscribe","data":{"channel":"%s_%s"}}`, channel, pair))
			}
		}
		return all
	}
	s.book = func(pair string) string { return fmt.Sprintf(bitstampBooksURL, pair) }
	s.heartbeat, s.beat = bitstampHeartbeat, 10*time.Second
	s.orders = `"live_orders_`
	return s
}

// krakenName and bitstampName keep the streams that the tape has had from its first day: `kraken-BTC` and
// `bitstamp-BTC` are the pair against the dollar. A pair against another currency has both, `kraken-USDJPY`.
func krakenName(pair string) string {
	base, quote, _ := strings.Cut(pair, "/")
	if quote == "USD" {
		return "kraken-" + base
	}
	return "kraken-" + base + quote
}

func bitstampName(pair string) string {
	name := strings.ToUpper(pair)
	if base, found := strings.CutSuffix(name, "USD"); found && base != "" {
		return "bitstamp-" + base
	}
	return "bitstamp-" + name
}

func newSource(name, url string) *source {
	s := &source{name: name, url: url, hour: everyHour, frames: make(chan frame, queueLength),
		silence: silence, pause: time.Second, settling: 5 * time.Second, gate: newDialGate(1), client: &http.Client{},
		refused: map[string]string{}, bookless: map[string]string{}}
	s.refusal.Store("")
	return s
}

func (s *source) note(event string, fields map[string]any) {
	s.frames <- note(time.Now(), event, fields)
}

func (s *source) wanted() []string {
	if s.pairs == nil {
		return nil
	}
	return s.pairs()
}

func (s *source) run(ctx context.Context) {
	for failures := 1; ctx.Err() == nil; failures++ {
		wanted := s.wanted()
		if s.pairs != nil && len(wanted) == 0 {
			// Kraken's list of tokens has not come yet, or it gives this connection no pair.
			failures = 0
			sleep(ctx, s.pause)
			continue
		}
		began := time.Now()
		err := s.connect(ctx, wanted)
		s.stats.connected.Store(false)
		if ctx.Err() != nil {
			break
		}
		s.stats.breaks.Add(1)
		if time.Since(began) > time.Minute || s.outrun {
			failures = 1
		}
		wait := waitAfter(failures, s.pause, rand.Float64())
		s.note("disconnected", map[string]any{"why": fmt.Sprint(err), "again_after_ms": wait.Milliseconds()})
		s.gate.rest(ctx, wait)
	}
	s.note("stopped", nil)
	close(s.frames)
}

func (s *source) connect(parent context.Context, wanted []string) error {
	ctx, giveUp := context.WithCancelCause(parent)
	defer giveUp(nil)
	s.outrun = false
	if !s.gate.turn(ctx, s.rank) {
		return ctx.Err()
	}
	tried, heard := time.Now(), false
	defer func() {
		if !heard && parent.Err() == nil {
			s.outrun = s.gate.failed(tried)
		}
	}()
	dialCtx, dialed := context.WithTimeout(ctx, 15*time.Second)
	defer dialed()
	conn, _, err := websocket.Dial(dialCtx, s.url, &websocket.DialOptions{CompressionMode: websocket.CompressionDisabled, HTTPClient: s.client})
	if err != nil {
		return err
	}
	// The goroutines of this connection end before the next one starts, and before the frames are closed.
	var workers sync.WaitGroup
	defer func() {
		giveUp(nil)
		conn.CloseNow()
		workers.Wait()
	}()
	conn.SetReadLimit(64 << 20)
	began := time.Now()
	s.note("connected", nil)
	// Several goroutines write. The library allows that.
	say := func(commands []string) error {
		for _, command := range commands {
			if err := conn.Write(ctx, websocket.MessageText, []byte(command)); err != nil {
				return err
			}
		}
		return nil
	}
	// When the book was asked for that has not come. 0: none is owed.
	var owedSince atomic.Int64
	owe := func() {
		if len(s.owed) > 0 {
			owedSince.Store(time.Now().UnixNano())
		}
	}
	s.mu.Lock()
	s.held, s.trading, s.refused = wanted, nil, map[string]string{}
	s.order, s.orderAt = nil, time.Now()
	s.mu.Unlock()
	owe()
	if err := say(s.subscribe(wanted)); err != nil {
		return err
	}
	// What is held and what the exchange is told change together, or the full hour gives up a book that was never asked for.
	var asking sync.Mutex
	ask := func(pairs func() (held, trading, wanted []string)) (wanted []string) {
		asking.Lock()
		defer asking.Unlock()
		held, trading, wanted := pairs()
		if s.again != nil && (s.pairs == nil || len(wanted) > 0) {
			owe()
			if say(s.again(held, trading, wanted)) != nil {
				conn.CloseNow()
			}
		}
		return wanted
	}
	workers.Go(func() {
		s.wholeBooks(ctx, wanted)
		s.hour(ctx, func() { s.wholeBooks(ctx, ask(s.nextHour)) })
	})
	if s.changed != nil {
		workers.Go(func() {
			for ctx.Err() == nil {
				// First the channel, then the look: a change between the two closes it.
				changed := s.changed()
				ask(s.newPairs)
				select {
				case <-ctx.Done():
				case <-changed:
				}
			}
		})
	}
	if s.heartbeat != "" {
		workers.Go(func() {
			for sleep(ctx, s.beat) {
				if say([]string{s.heartbeat}) != nil {
					conn.CloseNow()
					return
				}
			}
		})
	}
<<<<<<< HEAD
	owed := make(chan struct{})
	if s.owed != "" {
		workers.Go(func() {
			late := time.NewTimer(s.owedWithin)
			defer late.Stop()
			select {
			case <-ctx.Done():
			case <-owed:
			case <-late.C:
				s.refusal.Store("no book came")
				giveUp(fmt.Errorf("no %s within %s: the exchange may not know the pair", s.owed, s.owedWithin))
			}
		})
	}
	came := s.owed == ""
=======
	if len(s.owed) > 0 {
		workers.Go(func() {
			for sleep(ctx, min(time.Second, s.owedWithin/4)) {
				if since := owedSince.Load(); since > 0 && time.Since(time.Unix(0, since)) > s.owedWithin {
					s.refusal.Store("no book came")
					giveUp(fmt.Errorf("no %s within %s: the exchange may not know the pair", strings.Join(s.owed, " with "), s.owedWithin))
					return
				}
			}
		})
	}
	came := len(s.owed) == 0
>>>>>>> pr/576
	if s.orders != "" {
		for _, pair := range wanted {
			workers.Go(func() {
				if why := s.watchOrders(ctx, pair); why != nil {
					giveUp(why)
				}
			})
		}
	}
	for {
		// Both exchanges say something within seconds: Kraken a heartbeat, Bitstamp the answer to ours.
		readCtx, read := context.WithTimeout(ctx, s.silence)
		_, data, err := conn.Read(readCtx)
		read()
		at := time.Now().UnixNano()
		if err != nil {
			if why := context.Cause(ctx); why != nil {
				return why
			}
			return err
		}
		if !heard {
			heard = true
			s.gate.heard(time.Now())
		}
		s.frames <- frame{at, data}
		s.stats.frames.Add(1)
		s.stats.bytes.Add(int64(len(data)))
		s.stats.heard.Store(at)
		if s.orders != "" && bytes.Contains(data, []byte(s.orders)) && bytes.Contains(data, []byte(`"microtimestamp"`)) {
			s.mu.Lock()
			s.order, s.orderAt, s.orderless = data, time.Now(), ""
			s.mu.Unlock()
		}
<<<<<<< HEAD
		if !came && bytes.Contains(data[:min(len(data), 500)], []byte(s.owed)) {
			came = true
			close(owed)
=======
		if owedSince.Load() > 0 && s.isOwed(data) {
			came = true
			owedSince.Store(0)
>>>>>>> pr/576
		}
		why, pair, leave := heed(data)
		if pair != "" {
			leave = s.refuse(pair, why)
		}
		if pair := tradesGiven(data); pair != "" {
			s.mu.Lock()
			s.trading = append(s.trading, pair)
			s.mu.Unlock()
		}
		if leave {
			s.refusal.Store(why)
			return errors.New(why)
		}
		// A refusal comes within a second. Until then nothing says that this connection is good.
		if came && at-began.UnixNano() > int64(s.settling) {
			s.refusal.Store("")
			s.stats.connected.Store(true)
		}
	}
}

// isOwed is true for a whole book. Only the start of it is read: a book has megabytes.
func (s *source) isOwed(data []byte) bool {
	head := data[:min(len(data), 500)]
	return !slices.ContainsFunc(s.owed, func(part string) bool { return !bytes.Contains(head, []byte(part)) })
}

// nextHour says which pairs have a book on this connection, which have their trades on it, and which are
// wanted from now on. A refused pair has no book, and is asked for again with the new ones.
func (s *source) nextHour() (held, trading, wanted []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, pair := range s.held {
		if _, refused := s.refused[pair]; !refused {
			held = append(held, pair)
		}
	}
	// An empty list is a list that did not come. It takes no pair away.
	if wanted = s.wanted(); len(wanted) == 0 {
		wanted = s.held
	}
	s.held, s.refused = wanted, map[string]string{}
	return held, slices.Clone(s.trading), wanted
}

// newPairs says which pairs were listed since the last look, in the form of nextHour. Nothing is given up
// before the full hour.
func (s *source) newPairs() (held, trading, added []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, pair := range s.wanted() {
		if !slices.Contains(s.held, pair) {
			added = append(added, pair)
		}
	}
	s.held = slices.Concat(s.held, added)
	return nil, slices.Clone(s.trading), added
}

// refuse writes down that the exchange does not give this pair. leave: it gives none of this connection, so
// the connection is worth nothing and is made anew, with a wait that grows.
func (s *source) refuse(pair, why string) (leave bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	// A token that left Kraken's list is given up at the full hour, and Kraken may refuse that too. Nothing is missing then.
	if !slices.Contains(s.held, pair) {
		return false
	}
	s.refused[pair] = why
	for _, held := range s.held {
		if _, refused := s.refused[held]; !refused {
			return false
		}
	}
	return true
}

// missing lists the pairs that this connection does not record in full, each with the reason.
func (s *source) missing() (all []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for pair, why := range s.refused {
		all = append(all, fmt.Sprintf("%s does not get %s: %s", s.name, pair, why))
	}
	for pair, why := range s.bookless {
		all = append(all, fmt.Sprintf("%s has no whole book of %s: %s", s.name, pair, why))
	}
	if s.orderless != "" {
		all = append(all, fmt.Sprintf("%s gets no orders: %s", s.name, s.orderless))
	}
	sort.Strings(all)
	return all
}

// heed finds the few messages that ask something of the recorder. pair: the one pair that Kraken refused to
// subscribe, so that the others of its connection go on. leave: connect again.
func heed(data []byte) (why, pair string, leave bool) {
	// Nearly every message is a price, and none of those is this short.
	if len(data) > 2000 || !(bytes.Contains(data, []byte(`"success":false`)) || bytes.Contains(data, []byte(`"bts:error"`)) || bytes.Contains(data, []byte(`"bts:request_reconnect"`)) || bytes.HasPrefix(data, []byte(`{"type":"error"`))) {
		return "", "", false
	}
	var said struct {
		// Coinbase: `{"type":"error","message":…,"reason":…}`. It holds one pair a connection.
		Type    string `json:"type"`
		Message string `json:"message"`
		Reason  string `json:"reason"`
		Event   string `json:"event"`
		Error   string `json:"error"`
		Method  string `json:"method"`
		Symbol  string `json:"symbol"`
		Data    struct {
			Message string `json:"message"`
		} `json:"data"`
	}
	if err := json.Unmarshal(data, &said); err != nil {
		return "a refusal that cannot be read", "", true
	}
	if said.Event == "bts:request_reconnect" {
		return "the exchange asked for a new connection", "", true
	}
	if said.Type == "error" {
		return strings.TrimSpace("refused: " + said.Message + " " + said.Reason), "", true
	}
	why = "refused: " + said.Error + said.Data.Message
	// Seen on Kraken: these two say that the connection holds something else than the recorder thinks, and
	// Kraken calls a refused `unsubscribe` a `subscribe`. A book that was not given up gets no new `snapshot`
	// at the full hour, so the connection is made anew.
	outOfStep := strings.Contains(said.Error, "Already subscribed") || strings.Contains(said.Error, "Subscription Not Found")
	if said.Method == "subscribe" && said.Symbol != "" && !outOfStep {
		return why, said.Symbol, false
	}
	return why, "", true
}

// tradesGiven names the pair whose trades Kraken has just said it sends. A refusal of Kraken names its pair
// and not its channel, so this is the only word on whether a pair has its trades.
func tradesGiven(data []byte) (pair string) {
	if len(data) > 2000 || !bytes.Contains(data, []byte(`"success":true`)) || !bytes.Contains(data, []byte(`"trade"`)) {
		return ""
	}
	var said struct {
		Method  string `json:"method"`
		Success bool   `json:"success"`
		Result  struct {
			Channel string `json:"channel"`
			Symbol  string `json:"symbol"`
		} `json:"result"`
	}
	if json.Unmarshal(data, &said) != nil || said.Method != "subscribe" || !said.Success || said.Result.Channel != "trade" {
		return ""
	}
	return said.Result.Symbol
}

// wholeBooks puts the book of each pair from REST on the tape as one line,
// `{"type":"tape","event":"book","pair":…,"book":…}`. Its own `microtimestamp` says which changes it already holds.
func (s *source) wholeBooks(ctx context.Context, pairs []string) {
	if s.book == nil {
		return
	}
	lacks := func(pair, why string) {
		s.mu.Lock()
		defer s.mu.Unlock()
		if why == "" {
			delete(s.bookless, pair)
		} else {
			s.bookless[pair] = why
		}
	}
	for _, pair := range pairs {
		for failures := 1; ; failures++ {
			book, err := getJSON(ctx, s.book(pair), "the book")
			if err == nil {
				s.note("book", map[string]any{"pair": pair, "book": book})
				lacks(pair, "")
				break
			}
			wait := waitAfter(failures, s.pause, rand.Float64())
			if ctx.Err() != nil {
				return
			}
			lacks(pair, err.Error())
			log.Printf("%s: no full book: %v", s.name, err)
			s.note("no book", map[string]any{"pair": pair, "why": err.Error(), "again_after_ms": wait.Milliseconds()})
			if !sleep(ctx, wait) {
				return
			}
		}
	}
	s.booked.Store(time.Now().UnixNano())
}

// getJSON: `what` names the thing in the error, "the book did not come: 403 Forbidden".
func getJSON(ctx context.Context, address, what string) (json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	answer, err := http.DefaultClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer answer.Body.Close()
	body, err := io.ReadAll(io.LimitReader(answer.Body, 64<<20))
	if err != nil {
		return nil, err
	}
	if answer.StatusCode != http.StatusOK || !json.Valid(body) {
		return nil, fmt.Errorf("%s did not come: %s", what, answer.Status)
	}
	return body, nil
}

// tokenList is Kraken's list of the stocks and funds that it has as tokens. It grows, so it is read again
// and again. A list that does not come takes no pair away.
type tokenList struct {
	address string
	// How long until the next reading: after one that came, and at first after one that did not.
	every, again time.Duration

	mu    sync.Mutex
	pairs []string
	// Why the last reading failed. Empty: it came.
	why string
	// Closed at the next change of `pairs`. nil: nobody waits for one.
	news chan struct{}
}

func (l *tokenList) read(ctx context.Context) error {
	var said struct {
		Error  []string `json:"error"`
		Result map[string]struct {
			Name string `json:"wsname"`
		} `json:"result"`
	}
	body, err := getJSON(ctx, l.address, "the list")
	if err == nil {
		err = json.Unmarshal(body, &said)
	}
	var pairs []string
	for _, pair := range said.Result {
		if pair.Name != "" {
			pairs = append(pairs, pair.Name)
		}
	}
	switch {
	case err != nil:
	case len(said.Error) > 0:
		err = errors.New(strings.Join(said.Error, ", "))
	case len(pairs) == 0:
		err = errors.New("the list is empty")
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if err != nil {
		l.why = err.Error()
		return err
	}
	sort.Strings(pairs)
	if l.news != nil && !slices.Equal(pairs, l.pairs) {
		close(l.news)
		l.news = nil
	}
	l.pairs, l.why = pairs, ""
	return nil
}

// changed gives a channel that is closed when the list has other pairs.
func (l *tokenList) changed() <-chan struct{} {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.news == nil {
		l.news = make(chan struct{})
	}
	return l.news
}

// share is the part of the list that one of `parts` connections holds. As with Kalshi's books, a pair stays
// in its stream when the list changes.
func (l *tokenList) share(part, parts int) func() []string {
	return func() (mine []string) {
		l.mu.Lock()
		defer l.mu.Unlock()
		for _, pair := range l.pairs {
			if shardOf(pair, parts) == part {
				mine = append(mine, pair)
			}
		}
		return mine
	}
}

func (l *tokenList) state() (pairs int, why string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.pairs), l.why
}

// keep reads the list again and again.
func (l *tokenList) keep(ctx context.Context) {
	for failures := 0; ; {
		if l.read(ctx) == nil {
			failures = 0
		} else {
			failures++
		}
		if !sleep(ctx, l.wait(failures, rand.Float64())) {
			return
		}
	}
}

// wait says how long until the next reading, after `failures` in a row. A list that did not come is asked
// for again within seconds, at the start and later alike: while it is missing, /health/complete says so, and
// five such minutes mail the owner (`coins_incomplete` in coins.tf). `part` is the random part of wait.go.
func (l *tokenList) wait(failures int, part float64) time.Duration {
	if failures == 0 {
		return l.every
	}
	return min(l.every, waitAfter(failures, l.again, part))
}

// followTokens starts the reading of Kraken's list at `address`. nil when no token is wanted: the health
// page then asks nothing of the list.
func followTokens(ctx context.Context, set coinSettings, address string) *tokenList {
	if set.tokenConnections == 0 {
		return nil
	}
	tokens := &tokenList{address: address, every: tokensEvery, again: tokensAgain}
	go tokens.keep(ctx)
	return tokens
}

type coinSettings struct {
	bucket, region, dir string
	// This recorder among those that write the same. Empty: it is the only one, and its keys have no `node=`.
	node string
	// Pairs as Kraken's WebSocket v2 spells them: BTC/USD, USD/JPY, DOGE/USD and not XDG/USD.
	kraken []string
	// Pairs as Bitstamp spells them: btcusd, eurusd.
	bitstamp []string
	// Products as Coinbase spells them: BTC-USD on its Exchange, BIP-20DEC30-CDE among its futures.
	coinbase, coinbaseFutures []string
	// How many connections share all the stocks and funds that Kraken lists as tokens. 0: none of them.
	tokenConnections int
	port             int
}

var (
	krakenPair   = regexp.MustCompile(`^[A-Za-z0-9.]+/[A-Z0-9]+$`)
	bitstampPair = regexp.MustCompile(`^[a-z0-9]+$`)
	nodeName     = regexp.MustCompile(`^[A-Za-z0-9_-]*$`)
)

func readCoinSettings(env func(string) string) (coinSettings, error) {
	s := coinSettings{bucket: env("TAPE_BUCKET"), region: env("AWS_REGION"), dir: env("TAPE_DIR"), port: 8788}
	for name, value := range map[string]string{"TAPE_BUCKET": s.bucket, "AWS_REGION": s.region, "TAPE_DIR": s.dir} {
		if value == "" {
			return s, fmt.Errorf("%s is missing", name)
		}
	}
	if s.node = env("TAPE_NODE"); !nodeName.MatchString(s.node) {
		return s, fmt.Errorf("TAPE_NODE is %q, want letters and digits", s.node)
	}
	if text := env("TAPE_HEALTH_PORT"); text != "" {
		port, err := strconv.Atoi(text)
		if err != nil || port < 1 || port > 65535 {
			return s, fmt.Errorf("TAPE_HEALTH_PORT is %q, want a number from 1 to 65535", text)
		}
		s.port = port
	}
	if env("TAPE_COINS") != "" {
		return s, errors.New("TAPE_COINS is no setting any more: name the pairs in TAPE_KRAKEN_PAIRS (BTC/USD,USD/JPY) and TAPE_BITSTAMP_PAIRS (btcusd,eurusd)")
	}
	list := func(name string, spelled *regexp.Regexp, as func(string) string, stream func(string) string) (pairs []string, err error) {
		streams := map[string]bool{}
		for _, pair := range strings.Split(env(name), ",") {
			if pair = as(strings.TrimSpace(pair)); pair == "" {
				continue
			}
			if !spelled.MatchString(pair) {
				return nil, fmt.Errorf("%s has %q, which is not how the exchange spells a pair", name, pair)
			}
			// Two connections with one name would write one file.
			if streams[stream(pair)] {
				return nil, fmt.Errorf("%s names %q twice", name, pair)
			}
			streams[stream(pair)] = true
			pairs = append(pairs, pair)
		}
		return pairs, nil
	}
	var err error
	// Kraken's tokens end in a small x, `SPYx/USD`, so its names stay as they are written.
	if s.kraken, err = list("TAPE_KRAKEN_PAIRS", krakenPair, func(pair string) string { return pair }, krakenName); err != nil {
		return s, err
	}
	if s.bitstamp, err = list("TAPE_BITSTAMP_PAIRS", bitstampPair, strings.ToLower, bitstampName); err != nil {
		return s, err
	}
	if s.coinbase, err = list("TAPE_COINBASE_PAIRS", coinbasePair, strings.ToUpper, coinbaseName); err != nil {
		return s, err
	}
	if s.coinbaseFutures, err = list("TAPE_COINBASE_FUTURES", coinbaseFuture, strings.ToUpper, coinbaseName); err != nil {
		return s, err
	}
	if text := env("TAPE_KRAKEN_TOKEN_CONNECTIONS"); text != "" {
		if s.tokenConnections, err = strconv.Atoi(text); err != nil || s.tokenConnections < 0 || s.tokenConnections > 99 {
			return s, fmt.Errorf("TAPE_KRAKEN_TOKEN_CONNECTIONS is %q, want a number from 0 to 99", text)
		}
	}
	if len(s.kraken)+len(s.bitstamp)+len(s.coinbase)+len(s.coinbaseFutures)+s.tokenConnections == 0 {
		return s, errors.New("nothing to record: name pairs in TAPE_KRAKEN_PAIRS (BTC/USD,USD/JPY) or TAPE_BITSTAMP_PAIRS (btcusd,eurusd) or TAPE_COINBASE_PAIRS (BTC-USD), or set TAPE_KRAKEN_TOKEN_CONNECTIONS")
	}
	return s, nil
}

// coinSources makes one connection for each named pair, so that the busy ones do not wait for each other,
// and shares Kraken's tokens, hundreds with little trade, over a few.
func coinSources(set coinSettings, tokens *tokenList) (all []*source) {
	for _, pair := range set.kraken {
		all = append(all, krakenSource(krakenName(pair), fixed(pair)))
	}
	if len(all) > 0 || set.tokenConnections > 0 {
		all = append(all, krakenInstruments())
	}
	for part := range set.tokenConnections {
		s := krakenSource(fmt.Sprintf("kraken-tokens-%02d", part), tokens.share(part, set.tokenConnections))
		s.changed = tokens.changed
		all = append(all, s)
	}
	var bitstamp []*source
	for _, pair := range set.bitstamp {
		bitstamp = append(bitstamp, bitstampSource(pair))
	}
	var coinbase, futures []*source
	for _, product := range set.coinbase {
		coinbase = append(coinbase, coinbaseSource(product))
	}
	for _, product := range set.coinbaseFutures {
		futures = append(futures, coinbaseFutureSource(product))
	}
	for _, exchange := range [][]*source{all, bitstamp, coinbase, futures} {
		gate := newDialGate(len(exchange))
		for rank, s := range exchange {
			s.gate, s.rank = gate, rank
		}
	}
	return slices.Concat(all, bitstamp, coinbase, futures)
}

// prefix is where the files go. apps/lake/sources.go reads both forms.
func (s coinSettings) prefix() string {
	if s.node == "" {
		return "live/v1/"
	}
	return "live/v1/node=" + s.node + "/"
}

func recordCoins(set coinSettings) error {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	aws, err := config.LoadDefaultConfig(ctx, config.WithRegion(set.region))
	if err != nil {
		return err
	}
	old, err := recoverSegments(set.dir)
	if err != nil {
		return err
	}
	bucket := &store{client: s3.NewFromConfig(aws), bucket: set.bucket, dir: set.dir, prefix: set.prefix(), queue: make(chan string, 1<<16)}
	// The last files are sent after ctx has ended.
	sending, giveUp := context.WithCancel(context.Background())
	defer giveUp()
	var senders sync.WaitGroup
	for range 2 {
		senders.Go(func() { bucket.run(sending) })
	}
	for _, path := range old {
		bucket.add(path)
	}
	tokens := followTokens(ctx, set, krakenTokensURL)
	sources := coinSources(set, tokens)
	clock := watchClock(ctx, chronyAddress, clockEvery)
	var running sync.WaitGroup
	broken := make(chan error, len(sources))
	for i, s := range sources {
		running.Go(func() { s.run(ctx) })
		running.Go(func() {
			w := &tapeWriter{dir: set.dir, stream: s.name, closed: bucket.add}
			if i == 0 {
				w.notes = clock
			}
			if err := drain(s.frames, w); err != nil {
				broken <- fmt.Errorf("%s cannot be written: %w", s.name, err)
				stop()
				// Keeps the source from hanging on a full queue while it ends.
				for range s.frames {
				}
			}
		})
	}
	go reportCoins(ctx, set, sources, tokens, bucket)
	running.Wait()
	close(bucket.queue)
	// systemd waits 90 seconds. What is not sent by then goes out at the next start.
	late := time.AfterFunc(75*time.Second, giveUp)
	defer late.Stop()
	senders.Wait()
	select {
	case err := <-broken:
		return err
	default:
		return nil
	}
}

// coinHealth is `/health`, 503 while `ok` is false: a connection is down or the bucket takes nothing, so
// something is lost. `/health/complete` is 503 while `complete` is false: the connections record, but not
// every pair: an exchange refuses one, a whole book does not come, or Kraken's list of tokens cannot be read.
type coinHealth struct {
	OK       bool     `json:"ok"`
	Problems []string `json:"problems"`
	Complete bool     `json:"complete"`
	Missing  []string `json:"missing"`
	// The connections that have not given what they begin with. For `/health/whole`: the upgrade of the other machine waits for it.
	Lacking []string     `json:"lacking"`
	Waiting int64        `json:"filesWaiting"`
	Sent    int64        `json:"filesSent"`
	Stored  int64        `json:"bytesStored"`
	Lines   []lineReport `json:"lines"`
}

// settledAfter: every exchange sends its whole books within seconds of a subscription, and a minute is the longest that
// a pair of Kraken's tokens waits for its turn.
const settledAfter = 3 * time.Minute

// lookAtCoins: `tokens` is nil when no token is wanted.
func lookAtCoins(now, started time.Time, sources []*source, tokens *tokenList, waiting, took int64) coinHealth {
	h := coinHealth{Problems: []string{}, Missing: []string{}, Lacking: []string{}, Waiting: waiting}
	if tokens != nil {
		switch pairs, why := tokens.state(); {
		case pairs == 0:
			h.Problems = append(h.Problems, strings.TrimSpace("Kraken's list of tokens has not come, so none is recorded "+why))
		case why != "":
			h.Missing = append(h.Missing, "Kraken's list of tokens does not come, so a new token is not recorded: "+why)
		}
	}
	for _, s := range sources {
		wanted := s.wanted()
		missing := s.missing()
		r := lineReport{Name: s.name, Connected: s.stats.connected.Load(), Want: int64(len(wanted)), Refused: int64(len(missing)),
			Frames: s.stats.frames.Load(), Bytes: s.stats.bytes.Load(), Breaks: s.stats.breaks.Load(), Queue: len(s.frames)}
		if at := s.stats.heard.Load(); at > 0 {
			r.QuietMs = now.Sub(time.Unix(0, at)).Milliseconds()
		}
		// A connection that has no pair to hold is not one that fails.
		if !r.Connected && (s.pairs == nil || len(wanted) > 0) {
			h.Problems = append(h.Problems, strings.TrimSpace(s.name+" is not connected "+s.refusal.Load().(string)))
		}
		if s.book != nil {
			// Without a whole book the changes of an hour have nothing to stand on.
			since := started
			if at := s.booked.Load(); at > 0 {
				since = time.Unix(0, at)
			}
			if age := now.Sub(since); age > bookWithin {
				h.Problems = append(h.Problems, fmt.Sprintf("%s has had no full book for %d minutes", s.name, int(age.Minutes())))
			}
		}
		// A pair that is refused stands in `missing`. It holds up no upgrade, or nobody could take it out of the list.
		if (s.pairs == nil || len(wanted) > 0) && (!r.Connected || now.Sub(started) < settledAfter || s.stats.heard.Load() == 0 || s.book != nil && s.booked.Load() == 0) {
			h.Lacking = append(h.Lacking, s.name)
		}
		h.Missing = append(h.Missing, missing...)
		h.Lines = append(h.Lines, r)
	}
	last := started
	if took > 0 {
		last = time.Unix(0, took)
	}
	if waiting > 0 && now.Sub(last) > bucketWithin {
		h.Problems = append(h.Problems, fmt.Sprintf("the bucket has taken no file for %d minutes, and %d wait", int(now.Sub(last).Minutes()), waiting))
	}
	h.OK, h.Complete = len(h.Problems) == 0, len(h.Missing) == 0
	return h
}

func reportCoins(ctx context.Context, set coinSettings, sources []*source, tokens *tokenList, bucket *store) {
	started := time.Now()
	look := func() coinHealth {
		h := lookAtCoins(time.Now(), started, sources, tokens, bucket.waiting.Load(), bucket.took.Load())
		h.Sent, h.Stored = bucket.sent.Load(), bucket.bytes.Load()
		return h
	}
	page := func(well func(coinHealth) bool) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			h := look()
			w.Header().Set("Content-Type", "application/json")
			if !well(h) {
				w.WriteHeader(http.StatusServiceUnavailable)
			}
			_ = json.NewEncoder(w).Encode(h)
		}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", page(func(h coinHealth) bool { return h.OK }))
	mux.HandleFunc("GET /health/complete", page(func(h coinHealth) bool { return h.Complete }))
	mux.HandleFunc("GET /health/whole", page(func(h coinHealth) bool { return h.OK && len(h.Lacking) == 0 }))
	server := &http.Server{Addr: fmt.Sprintf("127.0.0.1:%d", set.port), Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		if err := server.ListenAndServe(); err != nil && ctx.Err() == nil {
			log.Printf("no health page: %v", err)
		}
	}()
	defer server.Close()
	for sleep(ctx, time.Minute) {
		h := look()
		log.Printf("ok=%t complete=%t stored=%d waiting=%d %v %v", h.OK, h.Complete, h.Stored, h.Waiting, h.Problems, h.Missing)
	}
}
