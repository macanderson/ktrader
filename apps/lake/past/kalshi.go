// Kalshi's public REST API, at a pace. Reads only: nothing here can place an order.
package past

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"sync"
	"time"
)

// KalshiURL is the host that Kalshi names for reads (docs.kalshi.com, "servers").
const KalshiURL = "https://external-api-read.kalshi.com/trade-api/v2"

// What a request costs in Kalshi's tokens until an answer names another number in
// `X-RateLimit-Cost` (docs.kalshi.com/getting_started/rate_limits). Archived candles were
// seen to cost 50 (research/README.md), and so was a batch of candles with one market, on
// 31 December 2026. Whether a batch with more markets costs more was not seen.
// README.md, "What is asked", names the same numbers, and a test holds the batch's together.
const (
	usualCost   = 10
	batchCost   = 50
	archiveCost = 50
)

// errNotFound is Kalshi's 404: the market is not where it was asked for.
var errNotFound = errors.New("kalshi has none")

// Kalshi asks one request at a time and never spends more than Tokens a second.
type Kalshi struct {
	Base string
	HTTP *http.Client
	// Tokens a second. The allowance belongs to the address and is shared with everything
	// else on it.
	Tokens float64
	Now    func() time.Time
	// Sleep is false when ctx ended first.
	Sleep func(ctx context.Context, d time.Duration) bool
	Log   func(format string, args ...any)
	// Answered is called after each answer that the walk goes on with. May be nil.
	Answered func()

	mu sync.Mutex
	// Tokens in the bucket at `at`. Below zero after an answer that cost more than was planned.
	have  float64
	at    time.Time
	costs map[string]float64
	// Spent since the start, and requests that Kalshi turned down for the pace.
	Spent   float64
	Refused int
}

// take waits until `cost` tokens are there. The bucket holds one second of the budget.
func (k *Kalshi) take(ctx context.Context, kind string, usual float64) (float64, bool) {
	k.mu.Lock()
	cost := usual
	if seen, ok := k.costs[kind]; ok {
		cost = seen
	}
	now := k.Now()
	if k.at.IsZero() {
		k.at = now
	}
	k.have = min(k.have+now.Sub(k.at).Seconds()*k.Tokens, max(k.Tokens, cost))
	k.at = now
	var wait time.Duration
	if k.have < cost {
		wait = time.Duration((cost - k.have) / k.Tokens * float64(time.Second))
	}
	k.have -= cost
	k.Spent += cost
	k.mu.Unlock()
	if wait > 0 && !k.Sleep(ctx, wait) {
		return cost, false
	}
	return cost, true
}

// learn corrects the plan with what Kalshi says a request of this kind costs.
func (k *Kalshi) learn(kind string, planned float64, header http.Header) {
	said, err := strconv.ParseFloat(header.Get("X-RateLimit-Cost"), 64)
	if err != nil || said <= 0 || said == planned {
		return
	}
	k.mu.Lock()
	if k.costs == nil {
		k.costs = map[string]float64{}
	}
	k.costs[kind] = said
	k.have -= said - planned
	k.Spent += said - planned
	k.mu.Unlock()
}

// get answers with the body of a 200 and Kalshi's `Date` header in ms since 1970 (0 without
// one). It goes on asking through refusals for the pace,
// Kalshi's own errors and a broken network, with a wait that doubles up to a minute: the walk
// runs for weeks and nobody is there to start it again. 404 is errNotFound. Any other answer
// is an error with its status, and never with its body.
func (k *Kalshi) get(ctx context.Context, kind, path string, query url.Values, usual float64) ([]byte, int64, error) {
	address := k.Base + path
	if len(query) > 0 {
		address += "?" + query.Encode()
	}
	pause := time.Second
	for {
		planned, ok := k.take(ctx, kind, usual)
		if !ok {
			return nil, 0, ctx.Err()
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
		if err != nil {
			return nil, 0, err
		}
		req.Header.Set("Accept", "application/json")
		var body []byte
		var status int
		var sent int64
		wait := pause
		// With a refusal Kalshi names the seconds until the address has all its tokens again.
		var tokensBack time.Duration
		res, err := k.HTTP.Do(req)
		if err == nil {
			body, err = io.ReadAll(res.Body)
			res.Body.Close()
			status = res.StatusCode
			if at, bad := http.ParseTime(res.Header.Get("Date")); bad == nil {
				sent = at.UnixMilli()
			}
			k.learn(kind, planned, res.Header)
			if seconds, bad := strconv.ParseFloat(res.Header.Get("Retry-After"), 64); bad == nil && seconds > 0 {
				wait = max(wait, time.Duration(seconds*float64(time.Second)))
			} else if seconds, bad := strconv.ParseFloat(res.Header.Get("X-RateLimit-Reset"), 64); bad == nil && seconds > 0 && seconds <= 60 {
				tokensBack = time.Duration(seconds * float64(time.Second))
			}
		}
		if err == nil && (status == http.StatusOK || status == http.StatusNotFound) && k.Answered != nil {
			k.Answered()
		}
		switch {
		case ctx.Err() != nil:
			return nil, 0, ctx.Err()
		case err != nil:
			k.Log("%s did not answer: %v", path, err)
		case status == http.StatusOK:
			return body, sent, nil
		case status == http.StatusNotFound:
			return nil, 0, errNotFound
		case status == http.StatusTooManyRequests:
			k.mu.Lock()
			k.Refused++
			k.mu.Unlock()
			if tokensBack > 0 {
				// Other programs on the address spend the same tokens. Doubling the wait would
				// leave the walk standing for a minute where three seconds are enough.
				k.Log("%s: too fast for Kalshi, waiting %s for the tokens", path, tokensBack)
				if !k.Sleep(ctx, tokensBack) {
					return nil, 0, ctx.Err()
				}
				continue
			}
			k.Log("%s: too fast for Kalshi, waiting %s", path, wait)
		case status >= 500:
			k.Log("%s: Kalshi answered %d, waiting %s", path, status, wait)
		default:
			return nil, 0, fmt.Errorf("kalshi answered %d to %s?%s", status, path, query.Encode())
		}
		if !k.Sleep(ctx, wait) {
			return nil, 0, ctx.Err()
		}
		pause = min(2*pause, time.Minute)
	}
}

// SleepFor is the Sleep of a real run.
func SleepFor(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}
