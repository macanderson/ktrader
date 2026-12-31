// The two pages on the local port: `/health` for the machine's alarm, and `/cover`, through
// which `reference cover` hands over tickers.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sync/atomic"
	"time"
)

type report struct {
	r      *recorder
	bucket *store
	// After this long without a finished round of changes, or with a file that waits for the
	// bucket, `/health` answers 503.
	behind time.Duration
	// When the last round of changes ended without an error, in ns since 1970.
	caughtUp atomic.Int64
	started  time.Time
}

// problems says what stops the recording. Empty: all is well.
func (h *report) problems(now time.Time) []string {
	var out []string
	last := time.Unix(0, h.caughtUp.Load())
	if h.caughtUp.Load() == 0 {
		last = h.started
	}
	if late := now.Sub(last); late > h.behind {
		out = append(out, fmt.Sprintf("no round of changes has ended for %s", late.Round(time.Second)))
	}
	if since := h.bucket.waitingSince.Load(); since != 0 && now.Sub(time.Unix(0, since)) > h.behind {
		out = append(out, fmt.Sprintf("%d files wait for the bucket", h.bucket.waiting.Load()))
	}
	return out
}

func (h *report) pages(ctx context.Context) http.Handler {
	h.started = time.Now()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		problems := h.problems(time.Now())
		lists := map[string]progress{}
		for _, l := range append(append([]list{}, wholeLists...), changeLists...) {
			lists[l.name] = h.r.state.read(l.name)
		}
		body := map[string]any{
			"ok": len(problems) == 0, "problems": problems, "lists": lists,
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
