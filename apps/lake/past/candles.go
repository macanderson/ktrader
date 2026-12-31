package past

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

// A batch may cover 10,000 candles, counted as minutes asked times markets, whatever exists
// (docs.kalshi.com, "Batch Get Market Candlesticks"). A day has 1,440 minutes.
const batchMarkets = 10_000 / 1440

// tickersOf is every market with a trade on that day, in order, read from the day's own files.
func (w *Walk) tickersOf(ctx context.Context, from time.Time) ([]string, error) {
	found := map[string]struct{}{}
	for hour := range 24 {
		at := from.Add(time.Duration(hour) * time.Hour)
		err := eachLine(ctx, w.Store, Key(TradeStream, at), func(_ int64, data []byte) error {
			var line struct {
				Type string `json:"type"`
				Msg  struct {
					Ticker string `json:"ticker"`
				} `json:"msg"`
			}
			if json.Unmarshal(data, &line) == nil && line.Type == TradeType && line.Msg.Ticker != "" {
				found[line.Msg.Ticker] = struct{}{}
			}
			return nil
		})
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

// candles stores the one-minute candles of the day that starts at `from` for every market
// that traded on it: 24 files, one for each hour. A candle belongs to the hour in which its
// minute starts, and `end_period_ts` is the end of the minute.
func (w *Walk) candles(ctx context.Context, from time.Time) (int64, error) {
	tickers, err := w.tickersOf(ctx, from)
	if err != nil {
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
	write := func(source, ticker string, list []json.RawMessage) error {
		name, err := json.Marshal(ticker)
		if err != nil {
			return err
		}
		head := []byte(`{"type":"` + CandleType + `","source":"` + source + `","ticker":` + string(name) + `,"msg":`)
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
			line := append(append(append(make([]byte, 0, len(head)+len(raw)+1), head...), raw...), '}')
			if err := files[hour].line(received, line); err != nil {
				return err
			}
			rows[hour]++
			got[ticker] = true
		}
		return nil
	}
	query := url.Values{
		"start_ts": {strconv.FormatInt(start, 10)}, "end_ts": {strconv.FormatInt(end, 10)}, "period_interval": {"1"},
	}
	live := func(list []string) error {
		for len(list) > 0 {
			some := list[:min(batchMarkets, len(list))]
			list = list[len(some):]
			query.Set("market_tickers", strings.Join(some, ","))
			body, err := w.Kalshi.get(ctx, "candles", "/markets/candlesticks", query, usualCost)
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
				if err := write("live", market.Ticker, market.List); err != nil {
					return err
				}
			}
		}
		return nil
	}
	archive := func(list []string) error {
		query.Del("market_tickers")
		for _, ticker := range list {
			body, err := w.Kalshi.get(ctx, "archived candles", "/historical/markets/"+url.PathEscape(ticker)+"/candlesticks", query, archiveCost)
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
			if err := write("historical", ticker, answer.List); err != nil {
				return err
			}
		}
		return nil
	}
	missing := func() []string {
		var list []string
		for _, ticker := range tickers {
			if !got[ticker] {
				list = append(list, ticker)
			}
		}
		return list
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
	if err := second(missing()); err != nil {
		return 0, err
	}
	var total int64
	for hour, file := range files {
		at := from.Add(time.Duration(hour) * time.Hour)
		fields := map[string]any{"stream": CandleStream, "from": at.Unix(), "to": at.Add(time.Hour).Unix(), "rows": rows[hour]}
		if hour == 0 {
			// Markets that traded and have no candle anywhere. The check counts them as apart.
			fields["markets"], fields["without_candles"] = len(tickers), missing()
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
	w.Log("candles of %s: %d of %d markets, %d without", from.Format(time.DateOnly), total, len(tickers), len(missing()))
	return total, nil
}
