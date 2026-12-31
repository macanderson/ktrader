package past

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// One day of made-up trades, walked into a folder.
func walkedDay(t *testing.T, change func(*standIn)) (*standIn, Folder, time.Time) {
	from, to := date(t, "2026-11-03T00:00:00Z"), date(t, "2026-11-04T00:00:00Z")
	s := newStandIn(t, date(t, "2026-11-03T14:20:00Z"), madeUp(5, 4000, from.Add(-2*time.Hour), to.Add(2*time.Hour)))
	s.archived["KXOTHER-3"] = true
	if change != nil {
		change(s)
	}
	walk, _, folder := newWalk(t, s, to.Add(10*day), from, to)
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
	d := DayCheck{Volume: 1000 * countScale, Traded: 1000 * countScale, Difference: 2 * countScale}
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
