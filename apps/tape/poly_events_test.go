package main

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// gamma is a stand-in for Polymarket's list of events. It gives `pages()` one after another by
// their cursor, zipped, and refuses a request that does not take gzip, as the real one does.
func gamma(t *testing.T, pages func() [][]string) (address string, asked func() []string) {
	t.Helper()
	var mu sync.Mutex
	var queries []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		queries = append(queries, r.URL.RawQuery)
		mu.Unlock()
		if !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			w.WriteHeader(http.StatusNotAcceptable)
			return
		}
		all := pages()
		at := 0
		if cursor := r.URL.Query().Get("after_cursor"); cursor != "" {
			if _, err := fmt.Sscanf(cursor, "page-%d", &at); err != nil {
				t.Errorf("an unknown cursor: %q", cursor)
			}
		}
		if at >= len(all) {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		next := ""
		if at+1 < len(all) {
			next = fmt.Sprintf(`,"next_cursor":"page-%d"`, at+1)
		}
		w.Header().Set("Content-Encoding", "gzip")
		zip := gzip.NewWriter(w)
		// With line breaks between the events, as an API may send them.
		_, _ = fmt.Fprintf(zip, "{\"events\":[\n%s\n]%s}", strings.Join(all[at], ",\n"), next)
		_ = zip.Close()
	}))
	t.Cleanup(server.Close)
	return server.URL, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(queries)
	}
}

func gammaEvent(id, condition, more string) string {
	return `{"id":"` + id + `","title":"A made-up event ` + id + `","a_field_of_tomorrow":[1,2],"markets":[{"id":"m` + id + `","conditionId":"` + condition + `","clobTokenIds":"[\"1\",\"2\"]"` + more + `}]}`
}

func testLister(address string, followed ...string) *polyLister {
	l := newPolyLister(address, func() map[string]bool {
		set := map[string]bool{}
		for _, condition := range followed {
			set[condition] = true
		}
		return set
	})
	l.pace = &pacer{}
	return l
}

func TestPolymarketIsNotAskedWhileNothingIsFollowed(t *testing.T) {
	var followed atomic.Bool
	address, asked := gamma(t, func() [][]string { return [][]string{{gammaEvent("1", conditionA, "")}} })
	l := testLister(address)
	l.pause = time.Millisecond
	l.followed = func() map[string]bool {
		if followed.Load() {
			return map[string]bool{conditionA: true}
		}
		return nil
	}
	ctx, stop := context.WithTimeout(context.Background(), 20*time.Second)
	defer stop()
	go l.run(ctx, time.Hour)
	// The lister has turned its round many times by then.
	for range 50 {
		time.Sleep(time.Millisecond)
	}
	if n := len(asked()); n != 0 {
		t.Fatalf("nothing is followed and Polymarket was asked %d times", n)
	}
	followed.Store(true)
	for f := range l.frames {
		if strings.Contains(string(f.data), "made-up event 1") {
			stop()
		}
	}
	if len(asked()) != 1 {
		t.Fatalf("it asked %v", asked())
	}
}

func drainNow(frames chan frame) (tape []string) {
	for {
		select {
		case f := <-frames:
			tape = append(tape, string(f.data))
		default:
			return tape
		}
	}
}

func TestEventsOfFollowedMarketsAreKeptAsTheyCameAndNoOthers(t *testing.T) {
	ours, theirs, alsoOurs := gammaEvent("1", conditionA, ""), gammaEvent("2", stranger, ""), gammaEvent("3", conditionB, "")
	address, asked := gamma(t, func() [][]string { return [][]string{{ours, theirs}, {alsoOurs}} })
	l := testLister(address, conditionA, conditionB)
	hour := time.Date(2027, 1, 20, 10, 5, 0, 0, time.UTC)
	if err := l.pass(context.Background(), hour); err != nil {
		t.Fatal(err)
	}
	tape := drainNow(l.frames)
	if !slices.Contains(tape, ours) || !slices.Contains(tape, alsoOurs) {
		t.Fatalf("the events are not on the tape as they came: %v", tape)
	}
	if onTape(tape, stranger) || onTape(tape, "made-up event 2") {
		t.Fatalf("an event without a twin is on the tape: %v", tape)
	}
	var note struct{ Events, Markets, Kept, Written, Pages int }
	for _, line := range tape {
		if strings.Contains(line, `"event":"listed"`) {
			if err := json.Unmarshal([]byte(line), &note); err != nil {
				t.Fatal(err)
			}
		}
	}
	if note.Events != 3 || note.Markets != 3 || note.Kept != 2 || note.Written != 2 || note.Pages != 2 {
		t.Fatalf("the tape says of the list: %+v in %v", note, tape)
	}
	queries := asked()
	if len(queries) != 2 || !strings.Contains(queries[0], "closed=false") || !strings.Contains(queries[0], "limit=100") ||
		strings.Contains(queries[0], "after_cursor") || !strings.Contains(queries[1], "after_cursor=page-1") {
		t.Fatalf("it asked %v", queries)
	}
}

func TestAnEventIsWrittenAgainWhenItChangedAndOnceInEveryHour(t *testing.T) {
	more := ""
	address, _ := gamma(t, func() [][]string {
		return [][]string{{gammaEvent("1", conditionA, more), gammaEvent("3", conditionB, "")}}
	})
	l := testLister(address, conditionA, conditionB)
	written := func(at time.Time) (events []string) {
		t.Helper()
		if err := l.pass(context.Background(), at); err != nil {
			t.Fatal(err)
		}
		for _, line := range drainNow(l.frames) {
			if !strings.Contains(line, `"type":"tape"`) {
				events = append(events, line)
			}
		}
		return events
	}
	at := time.Date(2027, 1, 20, 10, 5, 0, 0, time.UTC)
	if got := written(at); len(got) != 2 {
		t.Fatalf("the first list wrote %d events", len(got))
	}
	if got := written(at.Add(10 * time.Minute)); len(got) != 0 {
		t.Fatalf("nothing changed and it wrote %v", got)
	}
	more = `,"volume":"12.5"`
	if got := written(at.Add(20 * time.Minute)); len(got) != 1 || !strings.Contains(got[0], `"volume":"12.5"`) {
		t.Fatalf("one event changed and it wrote %v", got)
	}
	// So that an hour can be read alone.
	if got := written(at.Add(time.Hour)); len(got) != 2 {
		t.Fatalf("the first list of an hour wrote %d events", len(got))
	}
}

func TestAnEventThatLeftTheListAndCameBackIsWrittenAgain(t *testing.T) {
	list := []string{gammaEvent("1", conditionA, ""), gammaEvent("3", conditionB, "")}
	address, _ := gamma(t, func() [][]string { return [][]string{list} })
	l := testLister(address, conditionA, conditionB)
	at := time.Date(2027, 1, 20, 10, 5, 0, 0, time.UTC)
	pass := func() []string {
		t.Helper()
		if err := l.pass(context.Background(), at); err != nil {
			t.Fatal(err)
		}
		return drainNow(l.frames)
	}
	all := list
	pass()
	list = all[:1]
	pass()
	list = all
	// Unchanged and in the same hour: only its absence makes it new.
	if tape := pass(); !slices.Contains(tape, all[1]) || slices.Contains(tape, all[0]) {
		t.Fatalf("the tape says %v", tape)
	}
}

// pages answers every request of the list of events at once, `left` times with a next page.
type pages struct {
	left  int
	asked []time.Time
}

func (p *pages) RoundTrip(*http.Request) (*http.Response, error) {
	p.asked = append(p.asked, time.Now())
	body := `{"events":[]}`
	if p.left--; p.left > 0 {
		body = `{"events":[],"next_cursor":"more"}`
	}
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func TestTheListOfEventsKeepsPolymarketsLimit(t *testing.T) {
	// The clock of the bubble is not the real one: it moves only while everything waits.
	synctest.Test(t, func(t *testing.T) {
		list := &pages{left: 1200}
		l := newPolyLister("http://made.up", func() map[string]bool { return map[string]bool{conditionA: true} })
		l.client = &http.Client{Transport: list}
		if err := l.pass(t.Context(), time.Now()); err != nil {
			t.Fatal(err)
		}
		if len(list.asked) != 1200 {
			t.Fatalf("%d requests", len(list.asked))
		}
		for i, at := range list.asked[500:] {
			if span := at.Sub(list.asked[i]); span <= 10*time.Second {
				t.Fatalf("501 requests in %s, and Polymarket allows 500 in 10 seconds", span)
			}
		}
	})
}

func TestAListThatFailsIsOnTheTapeAndIsAskedForAgain(t *testing.T) {
	var down atomic.Bool
	address, _ := gamma(t, func() [][]string {
		if down.Load() {
			return nil
		}
		return [][]string{{gammaEvent("1", conditionA, "")}}
	})
	// Polymarket answers 406 to a request that does not take gzip.
	l := testLister(address, conditionA)
	l.client = &http.Client{Transport: &http.Transport{DisableCompression: true}}
	if err := l.pass(context.Background(), time.Now()); err == nil || !strings.Contains(err.Error(), "406") {
		t.Fatalf("a request without gzip gave %v", err)
	}

	down.Store(true)
	l = testLister(address, conditionA)
	l.pause = time.Millisecond
	ctx, stop := context.WithTimeout(context.Background(), 20*time.Second)
	defer stop()
	go l.run(ctx, time.Millisecond)
	var tape []string
	for f := range l.frames {
		tape = append(tape, string(f.data))
		if down.Load() && onTape(tape, `"event":"no list"`) {
			if l.listed.Load() != 0 {
				t.Fatal("a list that failed counts as come")
			}
			down.Store(false)
		}
		if onTape(tape, `"event":"listed"`) {
			stop()
		}
	}
	if !onTape(tape, "500") || !onTape(tape, `"event":"listed"`) || !onTape(tape, "made-up event 1") {
		t.Fatalf("the tape says %v", tape)
	}
	if l.listed.Load() == 0 {
		t.Fatal("the list came and the page does not know")
	}
}

func TestAnEventIsKeptWithItsFollowedMarketsOnly(t *testing.T) {
	ours := `{"id":"m1","conditionId":"` + conditionA + `","question":"A made-up question with a twin?","lastTradePrice":0.5,"a_field_of_tomorrow":{"kept":true}}`
	theirs := func(price string) string {
		return `{"id":"m9","conditionId":"` + stranger + `","description":"text of a market without a twin","lastTradePrice":` + price + `}`
	}
	price := "0.37"
	event := func(markets ...string) string {
		return `{"id":"1", "title":"A made-up event","markets": [` + strings.Join(markets, " , ") + `],"tags":[{"label":"made up"}],"markets_of_tomorrow":7}`
	}
	address, _ := gamma(t, func() [][]string { return [][]string{{event(theirs(price), ours, `{"id":"m8"}`)}} })
	l := testLister(address, conditionA)
	at := time.Date(2027, 1, 20, 10, 5, 0, 0, time.UTC)
	if err := l.pass(context.Background(), at); err != nil {
		t.Fatal(err)
	}
	tape := drainNow(l.frames)
	// Everything of the event stands as it came. Only the list of its markets is shorter.
	if want := `{"id":"1", "title":"A made-up event","markets": [` + ours + `],"tags":[{"label":"made up"}],"markets_of_tomorrow":7}`; !slices.Contains(tape, want) {
		t.Fatalf("the event is not on the tape with its followed market alone: %v", tape)
	}
	if onTape(tape, stranger) || onTape(tape, "without a twin") || onTape(tape, "0.37") || onTape(tape, "m8") {
		t.Fatalf("a market without a twin is on the tape: %v", tape)
	}
	// Nothing is left out without a word.
	if !onTape(tape, `"left_out":2`) {
		t.Fatalf("the tape does not say how many markets were left out: %v", tape)
	}

	// What changes in a market that is not kept writes nothing.
	price = "0.61"
	if err := l.pass(context.Background(), at.Add(10*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if tape := drainNow(l.frames); len(tape) != 1 || !strings.Contains(tape[0], `"written":0`) {
		t.Fatalf("a market without a twin changed and the tape says %v", tape)
	}

	// An event with all its markets followed is not touched at all.
	whole := event(ours)
	address, _ = gamma(t, func() [][]string { return [][]string{{whole}} })
	l = testLister(address, conditionA)
	if err := l.pass(context.Background(), at); err != nil {
		t.Fatal(err)
	}
	if tape := drainNow(l.frames); !slices.Contains(tape, whole) || !onTape(tape, `"left_out":0`) {
		t.Fatalf("an event with followed markets only is not on the tape as it came: %v", tape)
	}
}
