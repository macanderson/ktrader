// Asking for things by name: markets that a trade names and no list gave (`cover`), and the
// live data of games in play (`live.go`).
package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strings"
)

const (
	// Kalshi documents 100 milestones for one request of live data. For markets it names no
	// number, so the same is used, and a bound on the length of the address.
	namesAtOnce = 100
	charsAtOnce = 4000
)

// batches cuts sorted names into requests.
func batches(names []string) [][]string {
	var out [][]string
	var batch []string
	chars := 0
	for _, name := range names {
		if len(batch) == namesAtOnce || len(batch) > 0 && chars+len(name) > charsAtOnce {
			out, batch, chars = append(out, batch), nil, 0
		}
		batch = append(batch, name)
		chars += len(name) + 1
	}
	if len(batch) > 0 {
		out = append(out, batch)
	}
	return out
}

// halving runs `ask` for every batch. A batch that Kalshi refuses is asked again in halves,
// until the one name that spoils it stands alone: `alone` gets that one. Any other error
// ends it.
func halving(names []string, ask func(batch []string) error, alone func(name string, refused *refusal)) error {
	todo := batches(names)
	for len(todo) > 0 {
		batch := todo[len(todo)-1]
		todo = todo[:len(todo)-1]
		err := ask(batch)
		var refused *refusal
		switch {
		case err == nil:
		case !errors.As(err, &refused):
			return err
		case len(batch) == 1:
			alone(batch[0], refused)
		default:
			half := len(batch) / 2
			todo = append(todo, batch[half:], batch[:half])
		}
	}
	return nil
}

// cover asks for these markets by name: first among those that Kalshi still serves live,
// then in its archive. It gives the names that Kalshi knows in neither.
func (r *recorder) cover(ctx context.Context, tickers []string) ([]string, error) {
	left := map[string]bool{}
	for _, ticker := range tickers {
		if ticker = strings.TrimSpace(ticker); ticker != "" {
			left[ticker] = true
		}
	}
	for _, l := range []list{marketsByName, oldMarketsByName} {
		ask := func(batch []string) error {
			more := url.Values{"tickers": {strings.Join(batch, ",")}}
			for cursor := ""; ; {
				p, err := r.ask(ctx, l, more, cursor)
				if err != nil {
					return err
				}
				for _, object := range p.objects {
					var market struct {
						Ticker string `json:"ticker"`
					}
					if json.Unmarshal(object, &market) == nil {
						delete(left, market.Ticker)
					}
				}
				if p.cursor == "" || p.cursor == cursor {
					return nil
				}
				cursor = p.cursor
			}
		}
		alone := func(name string, refused *refusal) {
			_ = r.note(l.kind, "refused", map[string]any{"list": l.name, "path": l.path, "name": name, "status": refused.status})
		}
		if err := halving(sortedKeys(left), ask, alone); err != nil {
			return nil, r.failed(ctx, l, err)
		}
	}
	missing := sortedKeys(left)
	if len(missing) > 0 {
		_ = r.note("market", "unknown", map[string]any{"list": marketsByName.name, "names": len(missing), "first": missing[:min(len(missing), 20)]})
	}
	return slices.Clip(missing), nil
}
