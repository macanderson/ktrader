package past

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// The list of the made-up day's markets: every market of madeUp, and one that never trades.
var dayMarkets = []string{"KXMADEUP-A", "KXMADEUP-B", "KXMADEUP-C", "KXBTC15M-MADEUP", "KXFAKE-26-X", "KXFAKE-26-Y", "KXOTHER-1", "KXOTHER-2", "KXOTHER-3", "KXQUIET-1"}

// One day of made-up trades, walked into a folder that holds the list of the day's markets.
func walkedDay(t *testing.T, change func(*standIn)) (*standIn, Folder, time.Time) {
	return walkedDayWith(t, dayMarkets, true, change)
}

// walkedDayWith is the same day with another list, or with none.
func walkedDayWith(t *testing.T, list []string, listed bool, change func(*standIn)) (*standIn, Folder, time.Time) {
	return walkedDayLeaving(t, nil, list, listed, change)
}

// walkedDayLeaving is the same day without candles of the markets that `leaveOut` names.
func walkedDayLeaving(t *testing.T, leaveOut, list []string, listed bool, change func(*standIn)) (*standIn, Folder, time.Time) {
	from, to := date(t, "2026-11-03T00:00:00Z"), date(t, "2026-11-04T00:00:00Z")
	s := newStandIn(t, date(t, "2026-11-03T14:20:00Z"), madeUp(5, 4000, from.Add(-2*time.Hour), to.Add(2*time.Hour)))
	s.archived["KXOTHER-3"] = true
	if change != nil {
		change(s)
	}
	walk, _, folder := newWalk(t, s, to.Add(10*day), from, to)
	walk.LeaveOut = leaveOut
	if listed {
		if _, err := PutMarkets(context.Background(), folder, t.TempDir(), from, strings.NewReader(strings.Join(list, "\n"))); err != nil {
			t.Fatal(err)
		}
	}
	if err := walk.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	return s, folder, from
}

func TestADayWhoseTradesAddUpToKalshisVolumePasses(t *testing.T) {
	s, folder, from := walkedDay(t, nil)
	result, err := Check(context.Background(), folder, from)
	if err != nil {
		t.Fatal(err)
	}
	var contracts, block Count
	trades := 0
	for _, trade := range s.trades {
		if !trade.at.Before(from) && trade.at.Before(from.Add(day)) {
			trades++
			contracts += trade.count
			if strings.Contains(trade.raw, `"is_block_trade":true`) {
				block += trade.count
			}
		}
	}
	if !result.OK() || result.Difference != 0 || len(result.Apart) != 0 {
		t.Errorf("not ok: %+v", result)
	}
	if result.Trades != trades || result.Traded != contracts || result.Volume != contracts || result.Block != block || result.Markets != 9 {
		t.Errorf("counted %d trades with %s contracts (%s in blocks) and a volume of %s in %d markets, want %d with %s (%s) in 9",
			result.Trades, result.Traded, result.Block, result.Volume, result.Markets, trades, contracts, block)
	}
	if block == 0 {
		t.Fatal("the made-up day has no block trade: the test proves nothing")
	}
	if result.NoList || result.Listed != len(dayMarkets) || len(result.NotListed) != 0 {
		t.Errorf("the list had %d markets, the check says %d (no list: %v, traded and not on it: %v)", len(dayMarkets), result.Listed, result.NoList, result.NotListed)
	}
	// The market that the list names and that never traded was asked for, and costs the day nothing.
	if !slices.ContainsFunc(s.asked, func(asked string) bool { return strings.Contains(asked, "KXQUIET-1") }) {
		t.Error("the market that only the list names was not asked for candles")
	}
	// README.md, "What it costs": without a candle it costs a place in a batch and a request of its own.
	var quiet []string
	for _, asked := range s.asked {
		if strings.Contains(asked, "KXQUIET-1") {
			quiet = append(quiet, asked)
		}
	}
	if len(quiet) != 2 || !strings.Contains(quiet[0], "/markets/candlesticks?") || !strings.Contains(quiet[1], "/historical/markets/KXQUIET-1/candlesticks") {
		t.Errorf("a quiet market of a young day was asked with %v, want a batch and then the archive", quiet)
	}
}

// Both sums of the check came from the markets with a stored trade, so a market whose trades
// are all missing was in neither and the day passed. The list of the day's markets comes from
// Kalshi's lists of markets instead, and its candles show the volume that no trade explains.
func TestAMarketWhoseTradesAreAllMissingFailsTheDayThatHasAListOfItsMarkets(t *testing.T) {
	var gone Count
	_, folder, from := walkedDay(t, func(s *standIn) {
		gone = hide(s, date(t, "2026-11-03T00:00:00Z"), "KXOTHER-2", 1)
	})
	result, err := Check(context.Background(), folder, from)
	if err != nil {
		t.Fatal(err)
	}
	if gone == 0 || result.OK() || result.Markets != 8 || result.Difference != gone || len(result.Apart) != 1 || result.Apart[0] != (Apart{"KXOTHER-2", 0, gone}) {
		t.Errorf("all %s contracts of one market hidden: ok=%v, %d markets with a trade, apart %s in %v", gone, result.OK(), result.Markets, result.Difference, result.Apart)
	}
	var out bytes.Buffer
	result.Print(&out)
	if !strings.Contains(out.String(), "NOT OK") || !strings.Contains(out.String(), "KXOTHER-2: trades 0, volume "+gone.String()) {
		t.Errorf("printed:\n%s", out.String())
	}
}

// Without the list the check cannot see such a market, so it must not say that the day is whole.
func TestADayWithoutAListOfItsMarketsDoesNotPass(t *testing.T) {
	for _, hidden := range []float64{0, 1} {
		_, folder, from := walkedDayWith(t, nil, false, func(s *standIn) {
			if hidden > 0 {
				hide(s, date(t, "2026-11-03T00:00:00Z"), "KXOTHER-2", hidden)
			}
		})
		result, err := Check(context.Background(), folder, from)
		if err != nil {
			t.Fatal(err)
		}
		var out bytes.Buffer
		result.Print(&out)
		if result.OK() || !result.NoList || !strings.Contains(out.String(), "no list of the day's markets") || !strings.Contains(out.String(), "NOT OK") {
			t.Errorf("hidden %v: ok=%v, no list=%v, printed:\n%s", hidden, result.OK(), result.NoList, out.String())
		}
	}
}

// Combos are so many that a day of their candles takes days, so the long walk leaves them out. Nothing is
// asked for them, the check counts them apart, and what is wrong with another market still fails the day.
func TestMarketsThatAreLeftOutAreNotAskedAndTheOthersAreChecked(t *testing.T) {
	leaveOut := []string{"KXMADEUP-", "KXQUIET-"}
	for _, c := range []struct {
		name   string
		listed bool
		// Of this market, this share of the trades is hidden.
		market string
		hidden float64
		ok     bool
		says   string
	}{
		{"a whole day", true, "", 0, true, "\nok\n"},
		{"a day that lacks trades of a market that was asked", true, "KXOTHER-2", 1, false, "NOT OK. Run the day again"},
		{"a whole day without a list", false, "", 0, false, "NOT OK, for want of the list alone"},
		{"a day without a list that lacks trades", false, "KXBTC15M-MADEUP", 0.1, false, "NOT OK. Run the day again"},
	} {
		s, folder, from := walkedDayLeaving(t, leaveOut, dayMarkets, c.listed, func(s *standIn) {
			if c.hidden > 0 {
				hide(s, date(t, "2026-11-03T00:00:00Z"), c.market, c.hidden)
			}
		})
		for _, asked := range s.asked {
			if strings.Contains(asked, "candlesticks") && (strings.Contains(asked, "KXMADEUP-") || strings.Contains(asked, "KXQUIET-")) {
				t.Errorf("%s: asked %s", c.name, asked)
			}
		}
		var left, all Count
		for _, trade := range s.trades {
			if !trade.at.Before(from) && trade.at.Before(from.Add(day)) && !s.hidden[trade.id] {
				all += trade.count
				if strings.HasPrefix(trade.ticker, "KXMADEUP-") {
					left += trade.count
				}
			}
		}
		result, err := Check(context.Background(), folder, from)
		if err != nil {
			t.Fatal(err)
		}
		var out bytes.Buffer
		result.Print(&out)
		if result.OK() != c.ok || result.LeftOut != 3 || left == 0 || result.LeftOutTraded != left || result.Traded != all || len(result.NotListed) != 0 ||
			!strings.Contains(out.String(), c.says) || !strings.Contains(out.String(), "3 markets with "+left.String()+" contracts, not compared") {
			t.Errorf("%s: %+v, printed:\n%s", c.name, result, out.String())
		}
		if c.hidden == 0 && (result.Difference != 0 || result.Volume != all-left) {
			t.Errorf("%s: a volume of %s, apart %s", c.name, result.Volume, result.Difference)
		}
		if want := len(dayMarkets) - 4; c.listed && result.Listed != want {
			t.Errorf("%s: %d markets of the list were asked, want %d", c.name, result.Listed, want)
		}
	}
}

// A list that lacks a market with a stored trade is not the whole list: it may lack others too.
func TestATradedMarketThatTheListLacksFailsTheDay(t *testing.T) {
	list := slices.DeleteFunc(slices.Clone(dayMarkets), func(ticker string) bool { return ticker == "KXMADEUP-C" })
	_, folder, from := walkedDayWith(t, list, true, nil)
	result, err := Check(context.Background(), folder, from)
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	result.Print(&out)
	// Its candles were asked all the same: the trades name it.
	if result.OK() || result.Difference != 0 || !slices.Equal(result.NotListed, []string{"KXMADEUP-C"}) || !strings.Contains(out.String(), "KXMADEUP-C") {
		t.Errorf("ok=%v, apart %s, not on the list %v, printed:\n%s", result.OK(), result.Difference, result.NotListed, out.String())
	}
}

// An empty list is a list: no market could trade. One that does all the same is not on it.
func TestAListIsOneTickerALineAndRefusesWhatIsNoTicker(t *testing.T) {
	folder := Folder(t.TempDir())
	day0 := date(t, "2026-11-03T00:00:00Z")
	n, err := PutMarkets(context.Background(), folder, t.TempDir(), day0, strings.NewReader("KXMADEUP-B\n\n  KXMADEUP-A \r\nKXMADEUP-B\n"))
	if err != nil || n != 2 {
		t.Fatalf("%d markets, %v", n, err)
	}
	tickers, listed, err := marketsOf(context.Background(), folder, day0)
	if err != nil || !listed || !slices.Equal(tickers, []string{"KXMADEUP-A", "KXMADEUP-B"}) {
		t.Errorf("read %v, listed %v, %v", tickers, listed, err)
	}
	if _, listed, err := marketsOf(context.Background(), folder, day0.Add(day)); listed || err != nil {
		t.Errorf("a day without a list: listed %v, %v", listed, err)
	}
	if n, err := PutMarkets(context.Background(), folder, t.TempDir(), day0.Add(day), strings.NewReader("")); n != 0 || err != nil {
		t.Errorf("an empty list: %d, %v", n, err)
	}
	if tickers, listed, err := marketsOf(context.Background(), folder, day0.Add(day)); !listed || len(tickers) != 0 || err != nil {
		t.Errorf("an empty list read back: %v, listed %v, %v", tickers, listed, err)
	}
	for _, bad := range []string{"KXMADEUP-A,KXMADEUP-B", "two words", `"KXMADEUP-A"`} {
		if _, err := PutMarkets(context.Background(), folder, t.TempDir(), day0, strings.NewReader(bad)); err == nil {
			t.Errorf("%q was taken as a ticker", bad)
		}
	}
}

// madeDay stores a day by hand: its first hour holds these trades and candles, as Kalshi's
// objects, and every other hour is empty. The list of the day's markets named `listed` markets.
func madeDay(t *testing.T, trades []string, candles [][2]string, more ...string) (Folder, time.Time) {
	t.Helper()
	from := date(t, "2026-11-03T00:00:00Z")
	folder := Folder(t.TempDir())
	at := from.Add(26 * time.Hour)
	for hour := range 24 {
		start := from.Add(time.Duration(hour) * time.Hour)
		for _, stream := range []string{TradeStream, CandleStream} {
			file, err := newRawFile(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			fields := map[string]any{"stream": stream, "start": start.Unix(), "end": start.Add(time.Hour).Unix(), "rows": 0, "walk": "made-up"}
			if hour == 0 && stream == TradeStream {
				for _, msg := range trades {
					if err := file.frame(at, TradeType, "/markets/trades", 0, "", []byte(msg)); err != nil {
						t.Fatal(err)
					}
				}
				for _, line := range more {
					if err := file.line(at, []byte(line)); err != nil {
						t.Fatal(err)
					}
				}
				fields["rows"] = len(trades)
			}
			if hour == 0 && stream == CandleStream {
				for _, candle := range candles {
					if err := file.frame(at, CandleType, "/markets/candlesticks", 0, `,"ticker":"`+candle[0]+`"`, []byte(candle[1])); err != nil {
						t.Fatal(err)
					}
				}
				fields["rows"], fields["markets"], fields["listed"] = len(candles), len(trades), 1
				fields["without_candles"], fields["not_listed"] = []string{}, []string{}
			}
			if err := firstError(file.note(at, "window", fields), file.finish(), folder.Put(context.Background(), Key(stream, start), file.path)); err != nil {
				t.Fatal(err)
			}
			file.drop()
		}
	}
	return folder, from
}

const madeTrade = `{"trade_id":"made-up-1","ticker":"KXMADEUP-A","count_fp":%s,"yes_price_dollars":"0.5600","no_price_dollars":"0.4400","created_time":"2026-11-03T00:15:30.5Z","is_block_trade":%s}`

func madeCandle(volume string) [2]string {
	return [2]string{"KXMADEUP-A", `{"end_period_ts":1793665020,` + volume + `}`}
}

// `past check` left out every line whose JSON did not fit its struct, without a word: a block
// flag as text took the whole trade with it, and the day's sums were printed over what was left.
func TestATradeWithAFieldInAnotherFormStillCounts(t *testing.T) {
	folder, from := madeDay(t, []string{fmt.Sprintf(madeTrade, `"7.00"`, `"no"`)}, [][2]string{madeCandle(`"volume_fp":"7.00"`)})
	result, err := Check(context.Background(), folder, from)
	if err != nil {
		t.Fatal(err)
	}
	if !result.OK() || result.Trades != 1 || result.Markets != 1 || result.Traded != 7*countScale || result.Volume != 7*countScale || result.Block != 0 || result.Uncounted != 0 {
		t.Errorf("%+v", result)
	}
}

// What the columns of `trades` and `candles_1m` cannot hold is in neither sum, in SQL and here.
// Such a day does not pass, and the check says how many lines its sums lack.
// What a line looks like that the sums lack, and what the check has to say about its day.
type lackingDay struct {
	trade  string
	candle [2]string
	more   []string
	// Trades without a count, candles without a volume, lines of no kind.
	uncounted, unmeasured, odd int
	traded, volume             Count
	says                       string
}

var lackingDays = map[string]lackingDay{
	"a count that is a number, and a candle with both names of its volume": {
		fmt.Sprintf(madeTrade, `7.00`, `false`), madeCandle(`"volume":9,"volume_fp":"9.00"`), nil,
		1, 0, 0, 0, 9 * countScale, "1 trades without a count",
	},
	"a count with one decimal": {
		fmt.Sprintf(madeTrade, `"7.5"`, `false`), madeCandle(`"volume_fp":"7.50"`), nil,
		1, 0, 0, 0, 7_500_000, "1 trades without a count",
	},
	"a volume that is a number": {
		fmt.Sprintf(madeTrade, `"7.00"`, `false`), madeCandle(`"volume_fp":7.00`), nil,
		0, 1, 0, 7 * countScale, 0, "1 candles without a volume",
	},
	"a candle without a volume": {
		fmt.Sprintf(madeTrade, `"7.00"`, `false`), madeCandle(`"open_interest_fp":"1.00"`), nil,
		0, 1, 0, 7 * countScale, 0, "1 candles without a volume",
	},
	"a line of a type that no table takes, and a trade that is no object": {
		fmt.Sprintf(madeTrade, `"7.00"`, `false`), madeCandle(`"volume":"7.00"`),
		[]string{`{"type":"trade_of_tomorrow","from":"/markets/trades","sent_ms":0,"msg":{"count_fp":"3.00"}}`, `{"type":"trade","from":"/markets/trades","sent_ms":0,"msg":"no object"}`},
		0, 0, 2, 7 * countScale, 7 * countScale, "2 lines that are no trade, candle or note",
	},
}

func TestALineThatTheSumsLackFailsTheDayAndIsCounted(t *testing.T) {
	for name, c := range lackingDays {
		folder, from := madeDay(t, []string{c.trade}, [][2]string{c.candle}, c.more...)
		result, err := Check(context.Background(), folder, from)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		var out bytes.Buffer
		result.Print(&out)
		if result.Uncounted != c.uncounted || result.Unmeasured != c.unmeasured || result.Odd != c.odd || result.Traded != c.traded || result.Volume != c.volume ||
			result.Trades != 1 || result.OK() || !strings.Contains(out.String(), c.says) || !strings.Contains(out.String(), "NOT OK") {
			t.Errorf("%s: %+v, printed:\n%s", name, result, out.String())
		}
	}
}

// Trades that both checks have to add up in the same way. `says` is empty for a day that passes.
type twiceDay struct {
	trades []string
	volume string
	count  int
	traded Count
	says   string
}

func tradeOf(id, count, at string) string {
	return fmt.Sprintf(`{%s"ticker":"KXMADEUP-A","count_fp":%s,"yes_price_dollars":"0.5600","no_price_dollars":"0.4400","created_time":%s,"is_block_trade":false}`, id, count, at)
}

var twiceDays = func() map[string]twiceDay {
	const first, noon = `"trade_id":"made-up-1",`, `"2026-11-03T12:00:00Z"`
	return map[string]twiceDay{
		"two trades without an id":               {[]string{tradeOf("", `"7.00"`, noon), tradeOf("", `"7.00"`, noon)}, "14.00", 2, 14 * countScale, ""},
		"two trades whose id is a number":        {[]string{tradeOf(`"trade_id":1,`, `"7.00"`, noon), tradeOf(`"trade_id":1,`, `"7.00"`, noon)}, "14.00", 2, 14 * countScale, ""},
		"one trade twice":                        {[]string{tradeOf(first, `"7.00"`, noon), tradeOf(first, `"7.00"`, noon)}, "7.00", 1, 7 * countScale, ""},
		"one trade twice, once without a count":  {[]string{tradeOf(first, `null`, noon), tradeOf(first, `"7.00"`, noon)}, "7.00", 1, 7 * countScale, ""},
		"one trade with two counts":              {[]string{tradeOf(first, `"7.00"`, noon), tradeOf(first, `"6.00"`, noon), tradeOf(first, `"7.00"`, noon)}, "7.00", 1, 7 * countScale, "1 trades stand in the files with two different counts"},
		"a count with a zero in front":           {[]string{tradeOf(first, `"07.00"`, noon)}, "7.00", 1, 0, "1 trades without a count"},
		"a count below one":                      {[]string{tradeOf(first, `"0.07"`, noon)}, "0.07", 1, 70_000, ""},
		"a count below zero":                     {[]string{tradeOf(first, `"-7.00"`, noon)}, "-7.00", 1, 0, "1 trades without a count"},
		"the largest count that can be added up": {[]string{tradeOf(first, `"4611686018427.38"`, noon)}, "4611686018427.38", 1, 4_611_686_018_427_380_000, ""},
		"a count above it":                       {[]string{tradeOf(first, `"4611686018427.39"`, noon)}, "4611686018427.39", 1, 0, "1 trades without a count"},
		"a trade without a time":                 {[]string{tradeOf(first, `"7.00"`, `null`)}, "0.00", 0, 0, "1 trades without a created_time"},
		"a trade in the day's last instant":      {[]string{tradeOf(first, `"7.00"`, `"2026-11-03T23:59:59.999999Z"`)}, "7.00", 1, 7 * countScale, ""},
		"a trade of the next day":                {[]string{tradeOf(first, `"7.00"`, `"2026-11-04T00:00:00Z"`)}, "0.00", 0, 0, ""},
		"a trade of the day before":              {[]string{tradeOf(first, `"7.00"`, `"2026-11-02T23:59:59.999Z"`)}, "0.00", 0, 0, ""},
	}
}()

func TestATradeCountsOnceOnTheDayOfItsTime(t *testing.T) {
	for name, c := range twiceDays {
		folder, from := madeDay(t, c.trades, [][2]string{madeCandle(`"volume_fp":"` + c.volume + `"`)})
		result, err := Check(context.Background(), folder, from)
		if err != nil {
			t.Fatal(err)
		}
		var out bytes.Buffer
		result.Print(&out)
		if result.Trades != c.count || result.Traded != c.traded || result.OK() != (c.says == "") || !strings.Contains(out.String(), c.says) {
			t.Errorf("%s: %+v, printed:\n%s", name, result, out.String())
		}
	}
}

// stopsAfter is a store that fails when this many files of candles are in it. It keeps the files
// of candles that it replaced, by key.
type stopsAfter struct {
	Folder
	left     int
	replaced Folder
}

func (s *stopsAfter) Put(ctx context.Context, key, path string) error {
	if strings.Contains(key, "/stream="+CandleStream+"/") {
		if s.left == 0 {
			return errors.New("killed")
		}
		s.left--
		if err := s.replaced.Put(ctx, key, filepath.Join(string(s.Folder), filepath.FromSlash(key))); err != nil {
			return err
		}
	}
	return s.Folder.Put(ctx, key, path)
}

// halfAgain walks the made-up day, stores a whole list, and walks it again until `files` files
// of candles are replaced. All trades of KXLATE-1 are missing, and only the whole list names it.
// The second folder holds the files that were replaced.
func halfAgain(t *testing.T, firstList bool, files int) (Folder, Folder, time.Time) {
	t.Helper()
	s, folder, from := walkedDayWith(t, dayMarkets, firstList, func(s *standIn) {
		s.trades = append(s.trades, fakeTrade{id: "made-up-late", ticker: "KXLATE-1", at: date(t, "2026-11-03T15:20:00Z"), count: 50_000 * countScale})
		s.hidden["made-up-late"] = true
	})
	if _, err := PutMarkets(context.Background(), folder, t.TempDir(), from, strings.NewReader("KXLATE-1\n"+strings.Join(dayMarkets, "\n"))); err != nil {
		t.Fatal(err)
	}
	replaced := Folder(t.TempDir())
	walk, _, _ := newWalk(t, s, from.Add(11*day), from, from.Add(day))
	walk.Name, walk.Store = "again", &stopsAfter{folder, files, replaced}
	if err := walk.Run(context.Background()); (err != nil) != (files < 24) {
		t.Fatalf("stopped after %d files: %v", files, err)
	}
	return folder, replaced, from
}

// The files of candles are replaced one after another, and the first hour's note speaks for the
// whole day. A run that ended in between left new files beside old ones that were asked without
// the list, and the day passed though a market on the list lacked all its trades.
func TestADayAskedAgainOnlyInPartDoesNotPass(t *testing.T) {
	check := func(folder Folder, from time.Time, name string, walks int) {
		t.Helper()
		result, err := Check(context.Background(), folder, from)
		if err != nil {
			t.Fatal(err)
		}
		var out bytes.Buffer
		result.Print(&out)
		if result.OK() || result.CandleWalks != walks || strings.Contains(out.String(), "from 2 walks") != (walks == 2) {
			t.Errorf("%s: ok=%v, %d walks, printed:\n%s", name, result.OK(), result.CandleWalks, out.String())
		}
	}
	for _, firstList := range []bool{false, true} {
		folder, replaced, from := halfAgain(t, firstList, 24)
		check(folder, from, "the second walk ended", 1)
		// The files go from the first hour to the last. Put back from the last on, they stand as a
		// run leaves them that ended after any number of files.
		for hour := 23; hour > 0; hour-- {
			key := Key(CandleStream, from.Add(time.Duration(hour)*time.Hour))
			if err := folder.Put(context.Background(), key, filepath.Join(string(replaced), filepath.FromSlash(key))); err != nil {
				t.Fatal(err)
			}
			// With a list before, a few places are enough: a check of a day takes its time in CI.
			if !firstList || hour%11 == 1 {
				check(folder, from, fmt.Sprintf("%d files replaced, a list before: %v", hour, firstList), 2)
			}
		}
	}
	// The same from a run that really ended there.
	folder, _, from := halfAgain(t, false, 12)
	check(folder, from, "stopped after 12 files", 2)
}

// Files of a program that named no walk cannot be shown to be of one.
func TestFilesOfCandlesWithoutTheNameOfTheirWalkDoNotPass(t *testing.T) {
	d := DayCheck{Volume: countScale, Traded: countScale, CandleWalks: 1}
	if !d.OK() {
		t.Fatal("one walk does not pass")
	}
	for _, walks := range []int{0, 2, 24} {
		if d.CandleWalks = walks; d.OK() {
			t.Errorf("%d walks pass", walks)
		}
	}
}

// hide takes the newest trades of a market on the day from the trade endpoints until at least
// `share` of the day's contracts are gone. The candles go on counting them.
func hide(s *standIn, from time.Time, ticker string, share float64) Count {
	var whole, gone Count
	for _, trade := range s.trades {
		if !trade.at.Before(from) && trade.at.Before(from.Add(day)) {
			whole += trade.count
		}
	}
	for _, trade := range s.trades {
		if trade.ticker == ticker && !trade.at.Before(from) && trade.at.Before(from.Add(day)) && float64(gone) < share*float64(whole) {
			s.hidden[trade.id] = true
			gone += trade.count
		}
	}
	return gone
}

// Kalshi gives the candle that ends at `start_ts`, seen on 31 December 2026. Whether it gives
// the one that ends at `end_ts` its documents do not say, and a day must not hang on it: the
// last minute of every day would be missing.
func TestTheLastMinuteOfADayIsThereWhicheverWayKalshiCountsTheEndItWasAskedFor(t *testing.T) {
	for _, leftOut := range []bool{false, true} {
		s, folder, from := walkedDay(t, func(s *standIn) { s.candleEndLeftOut = leftOut })
		var last Count
		for _, trade := range s.trades {
			if !trade.at.Before(from.Add(day-time.Minute)) && trade.at.Before(from.Add(day)) {
				last += trade.count
			}
		}
		if last == 0 {
			t.Fatal("the made-up day has no trade in its last minute, so this test shows nothing")
		}
		result, err := Check(context.Background(), folder, from)
		if err != nil {
			t.Fatal(err)
		}
		if !result.OK() || result.Difference != 0 {
			t.Errorf("end left out %v: the day is apart by %s", leftOut, result.Difference)
		}
	}
}

func TestADayThatLacksMoreThanOneInAThousandFailsAndNamesTheMarket(t *testing.T) {
	var gone Count
	_, folder, from := walkedDay(t, func(s *standIn) {
		gone = hide(s, date(t, "2026-11-03T00:00:00Z"), "KXMADEUP-B", 0.0011)
	})
	result, err := Check(context.Background(), folder, from)
	if err != nil {
		t.Fatal(err)
	}
	if result.OK() || result.Difference != gone || len(result.Apart) != 1 || result.Apart[0].Ticker != "KXMADEUP-B" {
		t.Errorf("lacking %s: ok=%v, apart %s in %v", gone, result.OK(), result.Difference, result.Apart)
	}
	var out bytes.Buffer
	result.Print(&out)
	if !strings.Contains(out.String(), "NOT OK") || !strings.Contains(out.String(), "KXMADEUP-B: trades ") {
		t.Errorf("printed:\n%s", out.String())
	}
}

func TestADayThatLacksLessThanOneInAThousandPasses(t *testing.T) {
	var gone Count
	_, folder, from := walkedDay(t, func(s *standIn) {
		gone = hide(s, date(t, "2026-11-03T00:00:00Z"), "KXMADEUP-B", 0.0001)
	})
	result, err := Check(context.Background(), folder, from)
	if err != nil {
		t.Fatal(err)
	}
	if gone == 0 || !result.OK() || result.Difference != gone {
		t.Errorf("lacking %s: ok=%v, apart %s", gone, result.OK(), result.Difference)
	}
}

func TestDifferencesThatPointBothWaysDoNotCancel(t *testing.T) {
	d := DayCheck{Volume: 1000 * countScale, Traded: 1000 * countScale, Difference: 2 * countScale, CandleWalks: 1}
	if d.OK() {
		t.Error("two contracts apart in a thousand passed")
	}
	d.Difference = countScale
	if !d.OK() {
		t.Error("one contract apart in a thousand did not pass")
	}
}

func TestAMarketWithoutCandlesCountsAsApart(t *testing.T) {
	_, folder, from := walkedDay(t, func(s *standIn) { s.nowhere["KXFAKE-26-X"] = true })
	result, err := Check(context.Background(), folder, from)
	if err != nil {
		t.Fatal(err)
	}
	if result.OK() || len(result.Apart) != 1 || result.Apart[0].Ticker != "KXFAKE-26-X" || result.Apart[0].Volume != 0 {
		t.Errorf("ok=%v apart=%v", result.OK(), result.Apart)
	}
}

func TestAnHourWithoutAFileFailsTheDay(t *testing.T) {
	_, folder, from := walkedDay(t, nil)
	for _, stream := range []string{TradeStream, CandleStream} {
		if err := os.Remove(filepath.Join(string(folder), filepath.FromSlash(Key(stream, from.Add(5*time.Hour))))); err != nil {
			t.Fatal(err)
		}
	}
	result, err := Check(context.Background(), folder, from)
	if err != nil {
		t.Fatal(err)
	}
	if result.OK() || len(result.NoTrades) != 1 || result.NoTrades[0] != 5 || len(result.NoCandles) != 1 || result.NoCandles[0] != 5 {
		t.Errorf("ok=%v, hours without trades %v and without candles %v", result.OK(), result.NoTrades, result.NoCandles)
	}
}

// The files hold the markets that are sealed until the January test. A check may count them
// and may never show a price (the fixed contract of the all-data spec, "Kept shut"). So the
// same day with every price changed has to print the same, letter for letter.
func TestTheCheckPrintsNoPrice(t *testing.T) {
	var printed []string
	for _, otherPrices := range []bool{false, true} {
		_, folder, from := walkedDay(t, func(s *standIn) {
			s.otherPrices = otherPrices
			hide(s, date(t, "2026-11-03T00:00:00Z"), "KXBTC15M-MADEUP", 0.01)
		})
		if otherPrices {
			swapped := false
			for _, lines := range stored(t, folder) {
				for _, line := range lines {
					swapped = swapped || strings.Contains(string(line.Msg), `"open":"0.7100"`) || strings.Contains(string(line.Msg), `"open_dollars":"0.7100"`)
				}
			}
			if !swapped {
				t.Fatal("the prices were not changed: the test proves nothing")
			}
		}
		result, err := Check(context.Background(), folder, from)
		if err != nil {
			t.Fatal(err)
		}
		var out bytes.Buffer
		result.Print(&out)
		printed = append(printed, out.String())
	}
	if !strings.Contains(printed[0], "KXBTC15M-MADEUP: trades ") {
		t.Errorf("the market is not named:\n%s", printed[0])
	}
	if printed[0] != printed[1] {
		t.Errorf("other prices print another result:\n%s\n%s", printed[0], printed[1])
	}
}

func TestCountsAreExactOrAnError(t *testing.T) {
	for text, want := range map[string]Count{"0": 0, "12.00": 12_000_000, "0.5": 500_000, "7": 7_000_000, "1234567.123456": 1_234_567_123_456} {
		if got, err := ParseCount(text); err != nil || got != want {
			t.Errorf("%q gave %d, %v", text, got, err)
		}
	}
	for _, text := range []string{"", ".5", "1.1234567", "-1", "1e3", "1,5", "abc", " 1", "99999999999999999999"} {
		if got, err := ParseCount(text); err == nil {
			t.Errorf("%q gave %d and no error", text, got)
		}
	}
	for count, want := range map[Count]string{0: "0", 12_000_000: "12", 500_000: "0.5", 1_234_567_123_456: "1234567.123456"} {
		if count.String() != want {
			t.Errorf("%d prints as %s", count, count)
		}
	}
}
