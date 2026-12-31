// Kalshi over REST, without a key: every list here is public. Reads only.
//
// Kalshi counts requests without a key against the address of the machine, in a bucket of
// tokens that it names in each answer (docs.kalshi.com/getting_started/rate_limits). So the
// bot's own budget is not touched, and this file keeps to the bucket in three ways: a fixed
// wait between two requests, a longer wait when an answer says the bucket is nearly empty,
// and a wait that doubles after a 429.
package main

import (
	"context"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

const restURL = "https://external-api-read.kalshi.com/trade-api/v2"

// Below this part of the bucket the next request waits until half of it is back.
const lowWater = 0.25

// pacer gives out turns, `every` apart, and later when it was told to hold.
type pacer struct {
	every time.Duration
	now   func() time.Time
	sleep func(context.Context, time.Duration) bool

	mu   sync.Mutex
	next time.Time
}

// wait is false when ctx ended first.
func (p *pacer) wait(ctx context.Context) bool {
	p.mu.Lock()
	turn := p.now()
	if p.next.After(turn) {
		turn = p.next
	}
	p.next = turn.Add(p.every)
	wait := turn.Sub(p.now())
	p.mu.Unlock()
	return p.sleep(ctx, wait)
}

// hold lets nobody have a turn before `until`.
func (p *pacer) hold(until time.Time) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if until.After(p.next) {
		p.next = until
	}
}

// refusal is an answer that asking again does not change.
type refusal struct {
	status int
	path   string
}

func (r *refusal) Error() string { return fmt.Sprintf("kalshi answered %d to %s", r.status, r.path) }

type answer struct {
	body []byte
	// When the whole answer was here, in ns since 1970.
	at int64
	// Kalshi's `Date` header in ms since 1970. 0 without one.
	sent int64
}

type rest struct {
	client *http.Client
	url    string
	pace   *pacer
	now    func() time.Time
	sleep  func(context.Context, time.Duration) bool
	// The random part of a wait, from 0 to 1.
	part func() float64
	// Called before each wait that Kalshi caused. May be nil.
	onWait func(path string, status int, why string, wait time.Duration)

	requests, waits atomic.Int64
}

// get asks until Kalshi answers 200 or ctx ends. A 429, a 5xx and a broken connection are
// asked again, for as long as it takes: a pass that gives up has a hole. Any other answer is
// a `*refusal`.
func (r *rest) get(ctx context.Context, path string, query url.Values) (answer, error) {
	address := r.url + path
	if len(query) > 0 {
		address += "?" + query.Encode()
	}
	for failures := 0; ; {
		if !r.pace.wait(ctx) {
			return answer{}, ctx.Err()
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
		if err != nil {
			return answer{}, err
		}
		r.requests.Add(1)
		status, why, wait := 0, "", time.Duration(0)
		res, err := r.client.Do(req)
		if err == nil {
			var body []byte
			body, err = io.ReadAll(res.Body)
			res.Body.Close()
			status = res.StatusCode
			if err == nil {
				r.heed(res.Header)
				switch {
				case status == http.StatusOK:
					return answer{body: body, at: r.now().UnixNano(), sent: sentAt(res.Header)}, nil
				case status != http.StatusTooManyRequests && status < 500:
					return answer{}, &refusal{status, path}
				}
				wait = seconds(res.Header.Get("Retry-After"))
			}
		}
		if ctx.Err() != nil {
			return answer{}, ctx.Err()
		}
		if err != nil {
			why = err.Error()
		}
		failures++
		if wait == 0 {
			wait = waitAfter(failures, r.part())
		}
		r.waits.Add(1)
		if r.onWait != nil {
			r.onWait(path, status, why, wait)
		}
		if !r.sleep(ctx, wait) {
			return answer{}, ctx.Err()
		}
	}
}

// heed reads how full the bucket is. Kalshi leaves these headers out of answers that a
// cache may keep, so most answers say nothing.
func (r *rest) heed(h http.Header) {
	limit, err1 := strconv.ParseFloat(h.Get("X-RateLimit-Limit"), 64)
	left, err2 := strconv.ParseFloat(h.Get("X-RateLimit-Remaining"), 64)
	full := seconds(h.Get("X-RateLimit-Reset"))
	if err1 != nil || err2 != nil || limit <= 0 || left >= limit*lowWater || full <= 0 {
		return
	}
	// `full` is the time until the bucket is full again, at a steady pace.
	untilHalf := time.Duration(float64(full) * (limit/2 - left) / (limit - left))
	r.pace.hold(r.now().Add(untilHalf))
}

// waitAfter doubles from one second to a minute, and adds up to half of that at random, so
// that several machines do not come back at the same moment.
func waitAfter(failures int, part float64) time.Duration {
	base := time.Second << min(failures-1, 6)
	return min(base, time.Minute) + time.Duration(part*float64(base)/2)
}

// seconds reads "2.825" or "3". 0 for anything else.
func seconds(text string) time.Duration {
	n, err := strconv.ParseFloat(text, 64)
	if err != nil || n <= 0 || math.IsInf(n, 0) {
		return 0
	}
	return time.Duration(n * float64(time.Second))
}

func sentAt(h http.Header) int64 {
	at, err := http.ParseTime(h.Get("Date"))
	if err != nil {
		return 0
	}
	return at.UnixMilli()
}

// sleep is false when ctx ended first.
func sleep(ctx context.Context, d time.Duration) bool {
	if d <= 0 {
		return ctx.Err() == nil
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}
