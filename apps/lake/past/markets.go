package past

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
	"time"
)

// The list of one UTC day's markets says which markets could have traded on that day, and it
// comes from Kalshi's lists of markets (sql/day_markets.sql over `ref_markets`), never from
// the stored trades. Without it the candles are asked only for markets with a stored trade,
// and a market whose trades are all missing is in neither sum of the check.

// parseMarkets reads one ticker a line. Empty lines do not count, and a ticker stands once.
func parseMarkets(in io.Reader) ([]string, error) {
	found := map[string]struct{}{}
	lines := bufio.NewScanner(in)
	lines.Buffer(make([]byte, 1<<16), 1<<20)
	for n := 1; lines.Scan(); n++ {
		ticker := strings.TrimSpace(lines.Text())
		if ticker == "" {
			continue
		}
		// A comma would split the ticker in a batch of candles, and no ticker of Kalshi's has one.
		if strings.ContainsFunc(ticker, func(r rune) bool { return r <= ' ' || r == ',' || r == '"' || r == 0x7f }) {
			return nil, fmt.Errorf("line %d of the list of markets is no ticker", n)
		}
		found[ticker] = struct{}{}
	}
	if err := lines.Err(); err != nil {
		return nil, err
	}
	tickers := make([]string, 0, len(found))
	for ticker := range found {
		tickers = append(tickers, ticker)
	}
	sort.Strings(tickers)
	return tickers, nil
}

// PutMarkets stores the list of a day's markets and returns how many it names. A list
// without a ticker is a list too: it says that no market could trade on that day.
func PutMarkets(ctx context.Context, store Store, dir string, day time.Time, in io.Reader) (int, error) {
	tickers, err := parseMarkets(in)
	if err != nil {
		return 0, err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return 0, err
	}
	file, err := os.CreateTemp(dir, "markets-*.txt")
	if err != nil {
		return 0, err
	}
	defer os.Remove(file.Name())
	text := strings.Join(tickers, "\n")
	if len(tickers) > 0 {
		text += "\n"
	}
	if _, err := file.WriteString(text); err != nil {
		file.Close()
		return 0, err
	}
	if err := file.Close(); err != nil {
		return 0, err
	}
	return len(tickers), store.Put(ctx, MarketsKey(day), file.Name())
}

// marketsOf is the list of a day's markets, in order. `listed` is false when the store has none.
func marketsOf(ctx context.Context, store Store, day time.Time) (tickers []string, listed bool, err error) {
	body, err := store.Get(ctx, MarketsKey(day))
	if errors.Is(err, ErrNoFile) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	defer body.Close()
	tickers, err = parseMarkets(body)
	if err != nil {
		return nil, false, fmt.Errorf("%s: %w", MarketsKey(day), err)
	}
	return tickers, true, nil
}
