package main

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// A made-up exchange with markets of every kind that a trade can name.
func exchange(t *testing.T) (*fakeKalshi, []string) {
	fake := newFakeKalshi(t)
	var traded []string
	add := func(name string, alter func(*thing)) {
		m := market(t, name)
		m.updated, m.created = 1, 1
		if alter != nil {
			alter(&m)
		}
		fake.markets = append(fake.markets, m)
		traded = append(traded, name)
	}
	for i := range 8 {
		add(fmt.Sprintf("KXMADEUP-27JAN01-T%d", i), nil)
	}
	for i := range 7 {
		add(fmt.Sprintf("KXTESTCOMBO-S27-%d", i), func(m *thing) { m.combo = true })
	}
	for i := range 5 {
		add(fmt.Sprintf("KXMADEUPOLD-21JAN01-T%d", i), func(m *thing) { m.old = true })
	}
	fake.series = []thing{{name: "KXMADEUP", raw: madeUp(t, "series", "ticker", "KXMADEUP"), updated: 1}}
	for i := range 4 {
		name := fmt.Sprintf("KXMADEUP-27JAN0%d", i+1)
		fake.events = append(fake.events, thing{name: name, raw: madeUp(t, "event", "event_ticker", name), updated: 1})
		fake.comboEvents = append(fake.comboEvents, thing{name: "KXTESTCOMBO-" + name, raw: madeUp(t, "event", "event_ticker", "KXTESTCOMBO-"+name)})
	}
	return fake, traded
}

// The proof of package S5: "every ticker in one day's trades has a row in ref_markets". The
// tables are made of the lines by `sql/` (sql_test.go runs that on these very files), so here
// every traded ticker must have a line that holds Kalshi's object byte for byte.
func TestEveryTradedTickerHasItsMarket(t *testing.T) {
	fake, traded := exchange(t)
	// Two markets that traded and that no list gave: one was made after the lists were read,
	// one went to the archive after it was read. And a ticker that Kalshi does not know.
	hidden, archived := market(t, "KXMADEUPLATE-27JAN01-T1"), market(t, "KXMADEUPLATE-21JAN01-T1")
	hidden.combo, archived.old = true, true
	traded = append(traded, hidden.name, archived.name, "KXNOBODYKNOWS-27JAN01-T1")

	dir := t.TempDir()
	r := start(t, fake, dir, newClock())
	if err := r.wholeRound(t.Context()); err != nil {
		t.Fatal(err)
	}
	have := marketLines(t, dir)
	var lacking []string
	for _, ticker := range traded {
		if len(have[ticker]) == 0 {
			lacking = append(lacking, ticker)
		}
	}
	if want := []string{hidden.name, archived.name, "KXNOBODYKNOWS-27JAN01-T1"}; !slices.Equal(lacking, want) {
		t.Fatalf("after the whole lists these traded tickers have no line: %v, want %v", lacking, want)
	}

	fake.mu.Lock()
	fake.markets = append(fake.markets, hidden, archived)
	fake.mu.Unlock()
	unknown, err := r.cover(t.Context(), lacking)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"KXNOBODYKNOWS-27JAN01-T1"}; !slices.Equal(unknown, want) {
		t.Fatalf("cover says Kalshi does not know %v, want %v", unknown, want)
	}
	have = marketLines(t, dir)
	for _, m := range fake.markets {
		if got := have[m.name]; len(got) == 0 || got[0] != m.raw {
			t.Errorf("%s: the line holds %q, Kalshi sent %q", m.name, got, m.raw)
		}
	}
	for _, ticker := range traded {
		if len(have[ticker]) == 0 && ticker != "KXNOBODYKNOWS-27JAN01-T1" {
			t.Errorf("%s traded and has no line", ticker)
		}
	}
}

func TestAWholePassAlsoBringsSeriesEventsAndComboEvents(t *testing.T) {
	fake, _ := exchange(t)
	dir := t.TempDir()
	r := start(t, fake, dir, newClock())
	if err := r.wholeRound(t.Context()); err != nil {
		t.Fatal(err)
	}
	count := map[string]int{}
	for _, w := range readFiles(t, dir) {
		if w.Type != "tape" {
			count[w.stream+" "+w.Type+" "+w.From]++
			if w.Sent != time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC).UnixMilli() {
				t.Fatalf("sent_ms is %d, want the time of Kalshi's Date header", w.Sent)
			}
		}
	}
	want := map[string]int{
		"series series /series": 1, "events event /events": 4, "events event /events/multivariate": 4,
		"markets market /markets": 15, "markets market /historical/markets": 5,
	}
	if fmt.Sprint(count) != fmt.Sprint(want) {
		t.Fatalf("lines by stream, type and source: %v, want %v", count, want)
	}
}

// A stop at any point costs rows twice and never a hole: the page is on the disk before the
// state file names the next one.
func TestAStopAfterAnyRequestLosesNoMarket(t *testing.T) {
	fake, traded := exchange(t)
	whole := start(t, fake, t.TempDir(), newClock())
	if err := whole.wholeRound(t.Context()); err != nil {
		t.Fatal(err)
	}
	requests := len(fake.asked)
	if requests < 12 {
		t.Fatalf("the lists took %d requests: too few to stop between pages", requests)
	}
	for stopAt := 1; stopAt <= requests; stopAt++ {
		fake.mu.Lock()
		fake.asked = nil
		ctx, stop := context.WithCancel(t.Context())
		// The process dies while Kalshi answers request number `stopAt`.
		fake.before = func(n int, _ *http.Request) (int, http.Header) {
			if n == stopAt {
				stop()
				return http.StatusInternalServerError, nil
			}
			return 0, nil
		}
		fake.mu.Unlock()
		dir, c := t.TempDir(), newClock()
		if err := start(t, fake, dir, c).wholeRound(ctx); err == nil && stopAt < requests {
			t.Fatalf("stopped at request %d and the round says it is whole", stopAt)
		}
		stop()
		fake.mu.Lock()
		fake.before = nil
		fake.mu.Unlock()
		again := start(t, fake, dir, c)
		if err := again.wholeRound(t.Context()); err != nil {
			t.Fatal(err)
		}
		have := marketLines(t, dir)
		for _, ticker := range traded {
			if len(have[ticker]) == 0 {
				t.Fatalf("stopped at request %d: %s has no line after the next start", stopAt, ticker)
			}
		}
		for _, l := range wholeLists {
			if p := again.state.read(l.name); p.Whole == 0 || p.Cursor != "" {
				t.Fatalf("stopped at request %d: %s is not whole after the next start: %+v", stopAt, l.name, p)
			}
		}
		if total := len(fake.asked); total > requests+2 {
			t.Fatalf("stopped at request %d: both starts took %d requests, a whole pass takes %d: it began anew", stopAt, total, requests)
		}
	}
}

func TestWithoutItsStateFileEverythingIsAskedAgain(t *testing.T) {
	fake, traded := exchange(t)
	dir, c := t.TempDir(), newClock()
	if err := start(t, fake, dir, c).wholeRound(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(dir, stateFile)); err != nil {
		t.Fatal(err)
	}
	if err := start(t, fake, dir, c).wholeRound(t.Context()); err != nil {
		t.Fatal(err)
	}
	have := marketLines(t, dir)
	for _, ticker := range traded {
		if len(have[ticker]) != 2 {
			t.Fatalf("%s has %d lines, want one of each pass", ticker, len(have[ticker]))
		}
	}
}

func TestAfterTheFirstPassOnlyWhatChangedIsAsked(t *testing.T) {
	fake, _ := exchange(t)
	dir, c := t.TempDir(), newClock()
	r := start(t, fake, dir, c)
	first := r.state.first()
	if err := r.wholeRound(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := r.changeRound(t.Context()); err != nil {
		t.Fatal(err)
	}
	sinceOf := func(path, param string) []string {
		var out []string
		for _, asked := range fake.requests(path) {
			q, _ := url.ParseQuery(strings.TrimPrefix(asked, path+"?"))
			if q.Has(param) {
				out = append(out, q.Get(param))
			}
		}
		return out
	}
	// The first round of changes reaches back to the first start, less the overlap.
	from := fmt.Sprint(first - int64(overlap/time.Second))
	for path, params := range map[string][]string{"/series": {"min_updated_ts"}, "/events": {"min_updated_ts"}, "/milestones": {"min_updated_ts"},
		"/markets": {"min_updated_ts", "min_created_ts", "min_settled_ts"}} {
		for _, param := range params {
			if got := sinceOf(path, param); !slices.Equal(got, []string{from}) {
				t.Fatalf("%s was asked with %s %v, want [%s]", path, param, got, from)
			}
		}
	}

	// A market changes and one is made, an hour later.
	c.pass(time.Hour)
	began := c.now().Unix()
	fake.mu.Lock()
	changed := &fake.markets[0]
	changed.raw = strings.Replace(changed.raw, `"status":"finalized"`, `"status":"amended"`, 1)
	changed.updated = began
	made := market(t, "KXMADEUP-27JAN02-T1")
	made.created = began
	fake.markets = append(fake.markets, made)
	fake.asked = nil
	fake.mu.Unlock()
	lastRound := r.state.read("markets-changed").Since
	if err := r.wholeRound(t.Context()); err != nil {
		t.Fatal(err)
	}
	if len(fake.asked) != 0 {
		t.Fatalf("a whole list was asked again after an hour: %v", fake.asked)
	}
	if err := r.changeRound(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got, want := sinceOf("/markets", "min_updated_ts"), fmt.Sprint(lastRound-int64(overlap/time.Second)); !slices.Equal(got, []string{want}) {
		t.Fatalf("markets were asked for changes since %v, want [%s]: the start of the round before, less the overlap", got, want)
	}
	have := marketLines(t, dir)
	if got := have[changed.name]; len(got) != 2 || got[1] != changed.raw {
		t.Fatalf("the changed market has these lines, want the old and the new version: %q", got)
	}
	if got := have[made.name]; len(got) != 1 {
		t.Fatalf("the new market has %d lines, want 1", len(got))
	}

	// After the time that is set, the whole lists are asked again. The archive is not.
	c.pass(7 * 24 * time.Hour)
	fake.mu.Lock()
	fake.asked = nil
	fake.mu.Unlock()
	if err := r.wholeRound(t.Context()); err != nil {
		t.Fatal(err)
	}
	if len(fake.requests("/markets")) == 0 || len(fake.requests("/series")) == 0 || len(fake.requests("/events/multivariate")) == 0 {
		t.Fatalf("after seven days the whole lists were not asked again: %v", fake.asked)
	}
	if got := fake.requests("/historical/markets"); len(got) != 0 {
		t.Fatalf("the archive was asked again: %v", got)
	}
}

func TestARoundThatFailsIsAskedFromTheSameMomentAgain(t *testing.T) {
	fake, _ := exchange(t)
	dir, c := t.TempDir(), newClock()
	r := start(t, fake, dir, c)
	if err := r.changeRound(t.Context()); err != nil {
		t.Fatal(err)
	}
	since := r.state.read("markets-changed").Since
	c.pass(time.Hour)
	fake.before = func(_ int, req *http.Request) (int, http.Header) {
		if req.URL.Query().Has("min_updated_ts") && req.URL.Path == "/markets" {
			return http.StatusBadRequest, nil
		}
		return 0, nil
	}
	if err := r.changeRound(t.Context()); err == nil {
		t.Fatal("Kalshi refused a list and the round says nothing")
	}
	if got := r.state.read("markets-changed").Since; got != since {
		t.Fatalf("a refused list moved its mark from %d to %d", since, got)
	}
	if got := r.state.read("markets-settled").Since; got <= since {
		t.Fatalf("the refusal of one list held up another: its mark is %d", got)
	}
	var failed []string
	for _, w := range readFiles(t, dir) {
		if w.Event == "failed" {
			failed = append(failed, w.List)
		}
	}
	if !slices.Equal(failed, []string{"markets-changed"}) {
		t.Fatalf("notes of failed lists: %v, want [markets-changed]", failed)
	}
}

func TestACursorThatComesBackEndsThePass(t *testing.T) {
	fake := newFakeKalshi(t)
	fake.server.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fake.asked = append(fake.asked, "/series")
		fmt.Fprint(w, `{"series":[{"ticker":"KXMADEUP"}],"cursor":"the-same"}`)
	})
	r := start(t, fake, t.TempDir(), newClock())
	if err := r.whole(t.Context(), wholeLists[0]); err == nil {
		t.Fatal("Kalshi gave the same cursor twice and the pass says it is whole")
	}
	if len(fake.asked) != 2 {
		t.Fatalf("%d requests, want 2: the first page and the one that gave its own cursor back", len(fake.asked))
	}
	if p := r.state.read("series"); p.Cursor != "" || p.Whole != 0 {
		t.Fatalf("the next try must start at the first page: %+v", p)
	}
}
