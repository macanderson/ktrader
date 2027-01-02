package past

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// A batch may cover 10,000 candles, counted as minutes asked times markets, whatever exists
// (docs.kalshi.com, "Batch Get Market Candlesticks"). A day has 1,440 minutes.
const batchMarkets = 10_000 / 1440

// tickersOf is every market with a stored trade on that day, in order. A trade belongs to the
// day of its `created_time`: the file of the hour before can hold one of this day, and the
// day's own files one of another (trades.go). A trade without a time is taken for one of this day.
func (w *Walk) tickersOf(ctx context.Context, from time.Time) ([]string, error) {
	found := map[string]struct{}{}
	for hour := -1; hour < 24; hour++ {
		at := from.Add(time.Duration(hour) * time.Hour)
		err := eachLine(ctx, w.Store, Key(TradeStream, at), func(_ int64, data []byte) error {
			var line struct {
				Type string `json:"type"`
				Msg  struct {
					Ticker string `json:"ticker"`
					At     string `json:"created_time"`
				} `json:"msg"`
			}
			if json.Unmarshal(data, &line) != nil || line.Type != TradeType || line.Msg.Ticker == "" {
				return nil
			}
			made, err := time.Parse(time.RFC3339Nano, line.Msg.At)
			if err == nil && dayOf(made).Equal(from) || err != nil && hour >= 0 {
				found[line.Msg.Ticker] = struct{}{}
			}
			return nil
		})
		if hour < 0 && errors.Is(err, ErrNoFile) {
			// The walk began with this day.
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("the trades of %s: %w", stamp(at.Unix()), err)
		}
	}
	tickers := make([]string, 0, len(found))
	for ticker := range found {
		tickers = append(tickers, ticker)
	}
	sort.Strings(tickers)
	return tickers, nil
}

// begins says whether the ticker begins with one of these.
func begins(ticker string, with []string) bool {
	return slices.ContainsFunc(with, func(prefix string) bool { return strings.HasPrefix(ticker, prefix) })
}

func dayOf(at time.Time) time.Time { return at.UTC().Truncate(day) }

// candles stores the one-minute candles of the day that starts at `from`: 24 files, one for
// each hour. A candle belongs to the hour in which its minute starts, and `end_period_ts` is
// the end of the minute.
//
// Asked for are the markets with a stored trade on that day, and the markets of the day's list
// (markets.go) when the store has one. Only the list can show a market whose trades are all
// missing: its candles then have a volume that no stored trade explains. Without a list the
// day's note has no `listed`, and the check does not pass the day.
//
// A market that LeaveOut names is not asked. A day of late 2026 has hundreds of thousands of combos
// with a few trades each, and a day of them would take days (README.md, "How long candles take").
//
// The 24 files reach the store one after another. When a day is asked again and the run ends in
// between, files of two walks stand side by side, and the note of the first hour speaks for the
// new ones alone. So each file's note names its walk in `walk`, and the check wants one name.
func (w *Walk) candles(ctx context.Context, from time.Time) (int64, error) {
	traded, err := w.tickersOf(ctx, from)
	if err != nil {
		return 0, err
	}
	list, listed, err := marketsOf(ctx, w.Store, from)
	if err != nil {
		return 0, err
	}
	leftOut := len(traded)
	out := func(ticker string) bool { return begins(ticker, w.LeaveOut) }
	traded, list = slices.DeleteFunc(traded, out), slices.DeleteFunc(list, out)
	leftOut -= len(traded)
	// Both are in order. `notListed` is what the list lacks: it is not whole then.
	tickers := slices.Compact(slices.Sorted(slices.Values(slices.Concat(traded, list))))
	notListed := []string{}
	if listed {
		for _, ticker := range traded {
			if _, found := slices.BinarySearch(list, ticker); !found {
				notListed = append(notListed, ticker)
			}
		}
	}
	w.Log("candles of %s: asking for %d markets, %d with a trade are left out", from.Format(time.DateOnly), len(tickers), leftOut)
	var name [8]byte
	if _, err := rand.Read(name[:]); err != nil {
		return 0, err
	}
	start, end := from.Unix(), from.Add(day).Unix()
	var files [24]*rawFile
	for hour := range files {
		if files[hour], err = newRawFile(w.Dir); err != nil {
			return 0, err
		}
		defer files[hour].drop()
	}
	var rows [24]int64
	got := map[string]bool{}
	write := func(from string, sent int64, ticker string, list []json.RawMessage) error {
		name, err := json.Marshal(ticker)
		if err != nil {
			return err
		}
		received := w.Now()
		for _, raw := range list {
			var candle struct {
				End *int64 `json:"end_period_ts"`
			}
			if err := json.Unmarshal(raw, &candle); err != nil || candle.End == nil {
				return fmt.Errorf("a candle of %s has no end_period_ts", ticker)
			}
			if *candle.End <= start || *candle.End > end {
				continue
			}
			hour := max((*candle.End-60-start)/3600, 0)
			if err := files[hour].frame(received, CandleType, from, sent, `,"ticker":`+string(name), raw); err != nil {
				return err
			}
			rows[hour]++
			got[ticker] = true
		}
		return nil
	}
	query := url.Values{
		// One minute more than the day: Kalshi gives the candle that ends at `start_ts`, and its
		// documents do not say whether it gives the one that ends at `end_ts`. `write` drops
		// what belongs to another day.
		"start_ts": {strconv.FormatInt(start, 10)}, "end_ts": {strconv.FormatInt(end+60, 10)}, "period_interval": {"1"},
	}
	live := func(list []string) error {
		for len(list) > 0 {
			some := list[:min(batchMarkets, len(list))]
			list = list[len(some):]
			query.Set("market_tickers", strings.Join(some, ","))
			body, sent, err := w.Kalshi.get(ctx, "candles", "/markets/candlesticks", query, batchCost)
			if err != nil {
				return err
			}
			var answer struct {
				Markets []struct {
					Ticker string            `json:"market_ticker"`
					List   []json.RawMessage `json:"candlesticks"`
				} `json:"markets"`
			}
			if err := json.Unmarshal(body, &answer); err != nil {
				return err
			}
			for _, market := range answer.Markets {
				if err := write("/markets/candlesticks", sent, market.Ticker, market.List); err != nil {
					return err
				}
			}
		}
		return nil
	}
	archive := func(list []string) error {
		query.Del("market_tickers")
		for _, ticker := range list {
			body, sent, err := w.Kalshi.get(ctx, "archived candles", "/historical/markets/"+url.PathEscape(ticker)+"/candlesticks", query, archiveCost)
			if errors.Is(err, errNotFound) {
				continue
			}
			if err != nil {
				return err
			}
			var answer struct {
				List []json.RawMessage `json:"candlesticks"`
			}
			if err := json.Unmarshal(body, &answer); err != nil {
				return err
			}
			if err := write("/historical/markets/{ticker}/candlesticks", sent, ticker, answer.List); err != nil {
				return err
			}
		}
		return nil
	}
	missing := func(of []string) []string {
		lacking := []string{}
		for _, ticker := range of {
			if !got[ticker] {
				lacking = append(lacking, ticker)
			}
		}
		return lacking
	}
	// A market is in the archive once it settled before Kalshi's cutoff, and nothing in a trade
	// says when it settled. So one place is asked first, by the age of the day, and the other
	// for every market that the first had no candle for.
	first, second := archive, live
	if w.Now().Sub(from) <= w.BatchReach {
		first, second = live, archive
	}
	if err := first(tickers); err != nil {
		return 0, err
	}
	if err := second(missing(tickers)); err != nil {
		return 0, err
	}
	var total int64
	for hour, file := range files {
		at := from.Add(time.Duration(hour) * time.Hour)
		fields := map[string]any{"stream": CandleStream, "start": at.Unix(), "end": at.Add(time.Hour).Unix(), "rows": rows[hour], "walk": hex.EncodeToString(name[:])}
		if hour == 0 {
			// Markets that traded and have no candle anywhere. The check counts them as apart.
			// A market of the list without a trade and without a candle was quiet, and is not named.
			fields["markets"], fields["without_candles"] = len(traded), missing(traded)
			if listed {
				fields["listed"], fields["not_listed"] = len(list), notListed
			}
			if len(w.LeaveOut) > 0 {
				fields["left_out"], fields["left_out_by"] = leftOut, w.LeaveOut
			}
		}
		if err := firstError(file.note(w.Now(), "window", fields), file.finish()); err != nil {
			return 0, err
		}
		total += rows[hour]
	}
	if err := w.between("candles fetched"); err != nil {
		return 0, err
	}
	for hour, file := range files {
		if err := w.Store.Put(ctx, Key(CandleStream, from.Add(time.Duration(hour)*time.Hour)), file.path); err != nil {
			return 0, err
		}
		if hour == 11 {
			if err := w.between("half of the candles stored"); err != nil {
				return 0, err
			}
		}
	}
	if err := w.between("candles stored"); err != nil {
		return 0, err
	}
	if listed {
		w.Log("candles of %s: the list names %d markets, and %d with a trade are not on it", from.Format(time.DateOnly), len(list), len(notListed))
	} else {
		w.Log("candles of %s: no list of the day's markets (%s). Only markets with a stored trade were asked", from.Format(time.DateOnly), MarketsKey(from))
	}
	w.Log("candles of %s: %d of %d markets, %d with a trade and without a candle", from.Format(time.DateOnly), total, len(tickers), len(missing(traded)))
	return total, nil
}
