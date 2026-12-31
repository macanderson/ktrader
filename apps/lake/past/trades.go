package past

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"strconv"
	"time"
)

// Both endpoints are asked when an hour is this near to the cutoff. Kalshi copies a trade to
// the archive before it takes it from the live endpoint, and moves the cutoff without notice.
const nearCutoff = 7 * day

// trades stores every trade of the hour that starts at `from`, and returns how many.
//
// `min_ts` and `max_ts` are whole seconds and both count. Kalshi does not say whether a trade
// at 12:59:59.7 is "at or before 12:59:59". So the hour is asked up to and with its last
// instant, 13:00:00, and a trade less than a second outside [from, to) is left for the hour
// next to it, which asks for it by the same rule. The note counts those as `edge`.
//
// Kalshi does not say either that the two are compared with `created_time`. A trade that comes
// for this hour and lies further outside it would come for no other request, so it is kept in
// this file and the note counts it as `outside`. Its row is right all the same: `ts_ms` is made
// from `created_time`, not from the file.
func (w *Walk) trades(ctx context.Context, from time.Time) (int64, error) {
	to := from.Add(time.Hour)
	cutoff, err := w.cutoffNow(ctx)
	if err != nil {
		return 0, err
	}
	var sources []string
	if from.Before(cutoff.Add(nearCutoff)) {
		sources = append(sources, "historical")
	}
	if to.After(cutoff.Add(-nearCutoff)) {
		sources = append(sources, "live")
	}
	file, err := newRawFile(w.Dir)
	if err != nil {
		return 0, err
	}
	defer file.drop()

	seen := map[string]struct{}{}
	var rows, pages, odd, edge, outside int64
	for _, source := range sources {
		path := "/markets/trades"
		if source == "historical" {
			path = "/historical/trades"
		}
		cursor, first := "", ""
		for {
			query := url.Values{
				"min_ts": {strconv.FormatInt(from.Unix(), 10)}, "max_ts": {strconv.FormatInt(to.Unix(), 10)},
				"limit": {strconv.Itoa(w.PageSize)},
			}
			if cursor != "" {
				query.Set("cursor", cursor)
			}
			body, sent, err := w.Kalshi.get(ctx, "trades", path, query, usualCost)
			if err != nil {
				return 0, err
			}
			var page struct {
				Trades []json.RawMessage `json:"trades"`
				Cursor string            `json:"cursor"`
			}
			if err := json.Unmarshal(body, &page); err != nil {
				return 0, err
			}
			pages++
			received := w.Now()
			for i, raw := range page.Trades {
				var trade struct {
					ID string `json:"trade_id"`
					At string `json:"created_time"`
				}
				// A trade that cannot be read is kept as it came. Nothing is dropped without a word.
				unreadable := json.Unmarshal(raw, &trade) != nil || trade.ID == ""
				if i == 0 && !unreadable {
					// Kalshi ignores a cursor that it cannot read and starts again from the top.
					if cursor != "" && trade.ID == first {
						return 0, errors.New("kalshi did not take the cursor and started the hour again")
					}
					if cursor == "" {
						first = trade.ID
					}
				}
				if !unreadable {
					if _, twice := seen[trade.ID]; twice {
						continue
					}
					at, err := time.Parse(time.RFC3339Nano, trade.At)
					if err != nil {
						unreadable = true
					} else if at.Before(from) || !at.Before(to) {
						if !at.Before(from.Add(-time.Second)) && at.Before(to.Add(time.Second)) {
							// Near the cutoff both endpoints give it: it counts once.
							seen[trade.ID] = struct{}{}
							edge++
							continue
						}
						outside++
					}
					seen[trade.ID] = struct{}{}
				}
				if unreadable {
					odd++
				}
				if err := file.frame(received, TradeType, path, sent, "", raw); err != nil {
					return 0, err
				}
				rows++
			}
			if page.Cursor == "" || len(page.Trades) == 0 {
				break
			}
			cursor = page.Cursor
		}
	}
	if err := file.note(w.Now(), "window", map[string]any{
		"stream": TradeStream, "start": from.Unix(), "end": to.Unix(), "rows": rows, "pages": pages,
		"unreadable": odd, "edge": edge, "outside": outside, "sources": sources, "cutoff": cutoff.UTC().Format(time.RFC3339),
	}); err != nil {
		return 0, err
	}
	if err := file.finish(); err != nil {
		return 0, err
	}
	if err := w.between("trades fetched"); err != nil {
		return 0, err
	}
	if err := w.Store.Put(ctx, Key(TradeStream, from), file.path); err != nil {
		return 0, err
	}
	if err := w.between("trades stored"); err != nil {
		return 0, err
	}
	if outside > 0 {
		w.Log("trades of %s: Kalshi gave %d whose created_time is in another hour. They are kept in this hour's file", stamp(from.Unix()), outside)
	}
	w.Log("trades of %s: %d in %d pages", stamp(from.Unix()), rows, pages)
	return rows, nil
}
