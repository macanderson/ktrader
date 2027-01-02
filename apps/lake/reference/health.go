// The two pages on the local port: `/health` for the machine's alarm, and `/cover`, through
// which `reference cover` hands over tickers.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"sync/atomic"
	"time"
)

type report struct {
	r      *recorder
	bucket *store
	// Nil when live data is off.
	games *live
	// After this long without a finished round of changes, or with a file that waits for the
	// bucket, `/health` answers 503.
	behind time.Duration
	// The same for a round of the combos, of which there are so many that one may take hours.
	combosBehind time.Duration
	// When the last round of changes ended without an error, in ns since 1970.
	caughtUp, combosCaughtUp atomic.Int64
	started                  time.Time
}

// problems says what stops the recording. Empty: all is well. A list of changes that fails
// stops its round, so the first line covers those. A whole list is asked beside the rounds:
// it has lines of its own.
func (h *report) problems(now time.Time) []string {
	var out []string
	late := func(ended int64) time.Duration {
		if ended == 0 {
			return now.Sub(h.started)
		}
		return now.Sub(time.Unix(0, ended))
	}
	if d := late(h.caughtUp.Load()); d > h.behind {
		out = append(out, fmt.Sprintf("no round of changes has ended for %s", d.Round(time.Second)))
	}
	if d := late(h.combosCaughtUp.Load()); h.combosBehind > 0 && d > h.combosBehind {
		out = append(out, fmt.Sprintf("no round of the combos' changes has ended for %s", d.Round(time.Second)))
	}
	if since := h.bucket.waitingSince.Load(); since != 0 && now.Sub(time.Unix(0, since)) > h.behind {
		out = append(out, fmt.Sprintf("%d files wait for the bucket", h.bucket.waiting.Load()))
	}
	if n := h.r.out.stuckFiles(); n > 0 {
		out = append(out, fmt.Sprintf("%d files with lines in them cannot be renamed, so the bucket does not get them", n))
	}
	for _, l := range wholeLists {
		if p := h.r.state.read(l.name); p.Failing != 0 && now.Sub(time.Unix(p.Failing, 0)) > h.behind {
			out = append(out, fmt.Sprintf("the whole list %s has failed %d times in a row, for %s. Its notes of the event `failed` say why",
				l.name, p.Failures, now.Sub(time.Unix(p.Failing, 0)).Round(time.Second)))
		}
	}
	if h.games != nil {
		if p := h.games.filling(); p.Failing != 0 && now.Sub(time.Unix(p.Failing, 0)) > h.behind {
			out = append(out, fmt.Sprintf("the list %s, which names the games in play, has failed %d times in a row, for %s. Its notes of the event `failed` say why",
				nearMilestones.name, p.Failures, now.Sub(time.Unix(p.Failing, 0)).Round(time.Second)))
		}
	}
	if path, since := h.r.kalshi.longest(); !since.IsZero() && now.Sub(since) > h.behind {
		out = append(out, fmt.Sprintf("kalshi has not answered a request to %s for %s", path, now.Sub(since).Round(time.Second)))
	}
	return out
}

func (h *report) pages(ctx context.Context) http.Handler {
	h.started = time.Now()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		problems := h.problems(time.Now())
		lists := map[string]progress{}
		for _, l := range slices.Concat(wholeLists, changeLists, comboLists) {
			lists[l.name] = h.r.state.read(l.name)
		}
		if h.games != nil {
			lists[nearMilestones.name] = h.games.filling()
		}
		body := map[string]any{
			"ok": len(problems) == 0, "problems": problems, "lists": lists, "unlisted": h.r.unlisted(),
			"pages": h.r.pages.Load(), "lines": h.r.lines.Load(), "failures": h.r.failures.Load(),
			"requests": h.r.kalshi.requests.Load(), "waits": h.r.kalshi.waits.Load(),
			"files_waiting": h.bucket.waiting.Load(), "files_sent": h.bucket.sent.Load(), "bytes_sent": h.bucket.bytes.Load(),
		}
		w.Header().Set("Content-Type", "application/json")
		if len(problems) > 0 {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
		_ = json.NewEncoder(w).Encode(body)
	})
	mux.HandleFunc("POST /cover", func(w http.ResponseWriter, req *http.Request) {
		var tickers []string
		lines := bufio.NewScanner(req.Body)
		lines.Buffer(nil, 1<<20)
		for lines.Scan() {
			tickers = append(tickers, lines.Text())
		}
		// The recorder's own end stops this too, not only the caller's.
		asking, done := context.WithCancel(req.Context())
		defer done()
		defer context.AfterFunc(ctx, done)()
		missing, err := h.r.cover(asking, tickers)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		for _, ticker := range missing {
			fmt.Fprintln(w, ticker)
		}
	})
	return mux
}
