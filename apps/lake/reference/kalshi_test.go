package main

import (
	"errors"
	"net/http"
	"slices"
	"testing"
	"time"
)

// answers makes the fake answer the first requests with these statuses and headers.
func answers(fake *fakeKalshi, first ...http.Header) {
	fake.before = func(n int, _ *http.Request) (int, http.Header) {
		if n > len(first) {
			return 0, nil
		}
		status := http.StatusTooManyRequests
		if first[n-1].Get("Status") == "500" {
			status = http.StatusInternalServerError
		}
		return status, first[n-1]
	}
}

func TestA429IsAskedAgainAfterTheWaitThatKalshiNames(t *testing.T) {
	fake, _ := exchange(t)
	answers(fake, http.Header{"Retry-After": {"3"}})
	c := newClock()
	r := start(t, fake, t.TempDir(), c)
	var told []int
	r.kalshi.onWait = func(_ string, status int, _ string, _ time.Duration) { told = append(told, status) }
	if _, err := r.kalshi.get(t.Context(), "/series", nil); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(c.slept, []time.Duration{3 * time.Second}) {
		t.Fatalf("waited %v, want the 3 seconds of Retry-After", c.slept)
	}
	if !slices.Equal(told, []int{429}) || r.kalshi.waits.Load() != 1 {
		t.Fatalf("the wait was reported as %v", told)
	}
}

func TestWithoutANamedWaitItDoublesAndNeverGivesUp(t *testing.T) {
	fake, _ := exchange(t)
	var many []http.Header
	for range 9 {
		many = append(many, http.Header{}, http.Header{"Status": {"500"}})
	}
	answers(fake, many...)
	c := newClock()
	r := start(t, fake, t.TempDir(), c)
	if _, err := r.kalshi.get(t.Context(), "/series", nil); err != nil {
		t.Fatal(err)
	}
	want := []time.Duration{1, 2, 4, 8, 16, 32, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60}
	for i := range want {
		want[i] *= time.Second
	}
	if !slices.Equal(c.slept, want) {
		t.Fatalf("waited %v, want %v", c.slept, want)
	}
}

func TestANearlyEmptyBucketHoldsTheNextRequestUntilHalfIsBack(t *testing.T) {
	fake, _ := exchange(t)
	fake.server.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		// 60 of 600 tokens are left, and the bucket is full again in 2.7 seconds: 200 a second.
		w.Header().Set("X-RateLimit-Limit", "600")
		w.Header().Set("X-RateLimit-Remaining", "60")
		w.Header().Set("X-RateLimit-Reset", "2.700")
		w.Write([]byte(`{"series":[]}`))
	})
	c := newClock()
	r := start(t, fake, t.TempDir(), c)
	for range 2 {
		if _, err := r.kalshi.get(t.Context(), "/series", nil); err != nil {
			t.Fatal(err)
		}
	}
	// Half the bucket is 300 tokens: 240 more, at 200 a second.
	if len(c.slept) != 1 || c.slept[0] < 1190*time.Millisecond || c.slept[0] > 1200*time.Millisecond {
		t.Fatalf("waited %v before the second request, want 1.2 seconds", c.slept)
	}
}

func TestAFullBucketHoldsNothingUp(t *testing.T) {
	fake, _ := exchange(t)
	fake.server.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("X-RateLimit-Limit", "600")
		w.Header().Set("X-RateLimit-Remaining", "590")
		w.Header().Set("X-RateLimit-Reset", "0.050")
		w.Write([]byte(`{"series":[]}`))
	})
	c := newClock()
	r := start(t, fake, t.TempDir(), c)
	for range 3 {
		if _, err := r.kalshi.get(t.Context(), "/series", nil); err != nil {
			t.Fatal(err)
		}
	}
	if len(c.slept) != 0 {
		t.Fatalf("waited %v with a full bucket", c.slept)
	}
}

func TestRequestsKeepTheirDistance(t *testing.T) {
	fake, _ := exchange(t)
	c := newClock()
	r := start(t, fake, t.TempDir(), c)
	r.kalshi.pace.every = 700 * time.Millisecond
	for range 4 {
		if _, err := r.kalshi.get(t.Context(), "/series", nil); err != nil {
			t.Fatal(err)
		}
	}
	var total time.Duration
	for _, wait := range c.slept {
		total += wait
	}
	// Three gaps of 700 ms, less the milliseconds that looking at the clock took.
	if len(c.slept) != 3 || total < 2050*time.Millisecond || total > 2100*time.Millisecond {
		t.Fatalf("four requests waited %v, want three times 700 ms", c.slept)
	}
}

func TestARefusalIsNotAskedAgain(t *testing.T) {
	fake, _ := exchange(t)
	r := start(t, fake, t.TempDir(), newClock())
	_, err := r.kalshi.get(t.Context(), "/no-such-list", nil)
	var refused *refusal
	if !errors.As(err, &refused) || refused.status != 404 {
		t.Fatalf("got %v, want a refusal with 404", err)
	}
	if len(fake.asked) != 1 {
		t.Fatalf("asked %d times", len(fake.asked))
	}
}

// The lists are public. A key would spend the bot's budget, so none is sent.
func TestNoKeyIsSent(t *testing.T) {
	fake, _ := exchange(t)
	var sent []string
	fake.before = func(_ int, req *http.Request) (int, http.Header) {
		for name := range req.Header {
			sent = append(sent, name)
		}
		return 0, nil
	}
	r := start(t, fake, t.TempDir(), newClock())
	if err := r.wholeRound(t.Context()); err != nil {
		t.Fatal(err)
	}
	for _, name := range sent {
		if name != "User-Agent" && name != "Accept-Encoding" {
			t.Fatalf("a request carried the header %s", name)
		}
	}
}

// Kalshi names what a request cost and how fast its bucket fills. Seen without a key on
// 31 December 2026: a page of a list cost 100 of 600 tokens, at about 200 tokens a second.
// The documentation names no numbers for requests without a key, so the answer's own are kept.
func TestTheNextRequestWaitsUntilTheBucketHasTheCostOfThisOneBack(t *testing.T) {
	fake, _ := exchange(t)
	fake.server.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("X-RateLimit-Cost", "100")
		w.Header().Set("X-RateLimit-Limit", "600")
		w.Header().Set("X-RateLimit-Remaining", "380")
		w.Header().Set("X-RateLimit-Reset", "1.100")
		w.Write([]byte(`{"series":[]}`))
	})
	c := newClock()
	r := start(t, fake, t.TempDir(), c)
	r.kalshi.pace.every = 50 * time.Millisecond
	for range 4 {
		if _, err := r.kalshi.get(t.Context(), "/series", nil); err != nil {
			t.Fatal(err)
		}
	}
	var total time.Duration
	for _, wait := range c.slept {
		total += wait
	}
	// 220 tokens come back in 1.1 seconds, so 100 take half a second: three gaps of that,
	// less the milliseconds that looking at the clock took.
	if len(c.slept) != 3 || total < 1450*time.Millisecond || total > 1500*time.Millisecond {
		t.Fatalf("four requests waited %v, want three times half a second", c.slept)
	}
}

// Most answers name the cost and not how full the bucket is: the pace of the last answer
// that did is kept.
func TestTheBucketsPaceIsRememberedForAnswersThatOnlyNameTheirCost(t *testing.T) {
	fake, _ := exchange(t)
	n := 0
	fake.server.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		n++
		w.Header().Set("X-RateLimit-Cost", "10")
		if n == 1 {
			w.Header().Set("X-RateLimit-Limit", "600")
			w.Header().Set("X-RateLimit-Remaining", "400")
			w.Header().Set("X-RateLimit-Reset", "1.000")
		}
		w.Write([]byte(`{"series":[]}`))
	})
	c := newClock()
	r := start(t, fake, t.TempDir(), c)
	for range 3 {
		if _, err := r.kalshi.get(t.Context(), "/series", nil); err != nil {
			t.Fatal(err)
		}
	}
	// 10 tokens at 200 a second are 50 ms.
	for _, wait := range c.slept {
		if wait < 40*time.Millisecond || wait > 50*time.Millisecond {
			t.Fatalf("waited %v, want 50 ms before each request but the first", c.slept)
		}
	}
	if len(c.slept) != 2 {
		t.Fatalf("waited %v, want two waits", c.slept)
	}
}

// gap asks twice, with the headers that `say` gives to each answer, and returns the wait
// between them. Each answer takes `takes` to come.
func gap(t *testing.T, path string, takes time.Duration, say http.Header) time.Duration {
	t.Helper()
	fake := newFakeKalshi(t)
	c := newClock()
	fake.server.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		c.pass(takes)
		for name, values := range say {
			w.Header()[http.CanonicalHeaderKey(name)] = values
		}
		w.Write([]byte(`{}`))
	})
	r := start(t, fake, t.TempDir(), c)
	r.kalshi.pace.every = 50 * time.Millisecond
	for range 2 {
		if _, err := r.kalshi.get(t.Context(), path, nil); err != nil {
			t.Fatal(err)
		}
	}
	var total time.Duration
	for _, wait := range c.slept {
		total += wait
	}
	return total
}

func near(got, want time.Duration) bool { return got <= want && got > want-20*time.Millisecond }

// What real Kalshi sent without a key on 31 December 2026 and 1 January 2027: a 200 of
// `/markets` names nothing, one of `/events` its cost alone, one of `/events/multivariate`
// its cost and the size of the bucket. None says how fast the bucket fills.
func TestTheCostIsWaitedForWhenTheAnswerDoesNotNameIt(t *testing.T) {
	for _, c := range []struct {
		path string
		say  http.Header
		want time.Duration
	}{
		{"/markets", nil, 500 * time.Millisecond},
		{"/events", http.Header{"X-RateLimit-Cost": {"100"}}, 500 * time.Millisecond},
		{"/events/multivariate", http.Header{"X-RateLimit-Cost": {"10"}, "X-RateLimit-Limit": {"600"}}, 50 * time.Millisecond},
	} {
		if got := gap(t, c.path, 0, c.say); !near(got, c.want) {
			t.Errorf("%s: the second request waited %s, want %s", c.path, got, c.want)
		}
	}
}

// The one answer of real Kalshi that names all four is a 429. What it says holds for the
// answers after it that say nothing: here 200 tokens at 100 a second.
func TestA429TeachesTheCostAndThePaceOfTheBucket(t *testing.T) {
	fake, _ := exchange(t)
	full := http.Header{}
	full.Set("X-RateLimit-Cost", "200")
	full.Set("X-RateLimit-Limit", "600")
	full.Set("X-RateLimit-Remaining", "100")
	full.Set("X-RateLimit-Reset", "5")
	answers(fake, full)
	c := newClock()
	r := start(t, fake, t.TempDir(), c)
	for range 3 {
		if _, err := r.kalshi.get(t.Context(), "/series", nil); err != nil {
			t.Fatal(err)
		}
	}
	// A second of `waitAfter`, a second more until half the bucket is back (200 tokens), then
	// two seconds, the cost of each request.
	if len(c.slept) != 4 || c.slept[0] != time.Second || !near(c.slept[1], time.Second) || !near(c.slept[2], 2*time.Second) {
		t.Fatalf("waited %v, want 1s, 1s, 2s", c.slept)
	}
}

func TestTheWaitForTheCostCountsFromTheRequestAndNotFromItsAnswer(t *testing.T) {
	if got := gap(t, "/markets", 400*time.Millisecond, nil); !near(got, 100*time.Millisecond) {
		t.Fatalf("the answer took 400 ms and the next request waited %s more, want 100 ms: the bucket fills meanwhile", got)
	}
}

// A header that makes no sense must not stop the recording.
func TestNoCostHoldsTheNextRequestForMoreThanAMinute(t *testing.T) {
	for _, cost := range []string{"1000000", "1e300"} {
		if got := gap(t, "/markets", 0, http.Header{"X-RateLimit-Cost": {cost}}); !near(got, time.Minute) {
			t.Errorf("a cost of %s held the next request for %s, want a minute", cost, got)
		}
	}
}

func TestHealthIsToldOfTheRequestThatWaitsLongest(t *testing.T) {
	c := newClock()
	r := &rest{now: c.now}
	lands := map[string]func(){}
	for _, path := range []string{"/first", "/second", "/third"} {
		lands[path] = r.fly(path)
		c.pass(time.Minute)
	}
	for _, path := range []string{"/first", "/second", "/third"} {
		if got, since := r.longest(); got != path || since.IsZero() {
			t.Fatalf("the longest wait is %q since %s, want %s", got, since, path)
		}
		lands[path]()
	}
	if got, since := r.longest(); got != "" || !since.IsZero() {
		t.Fatalf("nothing is under way and the longest wait is %q", got)
	}
}
