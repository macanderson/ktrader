package past

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sort"
	"strings"
	"time"
)

// A day passes when the contracts in its trades and Kalshi's own volume are at most this far
// apart, market by market and then added up: one part in a thousand.
const allowedApart = 1000

// Count is a number of contracts in millionths. Kalshi sends them as text with two decimals.
type Count int64

const countScale = 1_000_000

// ParseCount is exact or an error. It never rounds.
func ParseCount(text string) (Count, error) {
	whole, part, _ := strings.Cut(text, ".")
	if whole == "" || len(part) > 6 || strings.ContainsAny(text, "+-eE ") {
		return 0, fmt.Errorf("%q is not a count with at most six decimals", text)
	}
	var n int64
	for _, digit := range whole + part + strings.Repeat("0", 6-len(part)) {
		if digit < '0' || digit > '9' || n > (1<<62)/10 {
			return 0, fmt.Errorf("%q is not a count with at most six decimals", text)
		}
		n = n*10 + int64(digit-'0')
	}
	return Count(n), nil
}

func (c Count) String() string {
	return strings.TrimSuffix(strings.TrimRight(fmt.Sprintf("%d.%06d", c/countScale, c%countScale), "0"), ".")
}

// Apart is one market whose trades and candles do not agree.
type Apart struct {
	Ticker         string
	Traded, Volume Count
}

// DayCheck compares one UTC day. It holds counts only, and never a price.
type DayCheck struct {
	Date string
	// Hours without a file.
	NoTrades, NoCandles []int
	Trades, Markets     int
	// Contracts in the trades, of those in block trades, and in Kalshi's candles.
	Traded, Block, Volume Count
	// The differences of all markets added up, whichever way they point.
	Difference Count
	Apart      []Apart
	// NoList: the candles were asked without a list of the day's markets, so a market whose
	// trades are all missing was not asked for. Listed counts the markets on the list.
	NoList bool
	Listed int
	// Markets with a stored trade that the list lacks: the list is not whole.
	NotListed []string
	// Trades whose count and candles whose volume are not text with two decimals, as the
	// columns of `trades` and `candles_1m` hold them. The sums lack them.
	Uncounted, Unmeasured int
	// Lines that are no trade, no candle and no note of the walk.
	Odd int
	// Trades that Kalshi gave for another hour than the one of their `created_time`.
	Outside int64
}

// OK is true when every hour is there and the day is within one part in a thousand.
func (d DayCheck) OK() bool {
	return len(d.NoTrades) == 0 && len(d.NoCandles) == 0 && d.Difference*allowedApart <= d.Volume
}

// Print writes the result for a person or a log. Tickers and counts, never a price: the
// sealed markets are in these files too.
func (d DayCheck) Print(out io.Writer) {
	fmt.Fprintf(out, "%s: %d trades in %d markets\n", d.Date, d.Trades, d.Markets)
	fmt.Fprintf(out, "contracts in the trades  %s (in block trades %s)\n", d.Traded, d.Block)
	fmt.Fprintf(out, "Kalshi's volume          %s\n", d.Volume)
	share := "no volume to compare with"
	if d.Volume > 0 {
		share = fmt.Sprintf("%.4f%% of the volume", 100*float64(d.Difference)/float64(d.Volume))
	}
	fmt.Fprintf(out, "apart                    %s, %s, allowed 0.1%%\n", d.Difference, share)
	if len(d.NoTrades) > 0 {
		fmt.Fprintf(out, "hours without a file of trades: %v\n", d.NoTrades)
	}
	if len(d.NoCandles) > 0 {
		fmt.Fprintf(out, "hours without a file of candles: %v\n", d.NoCandles)
	}
	for i, market := range d.Apart {
		if i == 20 {
			fmt.Fprintf(out, "and %d more markets\n", len(d.Apart)-i)
			break
		}
		fmt.Fprintf(out, "  %s: trades %s, volume %s\n", market.Ticker, market.Traded, market.Volume)
	}
	if d.OK() {
		fmt.Fprintln(out, "ok")
	} else {
		fmt.Fprintln(out, "NOT OK. Run the day again: `past run` with PAST_FROM and PAST_TO around it and a PAST_NAME of its own.")
	}
}

// Check reads the 48 files of a day and compares, market by market, the contracts in the
// trades with the volume in the one-minute candles. Both are Kalshi's, from two endpoints.
func Check(ctx context.Context, store Store, from time.Time) (DayCheck, error) {
	from = from.UTC().Truncate(day)
	result := DayCheck{Date: from.Format(time.DateOnly)}
	traded, volume := map[string]Count{}, map[string]Count{}
	for hour := range 24 {
		at := from.Add(time.Duration(hour) * time.Hour)
		err := eachLine(ctx, store, Key(TradeStream, at), func(_ int64, data []byte) error {
			var line struct {
				Type string `json:"type"`
				Msg  struct {
					Ticker string `json:"ticker"`
					Count  string `json:"count_fp"`
					Block  bool   `json:"is_block_trade"`
				} `json:"msg"`
			}
			if json.Unmarshal(data, &line) != nil || line.Type != TradeType {
				return nil
			}
			count, err := ParseCount(line.Msg.Count)
			if err != nil {
				return fmt.Errorf("a trade of %s: %w", line.Msg.Ticker, err)
			}
			result.Trades++
			result.Traded += count
			if line.Msg.Block {
				result.Block += count
			}
			traded[line.Msg.Ticker] += count
			return nil
		})
		if errors.Is(err, ErrNoFile) {
			result.NoTrades = append(result.NoTrades, hour)
		} else if err != nil {
			return result, err
		}
		err = eachLine(ctx, store, Key(CandleStream, at), func(_ int64, data []byte) error {
			var line struct {
				Type   string `json:"type"`
				Ticker string `json:"ticker"`
				// The live endpoint calls it `volume_fp`, the archive `volume`.
				Msg struct {
					Live    *string `json:"volume_fp"`
					Archive *string `json:"volume"`
				} `json:"msg"`
			}
			if json.Unmarshal(data, &line) != nil || line.Type != CandleType {
				return nil
			}
			text := line.Msg.Live
			if text == nil {
				text = line.Msg.Archive
			}
			if text == nil {
				return fmt.Errorf("a candle of %s has no volume", line.Ticker)
			}
			count, err := ParseCount(*text)
			if err != nil {
				return fmt.Errorf("a candle of %s: %w", line.Ticker, err)
			}
			result.Volume += count
			volume[line.Ticker] += count
			return nil
		})
		if errors.Is(err, ErrNoFile) {
			result.NoCandles = append(result.NoCandles, hour)
		} else if err != nil {
			return result, err
		}
	}
	result.Markets = len(traded)
	for ticker := range volume {
		if _, known := traded[ticker]; !known {
			traded[ticker] = 0
		}
	}
	for ticker, count := range traded {
		if gap := count - volume[ticker]; gap != 0 {
			result.Difference += max(gap, -gap)
			result.Apart = append(result.Apart, Apart{ticker, count, volume[ticker]})
		}
	}
	sort.Slice(result.Apart, func(i, j int) bool {
		a, b := result.Apart[i], result.Apart[j]
		gapA, gapB := max(a.Traded-a.Volume, a.Volume-a.Traded), max(b.Traded-b.Volume, b.Volume-b.Traded)
		if gapA != gapB {
			return gapA > gapB
		}
		return a.Ticker < b.Ticker
	})
	return result, nil
}
