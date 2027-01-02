// The walk through Kalshi's past: every trade, hour by hour and oldest first, and behind
// it the one-minute candles of each market that traded or that the day's list names, day by
// day. What is done stands in one small document in the store, so a new start goes on with the
// hour after the last whole one.
//
//	walk.go     the order of the work and the document that remembers it
//	trades.go   one hour of trades
//	candles.go  one day of candles
//	markets.go  the list of a day's markets, from a source that is not the stored trades
//	check.go    a day's contracts in the trades against Kalshi's own volume
//	kalshi.go   requests at a pace
//	raw.go      the files
package past

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"strconv"
	"time"
)

const (
	day = 24 * time.Hour
	// Kalshi's first market traded in July 2021. The search for the oldest trade starts before.
	earliest = "2021-06-01"
)

// Walk holds the settings of one run. Two walks with different names can run side by side:
// they write the same file for the same hour.
type Walk struct {
	Kalshi *Kalshi
	Store  Store
	// A folder for files until the store has them.
	Dir string
	// Names the document of this walk: `rest/v1/_state/past-<name>.json`.
	Name string
	// Whole UTC days. Zero From is the oldest day that Kalshi still gives. Zero To never ends.
	From, To time.Time
	// Candles are asked for days that are at most this old. The spec asks for two years.
	CandleDays int
	// Other walks stored the trades of [From, To), so only the candles are asked. Needs both
	// days. An hour without a file of trades ends the run with an error.
	OnlyCandles bool
	// No candles are asked for a market whose ticker begins with one of these. The day's note
	// names them, and the check compares the other markets.
	LeaveOut []string
	// Up to this age the batch of the live endpoint is asked first, beyond it the archive.
	// The batch was seen to reach back 45 to 57 days (research/README.md).
	BatchReach time.Duration
	// An hour is taken once it ended this long ago, so late trades are in it.
	Behind   time.Duration
	PageSize int
	Now      func() time.Time
	Sleep    func(ctx context.Context, d time.Duration) bool
	Log      func(format string, args ...any)

	// Tests end a run between two steps with it.
	step func(name string) error

	cutoff   time.Time
	cutoffAt time.Time
}

// State is the document that remembers how far the walk is.
type State struct {
	Version int `json:"version"`
	// Unix seconds: the first hour of the walk, the next hour of trades, the next day of candles.
	From        int64 `json:"from"`
	TradesNext  int64 `json:"trades_next"`
	CandlesNext int64 `json:"candles_next"`
	// Lines written so far.
	Trades  int64  `json:"trades"`
	Candles int64  `json:"candles"`
	Updated string `json:"updated"`
}

func (w *Walk) stateKey() string { return Root + "_state/past-" + w.Name + ".json" }

// LoadState is ErrNoFile before the first hour is done.
func (w *Walk) LoadState(ctx context.Context) (State, error) {
	var st State
	body, err := w.Store.Get(ctx, w.stateKey())
	if err != nil {
		return st, err
	}
	defer body.Close()
	data, err := io.ReadAll(body)
	if err != nil {
		return st, err
	}
	return st, json.Unmarshal(data, &st)
}

func (w *Walk) saveState(ctx context.Context, st State) error {
	st.Version = 1
	st.Updated = w.Now().UTC().Format(time.RFC3339)
	data, err := json.Marshal(st)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(w.Dir, 0o700); err != nil {
		return err
	}
	file, err := os.CreateTemp(w.Dir, "state-*.json")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if _, err := file.Write(data); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return w.Store.Put(ctx, w.stateKey(), file.Name())
}

func (w *Walk) between(name string) error {
	if w.step == nil {
		return nil
	}
	return w.step(name)
}

// Ended says whether the walk that left `st` has nothing more to do before To. Days too old for
// candles count as done: Run passes over them.
func (w *Walk) Ended(st State) bool {
	if w.To.IsZero() {
		return false
	}
	return !time.Unix(st.TradesNext, 0).Before(w.To) &&
		(!time.Unix(st.CandlesNext, 0).Before(w.To) || !w.candleHorizon().Before(w.To))
}

// candleHorizon is the oldest day that is young enough for candles.
func (w *Walk) candleHorizon() time.Time {
	return w.Now().UTC().AddDate(0, 0, -w.CandleDays).Truncate(day)
}

// Run goes on until ctx ends, or until To is reached. It returns nil only for the second.
func (w *Walk) Run(ctx context.Context) error {
	st, err := w.LoadState(ctx)
	if errors.Is(err, ErrNoFile) {
		st, err = w.begin(ctx)
	}
	if err != nil {
		return err
	}
	w.Log("going on with the trades of %s and the candles of %s", stamp(st.TradesNext), stamp(st.CandlesNext))
	for ctx.Err() == nil {
		now := w.Now()
		hour, candleDay := time.Unix(st.TradesNext, 0).UTC(), time.Unix(st.CandlesNext, 0).UTC()
		horizon := w.candleHorizon()
		tradesEnded := !w.To.IsZero() && !hour.Before(w.To)
		switch {
		case candleDay.Before(horizon) && candleDay.Before(hour.Truncate(day)):
			// Too old for candles. Never past the trades: a day's candles need its trades.
			st.CandlesNext = min(horizon.Unix(), hour.Truncate(day).Unix())
		case !candleDay.Add(day).After(hour) && !candleDay.Before(horizon):
			rows, err := w.candles(ctx, candleDay)
			if err != nil {
				return fmt.Errorf("candles of %s: %w", candleDay.Format(time.DateOnly), err)
			}
			st.CandlesNext, st.Candles = candleDay.Add(day).Unix(), st.Candles+rows
			if err := w.saveState(ctx, st); err != nil {
				return err
			}
			if err := w.between("state saved"); err != nil {
				return err
			}
		case tradesEnded:
			return nil
		case !hour.Add(time.Hour + w.Behind).After(now):
			rows, err := w.trades(ctx, hour)
			if err != nil {
				return fmt.Errorf("trades of %s: %w", stamp(st.TradesNext), err)
			}
			st.TradesNext, st.Trades = hour.Add(time.Hour).Unix(), st.Trades+rows
			if err := w.saveState(ctx, st); err != nil {
				return err
			}
			if err := w.between("state saved"); err != nil {
				return err
			}
		default:
			// The present is reached. The recorders hold it: this only keeps up.
			if !w.Sleep(ctx, time.Minute) {
				return ctx.Err()
			}
		}
	}
	return ctx.Err()
}

func stamp(unix int64) string { return time.Unix(unix, 0).UTC().Format("2006-01-02 15:04") }

// begin finds the first hour of a walk that has no document yet.
func (w *Walk) begin(ctx context.Context) (State, error) {
	from := w.From
	if from.IsZero() {
		var err error
		if from, err = w.oldest(ctx); err != nil {
			return State{}, err
		}
		w.Log("the oldest day with a trade is %s", from.Format(time.DateOnly))
	}
	from = from.UTC().Truncate(day)
	st := State{From: from.Unix(), TradesNext: from.Unix(), CandlesNext: from.Unix()}
	if w.OnlyCandles {
		st.TradesNext = w.To.Unix()
	}
	return st, nil
}

// oldest is the first UTC day for which Kalshi still gives a trade. Pages come newest first,
// so the day is found by halving: is there a trade at or before this midnight?
func (w *Walk) oldest(ctx context.Context) (time.Time, error) {
	before := func(midnight time.Time) (bool, error) {
		query := url.Values{"max_ts": {strconv.FormatInt(midnight.Unix(), 10)}, "limit": {"1"}}
		body, _, err := w.Kalshi.get(ctx, "trades", "/historical/trades", query, usualCost)
		if err != nil {
			return false, err
		}
		var page struct {
			Trades []json.RawMessage `json:"trades"`
		}
		err = json.Unmarshal(body, &page)
		return len(page.Trades) > 0, err
	}
	low, _ := time.Parse(time.DateOnly, earliest)
	high := w.Now().UTC().Truncate(day)
	any, err := before(high)
	if err != nil {
		return time.Time{}, err
	}
	if !any {
		// The archive is empty, so everything is still on the live endpoint.
		cutoff, err := w.cutoffNow(ctx)
		return cutoff.UTC().Truncate(day), err
	}
	// A trade lies at or before `high`, and none at or before `low`.
	for high.Sub(low) > day {
		middle := low.Add(high.Sub(low) / 2).Truncate(day)
		found, err := before(middle)
		if err != nil {
			return time.Time{}, err
		}
		if found {
			high = middle
		} else {
			low = middle
		}
	}
	return low, nil
}

func firstError(errs ...error) error {
	for _, err := range errs {
		if err != nil {
			return err
		}
	}
	return nil
}

// cutoffNow is the instant that separates the archive from the live endpoints for trades. It
// moves forward, so it is read again every ten minutes.
func (w *Walk) cutoffNow(ctx context.Context) (time.Time, error) {
	if !w.cutoffAt.IsZero() && w.Now().Sub(w.cutoffAt) < 10*time.Minute {
		return w.cutoff, nil
	}
	body, _, err := w.Kalshi.get(ctx, "cutoff", "/historical/cutoff", nil, usualCost)
	if err != nil {
		return time.Time{}, err
	}
	var answer struct {
		Trades string `json:"trades_created_ts"`
	}
	if err := json.Unmarshal(body, &answer); err != nil {
		return time.Time{}, err
	}
	cutoff, err := time.Parse(time.RFC3339Nano, answer.Trades)
	if err != nil {
		return time.Time{}, fmt.Errorf("kalshi's cutoff for trades cannot be read: %w", err)
	}
	w.cutoff, w.cutoffAt = cutoff, w.Now()
	return cutoff, nil
}
