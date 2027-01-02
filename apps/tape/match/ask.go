package match

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// How the lists ask: one page at a time, at a pace that the venue's own refusals set.
//
// "Too many requests" (429) is no failure of a list: it says to wait, so the page waits and is asked for again, for
// as long as it takes. A list that gave up there would lose every page before it, and the address is shared, so a
// refusal says nothing of this program. A venue that is down is another thing: after triesAPage tries the list ends
// with an error, and the caller goes on with the list it has.

const (
	// firstWait is the wait after the first refusal of a page. It doubles with each further one up to longestWait,
	// and is longer when the venue names a longer one.
	firstWait   = time.Second
	longestWait = 30 * time.Second
	// triesAPage is how often a page is asked for that gets no answer, half of one or an error of the venue (5xx).
	triesAPage = 8
	// oneAnswer is how long one answer may take. Without it a connection that hangs would hold the list for ever.
	oneAnswer = 30 * time.Second

	// kalshiPause is the least time between two questions to Kalshi. A page costs 100 of the 200 tokens that an
	// address gets each second, for everybody behind it: so this takes half of them at most.
	kalshiPause = time.Second
	// longestPause is the most that refusals stretch it to.
	longestPause = 8 * time.Second
	// fasterAfter is how many answers in a row, without a refusal, shorten a stretched pause.
	fasterAfter = 10
)

// Source is where the lists come from. The zero value reads the real venues.
type Source struct {
	Client    *http.Client
	PolyURL   string
	KalshiURL string
	// Pause waits. Nil waits on the clock. A test passes one that does not.
	Pause func(ctx context.Context, d time.Duration) error
	// Pace is the pace of the questions to Kalshi. Lists that run at the same time share one. Nil: each has its own.
	Pace *Pace
}

// Pace keeps the time between two questions, and learns it: each refusal doubles it, and fasterAfter answers in a
// row take a quarter off again, never below kalshiPause. The zero value is ready.
type Pace struct {
	mu    sync.Mutex
	pause time.Duration
	// next is when the next question may leave.
	next     time.Time
	answered int
}

// turn takes the next place in the row and says how long it is until then.
func (p *Pace) turn(now time.Time) time.Duration {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.pause = max(p.pause, kalshiPause)
	if p.next.Before(now) {
		p.next = now
	}
	wait := p.next.Sub(now)
	p.next = p.next.Add(p.pause)
	return wait
}

// refused notes a refusal: nobody asks before `wait` is over.
func (p *Pace) refused(now time.Time, wait time.Duration) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.answered = 0
	p.pause = min(2*max(p.pause, kalshiPause), longestPause)
	if until := now.Add(wait + p.pause); p.next.Before(until) {
		p.next = until
	}
}

func (p *Pace) took() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.answered++; p.answered >= fasterAfter {
		p.answered, p.pause = 0, max(p.pause*3/4, kalshiPause)
	}
}

func (s Source) pause(ctx context.Context, d time.Duration) error {
	if s.Pause != nil {
		return s.Pause(ctx, d)
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

var venues = &http.Client{Timeout: oneAnswer}

// get reads one page as JSON. pace may be nil: then only a refusal makes it wait.
func (s Source) get(ctx context.Context, pace *Pace, address string, into any) error {
	// The query can name a market, and an error is printed.
	name, _, _ := strings.Cut(address, "?")
	if pace != nil {
		if wait := pace.turn(time.Now()); wait > 0 {
			if err := s.pause(ctx, wait); err != nil {
				return err
			}
		}
	}
	failures := 0
	for wait := firstWait; ; wait = min(wait*2, longestWait) {
		status, header, err := s.once(ctx, address, into)
		switch {
		case ctx.Err() != nil:
			return ctx.Err()
		case status == http.StatusTooManyRequests:
			wait = max(wait, told(header))
			if pace != nil {
				pace.refused(time.Now(), wait)
			}
		case err == nil && status == http.StatusOK:
			if pace != nil {
				pace.took()
			}
			return nil
		case err != nil || status >= 500:
			if failures++; failures >= triesAPage {
				if err != nil {
					return fmt.Errorf("%s gave no whole answer %d times", name, failures)
				}
				return fmt.Errorf("%s answered %d, %d times", name, status, failures)
			}
		default:
			return fmt.Errorf("%s answered %d", name, status)
		}
		if err := s.pause(ctx, wait); err != nil {
			return err
		}
	}
}

func (s Source) once(ctx context.Context, address string, into any) (status int, header http.Header, err error) {
	client := s.Client
	if client == nil {
		client = venues
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return 0, nil, err
	}
	// No Accept-Encoding here: Go then asks for gzip by itself and unpacks it. Polymarket answers 406 without gzip.
	response, err := client.Do(request)
	if err != nil {
		return 0, nil, err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if response.StatusCode != http.StatusOK {
		return response.StatusCode, response.Header, nil
	}
	if err != nil {
		return 0, nil, err
	}
	return response.StatusCode, response.Header, json.Unmarshal(body, into)
}

// told is the wait that a refusal names: `Retry-After`, or Kalshi's `X-RateLimit-Reset`, both in seconds.
func told(header http.Header) time.Duration {
	longest := 0.0
	for _, name := range []string{"Retry-After", "X-RateLimit-Reset"} {
		if seconds, err := strconv.ParseFloat(header.Get(name), 64); err == nil && seconds > longest {
			longest = seconds
		}
	}
	// Never for ever, whatever it says: a moment in place of a span would be half a century.
	return min(time.Duration(min(longest, 3600)*float64(time.Second)), 2*longestWait)
}
