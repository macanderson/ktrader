package past

import (
	"cmp"
	"context"
	"crypto/sha256"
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
	// Hours without a file, or whose file lacks the walk's note at its end.
	NoTrades, NoCandles []int
	Trades, Markets     int
	// Contracts in the trades, of those in block trades, and in Kalshi's candles.
	Traded, Block, Volume Count
	// The differences of all markets added up, whichever way they point.
	Difference Count
	Apart      []Apart
	// Markets with a stored trade for which the walk asked no candles, because their tickers begin
	// with one of LeftOutBy, and their contracts. They are in Traded and not in Difference.
	LeftOut       int
	LeftOutTraded Count
	LeftOutBy     []string
	// NoList: the candles were asked without a list of the day's markets, so a market whose
	// trades are all missing was not asked for. Listed counts the markets on the list.
	NoList bool
	Listed int
	// Markets with a stored trade that the list lacks: the list is not whole.
	NotListed []string
	// Trades whose count and candles whose volume are not text with two decimals, as the
	// columns of `trades` and `candles_1m` hold them. The sums lack them.
	Uncounted, Unmeasured int
	// Trades that stand in the files with two different counts. The larger one is in the sums.
	TwoCounts int
	// Trades without a `created_time` that can be read: nobody knows their day. In no sum.
	NoTime int
	// How many walks wrote the day's files of candles. More than one: a run that asked the day
	// again ended before it had replaced them all, and the list may not count for the old ones.
	CandleWalks int
	// Trades in the day's files that are of another day by their `created_time`. They count there.
	OtherDay int
	// Lines that are no trade, no candle and no note of the walk.
	Odd int
	// Trades that Kalshi gave for another hour than the one of their `created_time`.
	Outside int64
}

// OK says nothing of the markets that were left out: Print names their number beside it.
// It is true when every hour is there, the candles were asked by one walk with a whole list of
// the day's markets, no line is left out of the sums, and the day is within one part in a thousand.
func (d DayCheck) OK() bool {
	return len(d.NoTrades) == 0 && len(d.NoCandles) == 0 && !d.NoList && len(d.NotListed) == 0 &&
		d.CandleWalks == 1 && d.TwoCounts == 0 && d.NoTime == 0 && d.Uncounted == 0 && d.Unmeasured == 0 && d.Odd == 0 && d.Difference*allowedApart <= d.Volume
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
	if len(d.LeftOutBy) > 0 {
		fmt.Fprintf(out, "left out by the walk      %d markets with %s contracts, not compared: tickers that begin with %s\n", d.LeftOut, d.LeftOutTraded, strings.Join(d.LeftOutBy, ", "))
	}
	if len(d.NoTrades) > 0 {
		fmt.Fprintf(out, "hours without a whole file of trades: %v\n", d.NoTrades)
	}
	if len(d.NoCandles) > 0 {
		fmt.Fprintf(out, "hours without a whole file of candles: %v\n", d.NoCandles)
	}
	for i, market := range d.Apart {
		if i == 20 {
			fmt.Fprintf(out, "and %d more markets\n", len(d.Apart)-i)
			break
		}
		fmt.Fprintf(out, "  %s: trades %s, volume %s\n", market.Ticker, market.Traded, market.Volume)
	}
	if d.NoList {
		fmt.Fprintf(out, "no list of the day's markets: candles were asked only for markets with a stored trade, so a market whose trades are all missing is in neither sum. Store the list (`past markets %s`, README.md) and run the day again\n", d.Date)
	} else {
		fmt.Fprintf(out, "markets on the day's list  %d\n", d.Listed)
	}
	if len(d.NotListed) > 0 {
		fmt.Fprintf(out, "%d markets have a stored trade and are not on the day's list, so the list is not whole. Make it again: %s\n", len(d.NotListed), strings.Join(d.NotListed[:min(20, len(d.NotListed))], " "))
	}
	if d.CandleWalks > 1 {
		fmt.Fprintf(out, "the files of candles are from %d walks: a run that asked the day again ended too early\n", d.CandleWalks)
	}
	if d.TwoCounts > 0 {
		fmt.Fprintf(out, "%d trades stand in the files with two different counts\n", d.TwoCounts)
	}
	if d.NoTime > 0 {
		fmt.Fprintf(out, "%d trades without a created_time that can be read: the contracts lack them\n", d.NoTime)
	}
	if d.Uncounted > 0 {
		fmt.Fprintf(out, "%d trades without a count that is text with two decimals: the contracts lack them\n", d.Uncounted)
	}
	if d.Unmeasured > 0 {
		fmt.Fprintf(out, "%d candles without a volume that is text with two decimals: Kalshi's volume lacks them\n", d.Unmeasured)
	}
	if d.Odd > 0 {
		fmt.Fprintf(out, "%d lines that are no trade, candle or note of the walk: somebody has to look\n", d.Odd)
	}
	if d.Outside > 0 {
		fmt.Fprintf(out, "%d trades came for another hour than the one of their created_time (trades.go)\n", d.Outside)
	}
	if d.OtherDay > 0 {
		fmt.Fprintf(out, "%d trades in the day's files are of another day and count there\n", d.OtherDay)
	}
	withList := d
	withList.NoList = false
	if d.OK() {
		fmt.Fprintln(out, "ok")
	} else if withList.OK() {
		fmt.Fprintln(out, "NOT OK, for want of the list alone: all that was asked agrees.")
	} else {
		fmt.Fprintln(out, "NOT OK. Run the day again: `past run` with PAST_FROM and PAST_TO around it and a PAST_NAME of its own.")
	}
}

// heldCount is a count that a column of the lake holds: JSON text with exactly two decimals
// that the number gives back letter for letter, so without a zero in front ("07.00"), as
// ../sql/past_trades.sql and ../sql/past_candles.sql ask of `count_fp` and of a volume. Anything else
// is in `extra` there and in no sum, so it is in no sum here either. A column also holds a count
// below zero, and one above 4611686018427.38, where ParseCount ends: sql/check_day.sql leaves
// both out.
func heldCount(raw json.RawMessage) (Count, bool) {
	var text string
	if json.Unmarshal(raw, &text) != nil {
		return 0, false
	}
	whole, part, _ := strings.Cut(text, ".")
	if len(part) != 2 || len(whole) > 1 && whole[0] == '0' {
		return 0, false
	}
	count, err := ParseCount(text)
	return count, err == nil
}

// A line of a raw file. `msg` is read field by field: a field in a form that was not seen yet
// must not take the whole line out of the sums.
type checkedLine struct {
	Type   string          `json:"type"`
	Event  string          `json:"event"`
	Ticker json.RawMessage `json:"ticker"`
	Msg    json.RawMessage `json:"msg"`
	// Of the walk's note at the end of a file.
	Start     int64    `json:"start"`
	Walk      string   `json:"walk"`
	Outside   int64    `json:"outside"`
	Markets   *int     `json:"markets"`
	Listed    *int     `json:"listed"`
	NotListed []string `json:"not_listed"`
	LeftOutBy []string `json:"left_out_by"`
}

// textOf is a JSON text, and empty for anything else, as `text_of` in ../sql/past_trades.sql.
func textOf(raw json.RawMessage) string {
	var text string
	if json.Unmarshal(raw, &text) != nil {
		return ""
	}
	return text
}

// objectOf is the fields of a JSON object, and false for anything else.
func objectOf(raw json.RawMessage) (map[string]json.RawMessage, bool) {
	var fields map[string]json.RawMessage
	return fields, json.Unmarshal(raw, &fields) == nil && fields != nil
}

// tradeSums adds up trades and counts each once by market and `trade_id`, as
// sql/check_day.sql groups them. One without an id cannot be told from another: each line counts.
type tradeSums struct {
	result *DayCheck
	traded map[string]Count
	// The key is a hash, so that a day of millions of trades fits into memory.
	seen map[[16]byte]countedTrade
}

type countedTrade struct {
	count                  Count
	held, block, twoCounts bool
}

func (s *tradeSums) add(ticker, id string, next countedTrade) {
	var key [16]byte
	if id != "" {
		whole := sha256.Sum256([]byte(ticker + "\x00" + id))
		key = [16]byte(whole[:16])
		if before, twice := s.seen[key]; twice {
			s.put(ticker, before, -1)
			next.twoCounts = before.twoCounts || before.held && next.held && before.count != next.count
			next.count, next.held, next.block = max(before.count, next.count), before.held || next.held, before.block || next.block
		}
		s.seen[key] = next
	}
	s.put(ticker, next, 1)
}

// put adds one trade to the sums, or takes it out again with a sign of -1.
func (s *tradeSums) put(ticker string, trade countedTrade, sign int) {
	s.result.Trades += sign
	if !trade.held {
		s.result.Uncounted += sign
	}
	if trade.twoCounts {
		s.result.TwoCounts += sign
	}
	if trade.block {
		s.result.Block += Count(sign) * trade.count
	}
	s.result.Traded += Count(sign) * trade.count
	s.traded[ticker] += Count(sign) * trade.count
}

// Check reads the 48 files of a day and compares, market by market, the contracts in the
// trades with the volume in the one-minute candles. Both are Kalshi's, from two endpoints.
// A trade belongs to the day of its `created_time`, and the hours beside the day can hold one of
// it (trades.go), so their files of trades are read too when they are there.
// sql/check_day.sql counts the same from the tables. The tests hold the two together for every
// case that README.md, "The check", names, and what differs stands there.
func Check(ctx context.Context, store Store, from time.Time) (DayCheck, error) {
	from = dayOf(from)
	result := DayCheck{Date: from.Format(time.DateOnly), NoList: true}
	traded, volume := map[string]Count{}, map[string]Count{}
	sums := tradeSums{&result, traded, map[[16]byte]countedTrade{}}
	walks := map[string]struct{}{}
	// note reads the walk's own line, and is true for the one that ends the file of the hour
	// `at`. Any other line that is no `kind` is of no table.
	note := func(line checkedLine, at time.Time) bool {
		if line.Type != NoteType {
			result.Odd++
			return false
		}
		result.Outside += line.Outside
		// The note of a day's first hour of candles says which markets were asked.
		if line.Event == "window" && line.Markets != nil {
			result.LeftOutBy = line.LeftOutBy
		}
		if line.Event == "window" && line.Markets != nil && line.Listed != nil {
			result.NoList, result.Listed, result.NotListed = false, *line.Listed, line.NotListed
		}
		return line.Event == "window" && line.Start == at.Unix()
	}
	for hour := -1; hour <= 24; hour++ {
		at := from.Add(time.Duration(hour) * time.Hour)
		beside, whole := hour < 0 || hour == 24, false
		err := eachLine(ctx, store, Key(TradeStream, at), func(_ int64, data []byte) error {
			var line checkedLine
			readable := json.Unmarshal(data, &line) == nil
			msg, isObject := objectOf(line.Msg)
			if !readable || line.Type != TradeType || !isObject {
				switch {
				case beside:
				case !readable:
					result.Odd++
				default:
					whole = note(line, at) || whole
				}
				return nil
			}
			made, err := time.Parse(time.RFC3339Nano, textOf(msg["created_time"]))
			if err != nil || !dayOf(made).Equal(from) {
				if err != nil && !beside {
					result.NoTime++
				} else if !beside {
					result.OtherDay++
				}
				return nil
			}
			count, held := heldCount(msg["count_fp"])
			sums.add(textOf(msg["ticker"]), textOf(msg["trade_id"]), countedTrade{count: count, held: held, block: string(msg["is_block_trade"]) == "true"})
			return nil
		})
		if err != nil && !errors.Is(err, ErrNoFile) {
			return result, err
		}
		if beside {
			continue
		}
		if !whole {
			result.NoTrades = append(result.NoTrades, hour)
		}
		whole = false
		err = eachLine(ctx, store, Key(CandleStream, at), func(_ int64, data []byte) error {
			var line checkedLine
			if json.Unmarshal(data, &line) != nil {
				result.Odd++
				return nil
			}
			msg, isObject := objectOf(line.Msg)
			if line.Type != CandleType || !isObject {
				if note(line, at) {
					whole = true
					// A file without a name cannot be shown to be of the same walk as another.
					walks[cmp.Or(line.Walk, fmt.Sprint(line.Start))] = struct{}{}
				}
				return nil
			}
			ticker := textOf(line.Ticker)
			// The live endpoint calls it `volume_fp`, the archive `volume`. With both, the
			// column of `candles_1m` holds the first.
			raw, live := msg["volume_fp"]
			if !live {
				raw = msg["volume"]
			}
			count, held := heldCount(raw)
			if !held {
				result.Unmeasured++
			}
			result.Volume += count
			volume[ticker] += count
			return nil
		})
		if err != nil && !errors.Is(err, ErrNoFile) {
			return result, err
		}
		if !whole {
			result.NoCandles = append(result.NoCandles, hour)
		}
	}
	result.CandleWalks = len(walks)
	result.Markets = len(traded)
	for ticker := range volume {
		if _, known := traded[ticker]; !known {
			traded[ticker] = 0
		}
	}
	for ticker, count := range traded {
		// One that has candles all the same is compared.
		if _, asked := volume[ticker]; !asked && begins(ticker, result.LeftOutBy) {
			result.LeftOut++
			result.LeftOutTraded += count
			continue
		}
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
