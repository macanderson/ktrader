package past

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Two days of made-up trades, with the cutoff in the middle of the first.
func twoDays(t *testing.T) (*standIn, time.Time, time.Time) {
	from, to := date(t, "2026-11-03T00:00:00Z"), date(t, "2026-11-05T00:00:00Z")
	trades := madeUp(1, 3000, from.Add(-5*time.Hour), to.Add(5*time.Hour))
	return newStandIn(t, date(t, "2026-11-03T14:20:00Z"), trades), from, to
}

func TestEveryTradeIsStoredOnceInItsHourUnchanged(t *testing.T) {
	for _, exact := range []bool{false, true} {
		s, from, to := twoDays(t)
		s.exact = exact
		walk, _, folder := newWalk(t, s, to.Add(30*day), from, to)
		if err := walk.Run(context.Background()); err != nil {
			t.Fatal(err)
		}
		files := stored(t, folder)
		if got, want := tradeIDs(t, files, s), wanted(s, from, to); !maps.Equal(got, want) {
			t.Errorf("exact=%v: %d trades stored, %d wanted, and they are not the same once each", exact, len(got), len(want))
		}
		// 48 hours of trades and of candles, each with a file, also the hours without a trade.
		for at := from; at.Before(to); at = at.Add(time.Hour) {
			for _, stream := range []string{TradeStream, CandleStream} {
				if _, ok := files[Key(stream, at)]; !ok {
					t.Errorf("no file %s", Key(stream, at))
				}
			}
		}
		if len(files) != 96 {
			t.Errorf("%d files, want 96", len(files))
		}
	}
}

// Kalshi does not say which time of a trade `min_ts` and `max_ts` are compared with. The walk
// dropped a trade that came for an hour and whose `created_time` lay outside it, sure that its
// own hour would bring it. With another time behind the filter it never came, and no note said so.
func TestATradeThatKalshiGivesForAnotherHourThanItsOwnIsKeptAndCounted(t *testing.T) {
	from, to := date(t, "2026-11-03T00:00:00Z"), date(t, "2026-11-04T00:00:00Z")
	made := from.Add(7*time.Hour + 20*time.Minute)
	trade := fakeTrade{id: "made-up-filed-late", ticker: "KXMADEUP-A", at: made, count: 500 * countScale, price: "0.5600"}
	trade.raw = fmt.Sprintf(`{"trade_id":%q,"ticker":%q,"count_fp":"500.00","yes_price_dollars":"0.5600","no_price_dollars":"0.4400","created_time":%q,"is_block_trade":false}`,
		trade.id, trade.ticker, made.Format(time.RFC3339Nano))
	s := newStandIn(t, from.Add(-30*day), []fakeTrade{trade})
	s.filedAt = map[string]time.Time{trade.id: from.Add(10*time.Hour + 5*time.Minute)}
	walk, _, folder := newWalk(t, s, to.Add(10*day), from, to)
	if _, err := PutMarkets(context.Background(), folder, t.TempDir(), from, strings.NewReader("KXMADEUP-A")); err != nil {
		t.Fatal(err)
	}
	if err := walk.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	var in []string
	var outside int64
	for key, lines := range stored(t, folder) {
		for _, line := range lines {
			if line.Type == TradeType {
				in = append(in, key)
				if string(line.Msg) != trade.raw {
					t.Errorf("the trade was changed on the way: %s", line.Msg)
				}
			}
			if line.Type == NoteType && line.Outside != 0 {
				if key != Key(TradeStream, from.Add(10*time.Hour)) || line.Rows != 1 {
					t.Errorf("%s says %d trades of another hour in %d rows", key, line.Outside, line.Rows)
				}
				outside += line.Outside
			}
		}
	}
	// It stands in the file of the hour that Kalshi gave it for: no other request brings it.
	if !slices.Equal(in, []string{Key(TradeStream, from.Add(10*time.Hour))}) || outside != 1 {
		t.Fatalf("the trade is stored in %v and %d notes count it, want once in the hour that Kalshi gave it for", in, outside)
	}
	result, err := Check(context.Background(), folder, from)
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	result.Print(&out)
	if !result.OK() || result.Traded != trade.count || result.Volume != trade.count || result.Outside != 1 || !strings.Contains(out.String(), "1 trades came for another hour") {
		t.Errorf("%+v, printed:\n%s", result, out.String())
	}
}

// A trade on the first instant of an hour comes for two hours and stands in both files. The note
// of the hour before says how many of its trades lie outside it.
func TestATradeThatComesForTwoHoursIsKeptInBothAndCountedInTheNote(t *testing.T) {
	for _, exact := range []bool{false, true} {
		s, from, to := twoDays(t)
		s.exact = exact
		walk, _, folder := newWalk(t, s, to.Add(30*day), from, to)
		if err := walk.Run(context.Background()); err != nil {
			t.Fatal(err)
		}
		var want, got, outside, lines int64
		for _, trade := range s.trades {
			at := trade.at
			if !exact {
				at = at.Truncate(time.Second)
			}
			if at.Equal(at.Truncate(time.Hour)) && !at.Before(from.Add(time.Hour)) && !at.After(to) {
				want++
			}
		}
		for _, file := range stored(t, folder) {
			for _, line := range file {
				got, outside = got+line.Edge, outside+line.Outside
				if line.Type == TradeType {
					lines++
				}
			}
		}
		if want == 0 || got != want || outside != 0 || lines != int64(len(wanted(s, from, to)))+want {
			t.Errorf("exact=%v: %d lines, and the notes count %d trades just outside their hour and %d of another hour, want %d and 0", exact, lines, got, outside, want)
		}
	}
}

// edgeDays are two days of made-up trades with two that Kalshi files a moment before their
// `created_time`: just before an hour's end, and just before midnight. No other request brings
// them. The second one's market opened at midnight, so only the second day's list names it.
func edgeDays(t *testing.T, exact bool) (Folder, time.Time) {
	t.Helper()
	s, from, to := twoDays(t)
	s.exact, s.filedAt = exact, map[string]time.Time{}
	for ticker, at := range map[string]time.Time{"KXMADEUP-A": from.Add(7 * time.Hour), "KXMIDNIGHT-1": from.Add(day)} {
		made := at.Add(200 * time.Millisecond)
		trade := fakeTrade{id: "made-up-edge-" + ticker, ticker: ticker, at: made, count: 900 * countScale}
		trade.raw = fmt.Sprintf(`{"trade_id":%q,"ticker":%q,"count_fp":"900.00","yes_price_dollars":"0.5600","no_price_dollars":"0.4400","created_time":%q,"is_block_trade":false}`,
			trade.id, ticker, made.Format(time.RFC3339Nano))
		s.trades = append(s.trades, trade)
		s.filedAt[trade.id] = at.Add(-300 * time.Millisecond)
	}
	walk, _, folder := newWalk(t, s, to.Add(10*day), from, to)
	for i, list := range [][]string{dayMarkets, append(slices.Clone(dayMarkets), "KXMIDNIGHT-1")} {
		if _, err := PutMarkets(context.Background(), folder, t.TempDir(), from.Add(time.Duration(i)*day), strings.NewReader(strings.Join(list, "\n"))); err != nil {
			t.Fatal(err)
		}
	}
	if err := walk.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	return folder, from
}

// The walk left a trade under a second outside its hour for the hour next to it, sure that it
// would come there again. One that did not was in no file, and the check passed without it.
func TestATradeAMomentOutsideItsHourIsNeverLost(t *testing.T) {
	for _, exact := range []bool{false, true} {
		folder, from := edgeDays(t, exact)
		in := map[string][]string{}
		for key, lines := range stored(t, folder) {
			for _, line := range lines {
				for _, ticker := range []string{"KXMADEUP-A", "KXMIDNIGHT-1"} {
					if strings.Contains(string(line.Msg), "made-up-edge-"+ticker) {
						in[ticker] = append(in[ticker], key)
					}
				}
			}
		}
		want := map[string][]string{"KXMADEUP-A": {Key(TradeStream, from.Add(6*time.Hour))}, "KXMIDNIGHT-1": {Key(TradeStream, from.Add(23*time.Hour))}}
		if !reflect.DeepEqual(in, want) {
			t.Errorf("exact=%v: the trades stand in %v, want %v", exact, in, want)
		}
		// The second day's candles know the market from the file of the hour before, the first's do not.
		for i, want := range []int{9, 10} {
			for _, line := range stored(t, folder)[Key(CandleStream, from.Add(time.Duration(i)*day))] {
				if line.Markets != nil && *line.Markets != want {
					t.Errorf("exact=%v: day %d had %d markets with a trade, want %d", exact, i+1, *line.Markets, want)
				}
			}
		}
		for _, at := range []time.Time{from, from.Add(day)} {
			result, err := Check(context.Background(), folder, at)
			if err != nil {
				t.Fatal(err)
			}
			if !result.OK() || result.Difference != 0 || at.Equal(from) && result.OtherDay == 0 {
				t.Errorf("exact=%v: %+v", exact, result)
			}
		}
	}
}

// Kalshi answered 50 for a batch of candles with one market, twice, on 31 December 2026. A
// plan of 10 overspends the first request by 40 tokens, and README.md said 10.
func TestABatchOfYoungCandlesIsPlannedAtWhatKalshiCharges(t *testing.T) {
	s, from, to := twoDays(t)
	s.costs["/trade-api/v2/markets/candlesticks"] = "50"
	walk, _, _ := newWalk(t, s, to.Add(10*day), from, to)
	if err := walk.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if learned, corrected := walk.Kalshi.costs["candles"]; corrected {
		t.Errorf("the plan for a batch of candles had to be corrected to %.0f tokens", learned)
	}
	readme, err := os.ReadFile("README.md")
	if err != nil {
		t.Fatal(err)
	}
	row := regexp.MustCompile("(?m)^\\| A day of candles, young .*\\| *(\\d+) *\\|$").FindSubmatch(readme)
	if row == nil || string(row[1]) != strconv.Itoa(batchCost) {
		t.Errorf("README.md, \"What is asked\": a young day of candles costs %s, the code plans %d", row, batchCost)
	}
}

func TestAFieldThatKalshiAddsTomorrowSurvives(t *testing.T) {
	s, from, to := twoDays(t)
	walk, _, folder := newWalk(t, s, to.Add(30*day), from, to)
	if err := walk.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	found := 0
	for _, lines := range stored(t, folder) {
		for _, line := range lines {
			if line.Type == TradeType && strings.Contains(string(line.Msg), `"field_of_tomorrow":{"a":[1,2.50]}`) {
				found++
			}
		}
	}
	if found == 0 {
		t.Error("no stored trade holds the field that the stand-in added")
	}
}

// snapshot is everything in the store without the times of receipt, which differ from run to run.
func snapshot(t *testing.T, folder Folder) map[string][]storedLine {
	files := stored(t, folder)
	state, err := os.ReadFile(string(folder) + "/" + Root + "_state/past-test.json")
	if err != nil {
		t.Fatal(err)
	}
	cut, _, _ := bytes.Cut(state, []byte(`,"updated"`))
	files["state"] = []storedLine{{Event: string(cut)}}
	return files
}

func TestKilledBetweenAnyTwoStepsItEndsWithTheSameFiles(t *testing.T) {
	from, to := date(t, "2026-11-03T00:00:00Z"), date(t, "2026-11-04T00:00:00Z")
	s := newStandIn(t, date(t, "2026-11-03T14:20:00Z"), madeUp(2, 600, from, to))
	now := to.Add(30 * day)

	whole, _, folder := newWalk(t, s, now, from, to)
	steps := 0
	whole.step = func(string) error { steps++; return nil }
	if err := whole.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	want := snapshot(t, folder)
	// 24 hours with three steps each, and the day of candles with four.
	if steps != 24*3+4 {
		t.Fatalf("%d steps, want %d", steps, 24*3+4)
	}
	for kill := range steps {
		walk, clock, folder := newWalk(t, s, now, from, to)
		calls, where := 0, ""
		walk.step = func(name string) error {
			if calls++; calls > kill {
				where = name
				return errors.New("killed")
			}
			return nil
		}
		if err := walk.Run(context.Background()); err == nil {
			t.Fatalf("step %d: the run was not killed", kill)
		}
		again := *walk
		again.step = nil
		again.Kalshi = &Kalshi{Base: walk.Kalshi.Base, HTTP: walk.Kalshi.HTTP, Tokens: 100, Now: clock.Now, Sleep: clock.Sleep, Log: walk.Kalshi.Log}
		if err := again.Run(context.Background()); err != nil {
			t.Fatalf("after a kill at step %d (%s): %v", kill, where, err)
		}
		if got := snapshot(t, folder); !reflect.DeepEqual(got, want) {
			t.Errorf("after a kill at step %d (%s) the store differs from a run that was never killed", kill, where)
		}
	}
}

func TestAWalkThatIsDoneAsksNothingAgain(t *testing.T) {
	s, from, to := twoDays(t)
	walk, _, _ := newWalk(t, s, to.Add(30*day), from, to)
	if err := walk.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	before := len(s.asked)
	if err := walk.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(s.asked) != before {
		t.Errorf("a finished walk asked Kalshi %d more times", len(s.asked)-before)
	}
}

func TestItNeverSpendsMoreThanItsTokens(t *testing.T) {
	s, from, to := twoDays(t)
	// What Kalshi says a request cost counts, not what was planned.
	s.costs["/trade-api/v2/historical/trades"] = "20"
	s.archived["KXMADEUP-A"] = true
	walk, clock, _ := newWalk(t, s, to.Add(30*day), from, to)
	walk.Kalshi.Tokens = 35
	start := clock.Now()
	if err := walk.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	seconds := clock.Now().Sub(start).Seconds()
	// The bucket holds one second of tokens, or one request when that costs more.
	if allowed := 35*seconds + archiveCost; walk.Kalshi.Spent > allowed {
		t.Errorf("spent %.0f tokens in %.0f s, allowed %.0f", walk.Kalshi.Spent, seconds, allowed)
	}
	if walk.Kalshi.Spent < 20*20 {
		t.Errorf("spent %.0f tokens: the cost that Kalshi named was not counted", walk.Kalshi.Spent)
	}
	if len(s.asked) < 100 {
		t.Fatalf("only %d requests: the test proves nothing", len(s.asked))
	}
}

func TestARefusalIsWaitedOutAndNothingIsLost(t *testing.T) {
	s, from, to := twoDays(t)
	s.refuse = []refusal{{status: 429, retryAfter: "7"}, {status: 429}, {status: 429}, {status: 500}, {status: 502}}
	walk, clock, folder := newWalk(t, s, to.Add(30*day), from, to)
	if err := walk.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got, want := tradeIDs(t, stored(t, folder), s), wanted(s, from, to); !maps.Equal(got, want) {
		t.Error("trades are missing or double after refusals")
	}
	// The waits of the first request, without those for tokens: what Kalshi asked for, then doubling.
	var waits []time.Duration
	for _, d := range clock.slept {
		if d >= time.Second {
			waits = append(waits, d)
		}
	}
	want := []time.Duration{7 * time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second, 16 * time.Second}
	if !slices.Equal(waits[:min(len(waits), 5)], want) {
		t.Errorf("waited %v, want %v", waits, want)
	}
	if walk.Kalshi.Refused != 3 {
		t.Errorf("counted %d refusals, want 3", walk.Kalshi.Refused)
	}
}

// Kalshi says with a refusal when the address has its tokens again: at most three seconds.
// Other programs on the address spend the same tokens, so a walk that doubled its wait
// instead stood still for a minute at a time in the trial.
func TestARefusalThatSaysWhenTheTokensAreBackIsWaitedOutForThatLong(t *testing.T) {
	s, from, to := twoDays(t)
	s.refuse = []refusal{{status: 429, reset: "2.945"}, {status: 429, reset: "0.5"}, {status: 429, reset: "2.945"}, {status: 429}}
	walk, clock, _ := newWalk(t, s, to.Add(30*day), from, to)
	if err := walk.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	var waits []time.Duration
	for _, d := range clock.slept {
		if d >= 500*time.Millisecond {
			waits = append(waits, d)
		}
	}
	// The last refusal names no time: the doubling wait, which the three before did not move.
	want := []time.Duration{2945 * time.Millisecond, 500 * time.Millisecond, 2945 * time.Millisecond, time.Second}
	if !slices.Equal(waits[:min(len(waits), 4)], want) {
		t.Errorf("waited %v, want %v", waits, want)
	}
}

func TestAnAnswerThatWaitingCannotMendStopsTheWalkWithoutItsBody(t *testing.T) {
	s, from, to := twoDays(t)
	s.refuse = []refusal{{status: 400}}
	walk, _, folder := newWalk(t, s, to.Add(30*day), from, to)
	err := walk.Run(context.Background())
	if err == nil || !strings.Contains(err.Error(), "400") || strings.Contains(err.Error(), "made up") {
		t.Errorf("got %v, want an error with the status and without the body", err)
	}
	if keys, _ := folder.Keys(); len(keys) != 0 {
		t.Errorf("stored %v before anything was whole", keys)
	}
}

func TestACursorThatKalshiIgnoresEndsTheHourAndStoresNothing(t *testing.T) {
	s, from, to := twoDays(t)
	s.ignoreCursor = true
	walk, _, folder := newWalk(t, s, to.Add(30*day), from, to)
	err := walk.Run(context.Background())
	if err == nil || !strings.Contains(err.Error(), "did not take the cursor") {
		t.Fatalf("got %v", err)
	}
	// The hours before had one page each and are stored. The hour that failed is not.
	st, err := walk.LoadState(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := folder.Get(context.Background(), Key(TradeStream, time.Unix(st.TradesNext, 0))); !errors.Is(err, ErrNoFile) {
		t.Errorf("the hour that was not whole is stored: %v", err)
	}
}

func TestWithoutAFirstDayItStartsAtTheOldestTradeThatKalshiGives(t *testing.T) {
	first := date(t, "2024-03-09T10:00:00Z")
	trades := madeUp(3, 200, first, first.Add(30*time.Hour))
	s := newStandIn(t, date(t, "2026-01-01T00:00:00Z"), trades)
	to := date(t, "2024-03-11T00:00:00Z")
	walk, _, folder := newWalk(t, s, date(t, "2026-12-31T08:00:00Z"), time.Time{}, to)
	if err := walk.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	st, err := walk.LoadState(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got := time.Unix(st.From, 0).UTC(); !got.Equal(date(t, "2024-03-09T00:00:00Z")) {
		t.Errorf("started at %s", got)
	}
	if got, want := tradeIDs(t, stored(t, folder), s), wanted(s, first, to); !maps.Equal(got, want) || len(got) != 200 {
		t.Errorf("%d trades stored, want all 200", len(got))
	}
	// Days older than two years get no candles: the spec asks for two years of them.
	// A trade on the first instant of an hour stands in two files, and the state counts lines.
	var twice int64
	for _, lines := range stored(t, folder) {
		for _, line := range lines {
			twice += line.Edge
		}
	}
	if st.Candles != 0 || st.Trades != 200+twice {
		t.Errorf("state counts %d trades and %d candles", st.Trades, st.Candles)
	}
}

func TestItKeepsUpWithThePresentAndLeavesTheNewestHourAlone(t *testing.T) {
	from := date(t, "2026-11-03T00:00:00Z")
	s := newStandIn(t, from.Add(-24*time.Hour), madeUp(4, 300, from, from.Add(6*time.Hour)))
	// 04:30. The hour from 02:00 ended more than an hour ago, the one from 03:00 did not.
	walk, clock, folder := newWalk(t, s, from.Add(4*time.Hour+30*time.Minute), from, time.Time{})
	ctx, cancel := context.WithCancel(context.Background())
	walk.Sleep = func(ctx context.Context, d time.Duration) bool {
		if clock.Now().After(from.Add(5*time.Hour + 30*time.Minute)) {
			cancel()
		}
		return clock.Sleep(ctx, d)
	}
	if err := walk.Run(ctx); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	// It waited for 05:00 and then took the hour from 03:00.
	if got, want := tradeIDs(t, stored(t, folder), s), wanted(s, from, from.Add(4*time.Hour)); !maps.Equal(got, want) {
		t.Errorf("%d trades stored, want the %d of the first four hours", len(got), len(want))
	}
}

func candleSources(files map[string][]storedLine) (map[string]string, []string) {
	sources := map[string]string{}
	var without []string
	for _, lines := range files {
		for _, line := range lines {
			if line.Type == CandleType {
				sources[line.Ticker] = line.From
				if line.SentMs != 1796119200000 {
					sources[line.Ticker] = "without the time of Kalshi's answer"
				}
			}
			without = append(without, line.Without...)
		}
	}
	return sources, without
}

func TestCandlesComeFromTheBatchFirstForAYoungDayAndFromTheArchiveFirstForAnOldOne(t *testing.T) {
	for _, age := range []time.Duration{10 * day, 200 * day} {
		s, from, to := twoDays(t)
		s.archived["KXMADEUP-A"], s.archived["KXOTHER-2"], s.nowhere["KXFAKE-26-Y"] = true, true, true
		walk, _, folder := newWalk(t, s, to.Add(age), from, to)
		if err := walk.Run(context.Background()); err != nil {
			t.Fatal(err)
		}
		sources, without := candleSources(stored(t, folder))
		const archive, batch = "/historical/markets/{ticker}/candlesticks", "/markets/candlesticks"
		want := map[string]string{
			"KXMADEUP-A": archive, "KXOTHER-2": archive, "KXMADEUP-B": batch, "KXMADEUP-C": batch,
			"KXBTC15M-MADEUP": batch, "KXFAKE-26-X": batch, "KXOTHER-1": batch, "KXOTHER-3": batch,
		}
		if !maps.Equal(sources, want) {
			t.Errorf("age %s: candles from %v", age, sources)
		}
		if !slices.Equal(without, []string{"KXFAKE-26-Y", "KXFAKE-26-Y"}) {
			t.Errorf("age %s: markets without candles %v, want the one, once for each day", age, without)
		}
		var order []string
		for _, asked := range s.asked {
			switch {
			case strings.HasPrefix(asked, "/trade-api/v2/markets/candlesticks"):
				order = append(order, "batch")
			case strings.Contains(asked, "/candlesticks"):
				order = append(order, "archive")
			}
		}
		// Young: 9 markets in batches of 6, then the 3 that the batch lacked one by one.
		// Old: all 9 one by one, then the 7 that the archive lacked in batches of 6.
		wantOrder := "batch batch archive archive archive"
		if age > 40*day {
			wantOrder = strings.Repeat("archive ", 9) + "batch batch"
		}
		if got := strings.Join(order[:len(order)/2], " "); got != wantOrder {
			t.Errorf("age %s: asked in the order %q, want %q", age, got, wantOrder)
		}
	}
}

func TestACandleStandsInTheHourInWhichItsMinuteStarts(t *testing.T) {
	s, from, to := twoDays(t)
	walk, _, folder := newWalk(t, s, to.Add(10*day), from, to)
	if err := walk.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	candles := 0
	for key, lines := range stored(t, folder) {
		for _, line := range lines {
			if line.Type != CandleType {
				continue
			}
			candles++
			var candle struct {
				End int64 `json:"end_period_ts"`
			}
			if err := json.Unmarshal(line.Msg, &candle); err != nil {
				t.Fatal(err)
			}
			end := candle.End
			if want := Key(CandleStream, time.Unix(end-60, 0).Truncate(time.Hour)); key != want {
				t.Errorf("the candle that ends at %d is in %s", end, key)
			}
		}
	}
	if candles == 0 {
		t.Fatal("no candles")
	}
}

// The server in AWS shares the past among walks that run side by side, and asks the candles when
// all trades are there (terraform/live/past).
func TestTradesInSlicesAndCandlesAfterwardsGiveTheFilesOfOneWalk(t *testing.T) {
	s, from, to := twoDays(t)
	now := to.Add(30 * day)
	run := func(folder Folder, name string, from, to time.Time, candleDays int, only bool) (*Walk, error) {
		walk, _, _ := newWalk(t, s, now, from, to)
		walk.Store, walk.Name, walk.CandleDays, walk.OnlyCandles = folder, name, candleDays, only
		return walk, walk.Run(context.Background())
	}
	one, sliced := Folder(t.TempDir()), Folder(t.TempDir())
	if _, err := run(one, "test", from, to, 730, false); err != nil {
		t.Fatal(err)
	}
	// The second slice is there first. The first day's candles lack their trades, and the run says so.
	if _, err := run(sliced, "b", from.Add(day), to, 0, false); err != nil {
		t.Fatal(err)
	}
	if candles, err := run(sliced, "candles", from, to, 730, true); !errors.Is(err, ErrNoFile) {
		t.Fatalf("candles without their trades: %v", err)
	} else if _, err := candles.LoadState(context.Background()); !errors.Is(err, ErrNoFile) {
		t.Fatalf("a day was called done: %v", err)
	}
	if _, err := run(sliced, "a", from, from.Add(day), 0, false); err != nil {
		t.Fatal(err)
	}
	asked := len(s.asked)
	candles, err := run(sliced, "candles", from, to, 730, true)
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range s.asked[asked:] {
		if strings.Contains(path, "/trades") {
			t.Errorf("the walk for candles asked %s", path)
		}
	}
	// `walk` in the notes of candles is a name by chance and no part of storedLine.
	if got, want := stored(t, sliced), stored(t, one); !reflect.DeepEqual(got, want) {
		t.Errorf("%d files from slices differ from %d files of one walk", len(got), len(want))
	}
	st, err := candles.LoadState(context.Background())
	if err != nil || !candles.Ended(st) {
		t.Errorf("the walk for candles has not ended: %+v, %v", st, err)
	}
}

func TestEndedSaysWhetherAnythingIsLeftBeforeTo(t *testing.T) {
	s, from, to := twoDays(t)
	for _, c := range []struct {
		name            string
		to              time.Time
		candleDays      int
		trades, candles time.Time
		want            bool
	}{
		{"all done", to, 730, to, to, true},
		{"trades left", to, 730, to.Add(-time.Hour), to, false},
		{"candles left", to, 730, to, from.Add(day), false},
		{"no candles wanted", to, 0, to, from, true},
		{"all days too old for candles", to, 20, to, from, true},
		{"the last day is young enough", to, 31, to, from, false},
		{"for ever", time.Time{}, 0, to, to, false},
	} {
		walk, _, _ := newWalk(t, s, to.Add(30*day), from, c.to)
		walk.CandleDays = c.candleDays
		if got := walk.Ended(State{TradesNext: c.trades.Unix(), CandlesNext: c.candles.Unix()}); got != c.want {
			t.Errorf("%s: ended is %v", c.name, got)
		}
	}
}

// A day of candles is stored at once, after hours. Until then only the answers show that the walk goes on.
func TestEachAnswerIsToldAndNoRefusalIs(t *testing.T) {
	s, from, to := twoDays(t)
	walk, _, _ := newWalk(t, s, to.Add(30*day), from, to)
	told := 0
	walk.Kalshi.Answered = func() { told++ }
	s.refuse = []refusal{{status: 429}, {status: 503}}
	if err := walk.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if told == 0 || told != len(s.asked)-2 {
		t.Errorf("%d answers told of %d requests, of which 2 were refused", told, len(s.asked))
	}
}
