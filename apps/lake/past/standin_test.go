// A stand-in for Kalshi's REST API and made-up trades. Nothing in here is Kalshi's data.
package past

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeTrade struct {
	id, ticker string
	at         time.Time
	count      Count
	price      string
	raw        string
}

type refusal struct {
	status     int
	retryAfter string
	// Kalshi's `X-RateLimit-Reset`: seconds until the address has all its tokens again.
	reset string
}

type standIn struct {
	mu     sync.Mutex
	cutoff time.Time
	// Trades this long before the cutoff are still on the live endpoint too.
	overlap time.Duration
	// true: `min_ts` and `max_ts` are compared with the whole time of a trade. false: with its
	// whole seconds. Kalshi does not say which, so the walk has to be right for both.
	exact bool
	// Newest first, as Kalshi's pages are.
	trades []fakeTrade
	// Trades that the trade endpoints leave out, though the candles count them.
	hidden map[string]bool
	// Kalshi files these trades under another time than their `created_time`: `min_ts` and
	// `max_ts` are compared with this one.
	filedAt map[string]time.Time
	// Markets whose candles are in the archive, and markets that have none anywhere.
	archived, nowhere map[string]bool
	// Answers for the next requests, before anything else is looked at.
	refuse []refusal
	// Kalshi's documents do not say whether a candle that ends at `end_ts` is given. With this
	// it is not.
	candleEndLeftOut bool
	ignoreCursor     bool
	// Every price is another one: YES and NO change places, and the quotes of the candles move.
	otherPrices bool
	// What an answer says it cost, by path prefix.
	costs map[string]string
	asked []string
	*httptest.Server
}

// madeUp gives `n` trades between from and to, some of them on the edges that the walk has to
// get right: the first instant of an hour, and the last second of one with a fraction.
func madeUp(seed uint64, n int, from, to time.Time) []fakeTrade {
	random := rand.New(rand.NewPCG(seed, 31))
	tickers := []string{"KXMADEUP-A", "KXMADEUP-B", "KXMADEUP-C", "KXBTC15M-MADEUP", "KXFAKE-26-X", "KXFAKE-26-Y", "KXOTHER-1", "KXOTHER-2", "KXOTHER-3"}
	span := to.Sub(from)
	trades := make([]fakeTrade, 0, n)
	for i := range n {
		at := from.Add(time.Duration(random.Int64N(int64(span/time.Millisecond))) * time.Millisecond)
		switch i % 40 {
		case 7:
			at = at.Truncate(time.Hour)
		case 13:
			at = at.Truncate(time.Hour).Add(-300 * time.Millisecond)
		}
		if at.Before(from) {
			at = from
		}
		count := Count(random.Int64N(5000)+1) * countScale / 100
		yes := random.IntN(9800) + 100
		trade := fakeTrade{
			id: fmt.Sprintf("made-up-%d-%06d", seed, i), ticker: tickers[random.IntN(len(tickers))], at: at, count: count,
			price: fmt.Sprintf("0.%04d", yes),
		}
		extra := ""
		if i%25 == 3 {
			extra = `,"field_of_tomorrow":{"a":[1,2.50]}`
		}
		trade.raw = fmt.Sprintf(`{"trade_id":%q,"ticker":%q,"count_fp":"%d.%02d","yes_price_dollars":%q,"no_price_dollars":"0.%04d","taker_side":"yes","taker_outcome_side":"yes","taker_book_side":"ask","created_time":%q,"is_block_trade":%t%s}`,
			trade.id, trade.ticker, count/countScale, count%countScale/(countScale/100), trade.price, 10000-yes,
			at.UTC().Format(time.RFC3339Nano), i%50 == 9, extra)
		trades = append(trades, trade)
	}
	sort.SliceStable(trades, func(i, j int) bool { return trades[i].at.After(trades[j].at) })
	return trades
}

func newStandIn(t *testing.T, cutoff time.Time, trades []fakeTrade) *standIn {
	s := &standIn{
		cutoff: cutoff, overlap: 3 * time.Hour, trades: trades, hidden: map[string]bool{},
		archived: map[string]bool{}, nowhere: map[string]bool{}, costs: map[string]string{},
	}
	s.Server = httptest.NewServer(http.HandlerFunc(s.serve))
	t.Cleanup(s.Close)
	return s
}

func (s *standIn) serve(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.asked = append(s.asked, r.URL.Path+"?"+r.URL.RawQuery)
	if len(s.refuse) > 0 {
		answer := s.refuse[0]
		s.refuse = s.refuse[1:]
		if answer.retryAfter != "" {
			w.Header().Set("Retry-After", answer.retryAfter)
		}
		if answer.reset != "" {
			w.Header().Set("X-RateLimit-Reset", answer.reset)
		}
		w.WriteHeader(answer.status)
		fmt.Fprint(w, `{"error":{"code":"made_up","message":"made up"}}`)
		return
	}
	w.Header().Set("Date", "Tue, 01 Dec 2026 10:00:00 GMT")
	for prefix, cost := range s.costs {
		if strings.HasPrefix(r.URL.Path, prefix) {
			w.Header().Set("X-RateLimit-Cost", cost)
		}
	}
	query := r.URL.Query()
	number := func(name string) int64 {
		n, _ := strconv.ParseInt(query.Get(name), 10, 64)
		return n
	}
	path := strings.TrimPrefix(r.URL.Path, "/trade-api/v2")
	switch {
	case path == "/historical/cutoff":
		fmt.Fprintf(w, `{"market_settled_ts":%q,"trades_created_ts":%q,"orders_updated_ts":%q}`,
			s.cutoff.Format(time.RFC3339), s.cutoff.Format(time.RFC3339), s.cutoff.Format(time.RFC3339))
	case path == "/historical/trades" || path == "/markets/trades":
		var found []string
		for _, trade := range s.trades {
			archive := path == "/historical/trades"
			if s.hidden[trade.id] || archive != trade.at.Before(s.cutoff) && !(!archive && !trade.at.Before(s.cutoff.Add(-s.overlap))) {
				continue
			}
			least, most := time.Unix(number("min_ts"), 0), time.Unix(number("max_ts"), 0)
			at := trade.at
			if filed, other := s.filedAt[trade.id]; other {
				at = filed
			}
			if !s.exact {
				at = at.Truncate(time.Second)
			}
			if query.Has("min_ts") && at.Before(least) || query.Has("max_ts") && at.After(most) {
				continue
			}
			raw := trade.raw
			if s.otherPrices {
				raw = swapPrices.ReplaceAllString(raw, `"yes_price_dollars":"$2","no_price_dollars":"$1"`)
			}
			found = append(found, raw)
		}
		limit := int(number("limit"))
		if limit == 0 {
			limit = 100
		}
		offset := 0
		if text, ok := strings.CutPrefix(query.Get("cursor"), "made-up-cursor-"); ok && !s.ignoreCursor {
			offset, _ = strconv.Atoi(text)
		}
		found = found[min(offset, len(found)):]
		cursor := ""
		if len(found) > limit {
			found, cursor = found[:limit], "made-up-cursor-"+strconv.Itoa(offset+limit)
		}
		fmt.Fprintf(w, `{"trades":[%s],"cursor":%q}`, strings.Join(found, ","), cursor)
	case path == "/markets/candlesticks":
		tickers := strings.Split(query.Get("market_tickers"), ",")
		minutes := (number("end_ts") - number("start_ts")) / 60
		if len(tickers) > 100 || minutes*int64(len(tickers)) > 10_000 || number("period_interval") != 1 {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var markets []string
		for _, ticker := range tickers {
			if s.archived[ticker] || s.nowhere[ticker] {
				continue
			}
			markets = append(markets, fmt.Sprintf(`{"market_ticker":%q,"candlesticks":[%s]}`, ticker,
				strings.Join(s.candles(ticker, number("start_ts"), number("end_ts"), true), ",")))
		}
		fmt.Fprintf(w, `{"markets":[%s]}`, strings.Join(markets, ","))
	case strings.HasPrefix(path, "/historical/markets/") && strings.HasSuffix(path, "/candlesticks"):
		ticker := strings.TrimSuffix(strings.TrimPrefix(path, "/historical/markets/"), "/candlesticks")
		if (number("end_ts")-number("start_ts"))/60 > 5000 || number("period_interval") != 1 {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if !s.archived[ticker] {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		fmt.Fprintf(w, `{"ticker":%q,"candlesticks":[%s]}`, ticker,
			strings.Join(s.candles(ticker, number("start_ts"), number("end_ts"), false), ","))
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

// candles are the minutes of a market in which it traded, with the contracts as volume, and
// a quiet minute before each. A minute ends at `end_period_ts` and holds the trades from its
// start up to, and without, its end. The two endpoints name the fields differently.
func (s *standIn) candles(ticker string, start, end int64, live bool) []string {
	volume := map[int64]Count{}
	for _, trade := range s.trades {
		if trade.ticker != ticker {
			continue
		}
		minute := trade.at.Truncate(time.Minute).Unix() + 60
		volume[minute] += trade.count
		if _, known := volume[minute-60]; !known {
			volume[minute-60] = 0
		}
	}
	var ends []int64
	for minute := range volume {
		if minute >= start && (minute < end || minute == end && !s.candleEndLeftOut) {
			ends = append(ends, minute)
		}
	}
	sort.Slice(ends, func(i, j int) bool { return ends[i] < ends[j] })
	list := make([]string, 0, len(ends))
	for _, minute := range ends {
		if live {
			list = append(list, fmt.Sprintf(`{"end_period_ts":%d,"yes_bid":{"open_dollars":"0.4100","low_dollars":"0.4000","high_dollars":"0.4300","close_dollars":"0.4200"},"yes_ask":{"open_dollars":"0.4400","low_dollars":"0.4300","high_dollars":"0.4600","close_dollars":"0.4500"},"price":{"open_dollars":null,"close_dollars":null},"volume_fp":%q,"open_interest_fp":"100.00"}`, minute, twoDecimals(volume[minute])))
		} else {
			list = append(list, fmt.Sprintf(`{"end_period_ts":%d,"yes_bid":{"open":"0.4100","low":"0.4000","high":"0.4300","close":"0.4200"},"yes_ask":{"open":"0.4400","low":"0.4300","high":"0.4600","close":"0.4500"},"price":{"open":null,"low":null,"high":null,"close":null,"mean":null,"previous":"0.4150"},"volume":%q,"open_interest":"100.00"}`, minute, twoDecimals(volume[minute])))
		}
	}
	if s.otherPrices {
		for i := range list {
			list[i] = quote.ReplaceAllString(list[i], `"0.7$1"`)
		}
	}
	return list
}

// A quote of a made-up candle has four decimals, its volume at most two.
var quote = regexp.MustCompile(`"0\.4(\d{3})"`)

// twoDecimals is a count as Kalshi writes it: "12.00".
func twoDecimals(count Count) string {
	return fmt.Sprintf("%d.%02d", count/countScale, count%countScale/(countScale/100))
}

var swapPrices = regexp.MustCompile(`"yes_price_dollars":"([0-9.]+)","no_price_dollars":"([0-9.]+)"`)

// clock is the time of a test. Waiting moves it, and nothing else does.
type clock struct {
	mu    sync.Mutex
	now   time.Time
	slept []time.Duration
}

func (c *clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *clock) Sleep(ctx context.Context, d time.Duration) bool {
	if ctx.Err() != nil {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
	c.slept = append(c.slept, d)
	return true
}

func date(t *testing.T, text string) time.Time {
	at, err := time.Parse(time.RFC3339, text)
	if err != nil {
		t.Fatal(err)
	}
	return at
}

// newWalk is a walk over [from, to) against the stand-in, into a folder of its own.
func newWalk(t *testing.T, s *standIn, now, from, to time.Time) (*Walk, *clock, Folder) {
	c := &clock{now: now}
	folder := Folder(t.TempDir())
	logf := func(string, ...any) {}
	return &Walk{
		Kalshi: &Kalshi{Base: s.URL + "/trade-api/v2", HTTP: s.Client(), Tokens: 100, Now: c.Now, Sleep: c.Sleep, Log: logf},
		Store:  folder, Dir: t.TempDir(), Name: "test", From: from, To: to, CandleDays: 730,
		BatchReach: 40 * day, Behind: time.Hour, PageSize: 50, Now: c.Now, Sleep: c.Sleep, Log: logf,
	}, c, folder
}

type storedLine struct {
	Type   string          `json:"type"`
	From   string          `json:"from"`
	SentMs int64           `json:"sent_ms"`
	Ticker string          `json:"ticker"`
	Event  string          `json:"event"`
	Msg    json.RawMessage `json:"msg"`
	// Of a note.
	Rows      int64    `json:"rows"`
	Without   []string `json:"without_candles"`
	Edge      int64    `json:"edge"`
	Outside   int64    `json:"outside"`
	Markets   *int     `json:"markets"`
	Listed    *int     `json:"listed"`
	NotListed []string `json:"not_listed"`
}

// stored reads every raw file of a folder: key to its lines, in the file's order.
func stored(t *testing.T, folder Folder) map[string][]storedLine {
	t.Helper()
	keys, err := folder.Keys()
	if err != nil {
		t.Fatal(err)
	}
	files := map[string][]storedLine{}
	for _, key := range keys {
		if !strings.HasSuffix(key, ".tsv.zst") {
			continue
		}
		files[key] = []storedLine{}
		err := eachLine(context.Background(), folder, key, func(_ int64, data []byte) error {
			var line storedLine
			if err := json.Unmarshal(data, &line); err != nil {
				return err
			}
			files[key] = append(files[key], line)
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	return files
}

// tradeIDs counts how often each trade stands in the file of its own hour, and checks that none
// was changed. A trade on the edge of an hour may stand in the file beside it too, by less than
// a second: Kalshi gives it for both hours, and the walk keeps what Kalshi gives.
func tradeIDs(t *testing.T, files map[string][]storedLine, s *standIn) map[string]int {
	t.Helper()
	sent := map[string]fakeTrade{}
	for _, trade := range s.trades {
		sent[trade.id] = trade
	}
	ids := map[string]int{}
	for key, lines := range files {
		var rows int64
		for _, line := range lines {
			if line.Type != TradeType {
				if line.Type == NoteType && strings.Contains(key, "stream="+TradeStream+"/") && line.Rows != rows {
					t.Errorf("%s says %d rows and holds %d", key, line.Rows, rows)
				}
				continue
			}
			rows++
			var trade struct {
				ID string `json:"trade_id"`
			}
			if err := json.Unmarshal(line.Msg, &trade); err != nil {
				t.Fatal(err)
			}
			was := sent[trade.ID]
			if string(line.Msg) != was.raw {
				t.Errorf("%s was changed on the way:\n%s\n%s", trade.ID, line.Msg, was.raw)
			}
			if key == Key(TradeStream, was.at.Truncate(time.Hour)) {
				ids[trade.ID]++
			} else if key != Key(TradeStream, was.at.Add(-time.Second).Truncate(time.Hour)) && key != Key(TradeStream, was.at.Add(time.Second).Truncate(time.Hour)) {
				t.Errorf("%s of %s is in %s", trade.ID, was.at.Format(time.RFC3339Nano), key)
			}
		}
	}
	return ids
}

// wanted is every trade of the stand-in inside [from, to).
func wanted(s *standIn, from, to time.Time) map[string]int {
	ids := map[string]int{}
	for _, trade := range s.trades {
		if !trade.at.Before(from) && trade.at.Before(to) && !s.hidden[trade.id] {
			ids[trade.id] = 1
		}
	}
	return ids
}
