// A made-up Kalshi for the tests: the lists that `lists.go` asks, with the filters and the
// paging that Kalshi documents. Every object in it is invented.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/klauspost/compress/zstd"
)

// thing is one object of a list, with what the filters look at.
type thing struct {
	name string
	raw  string
	// Markets: a combo, and in the archive only.
	combo, old bool
	// Seconds since 1970. 0: never.
	updated, created, settled int64
	start                     time.Time
}

type fakeKalshi struct {
	server *httptest.Server

	mu                                           sync.Mutex
	series, events, comboEvents, markets, stones []thing
	live                                         map[string]string
	// Smaller than Kalshi's pages, so that a list has several.
	pageSize int
	// Every request, as `path?query`.
	asked []string
	// Called before each answer. A status other than 0 is answered instead.
	before func(n int, r *http.Request) (status int, header http.Header)
	// Names that Kalshi refuses with 400 when asked for by name.
	spoiled map[string]bool
}

func newFakeKalshi(t *testing.T) *fakeKalshi {
	f := &fakeKalshi{pageSize: 3, live: map[string]string{}, spoiled: map[string]bool{}}
	f.server = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.server.Close)
	return f
}

func (f *fakeKalshi) requests(path string) []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for _, asked := range f.asked {
		if strings.HasPrefix(asked, path+"?") || asked == path {
			out = append(out, asked)
		}
	}
	return out
}

func (f *fakeKalshi) serve(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	q := r.URL.Query()
	asked := r.URL.Path
	if r.URL.RawQuery != "" {
		asked += "?" + r.URL.RawQuery
	}
	f.asked = append(f.asked, asked)
	if f.before != nil {
		if status, header := f.before(len(f.asked), r); status != 0 {
			for name, values := range header {
				w.Header()[name] = values
			}
			w.WriteHeader(status)
			fmt.Fprint(w, `{"error":{"code":"made_up","message":"made up"}}`)
			return
		}
	}
	after := func(name string) int64 {
		n, _ := strconv.ParseInt(q.Get(name), 10, 64)
		return n
	}
	keep := func(all []thing, test func(thing) bool) []thing {
		var out []thing
		for _, x := range all {
			if test(x) {
				out = append(out, x)
			}
		}
		return out
	}
	named := func(param string) (map[string]bool, bool) {
		names := map[string]bool{}
		for _, name := range strings.Split(q.Get(param), ",") {
			if f.spoiled[name] {
				return nil, false
			}
			names[name] = true
		}
		return names, true
	}
	var found []thing
	field, paged := "", true
	switch r.URL.Path {
	case "/series":
		field, paged = "series", false
		found = keep(f.series, func(x thing) bool { return x.updated > after("min_updated_ts") })
	case "/events":
		field = "events"
		found = keep(f.events, func(x thing) bool { return x.updated > after("min_updated_ts") })
	case "/events/multivariate":
		field, found = "events", f.comboEvents
	case "/milestones":
		field = "milestones"
		from, _ := time.Parse(time.RFC3339, q.Get("minimum_start_date"))
		found = keep(f.stones, func(x thing) bool { return x.updated > after("min_updated_ts") && !x.start.Before(from) })
	case "/markets", "/historical/markets":
		field = "markets"
		old := r.URL.Path == "/historical/markets"
		found = keep(f.markets, func(x thing) bool { return x.old == old })
		if q.Has("tickers") {
			names, ok := named("tickers")
			if !ok {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			found, paged = keep(found, func(x thing) bool { return names[x.name] }), old
			break
		}
		found = keep(found, func(x thing) bool {
			return (q.Get("mve_filter") != "only" || x.combo) && (q.Get("mve_filter") != "exclude" || !x.combo) &&
				(!q.Has("min_updated_ts") || x.updated > after("min_updated_ts")) &&
				(!q.Has("min_created_ts") || x.created >= after("min_created_ts")) &&
				(!q.Has("min_settled_ts") || x.settled >= after("min_settled_ts") && x.settled != 0)
		})
	case "/live_data/batch":
		ids := q["milestone_ids"]
		if len(ids) > 100 || slices.ContainsFunc(ids, func(id string) bool { return f.spoiled[id] }) {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		field, paged = "live_datas", false
		for _, id := range ids {
			if raw, ok := f.live[id]; ok {
				found = append(found, thing{name: id, raw: raw})
			}
		}
	default:
		w.WriteHeader(http.StatusNotFound)
		return
	}
	first, _ := strconv.Atoi(strings.TrimPrefix(q.Get("cursor"), "page-from-"))
	cursor := ""
	if paged && first+f.pageSize < len(found) {
		cursor = "page-from-" + strconv.Itoa(first+f.pageSize)
		found = found[first : first+f.pageSize]
	} else if paged {
		found = found[min(first, len(found)):]
	}
	raws := make([]string, len(found))
	for i, x := range found {
		raws[i] = x.raw
	}
	w.Header().Set("Date", "Thu, 31 Dec 2026 12:00:00 GMT")
	fmt.Fprintf(w, `{"%s":[%s],"cursor":%q}`, field, strings.Join(raws, ","), cursor)
}

// madeUp gives the object of `testdata/<kind>.jsonl` under another name.
func madeUp(t *testing.T, kind, key, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", kind+".jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	var object map[string]json.RawMessage
	if err := json.Unmarshal(data, &object); err != nil {
		t.Fatal(err)
	}
	old := string(object[key])
	return strings.TrimSpace(strings.Replace(string(data), `"`+key+`":`+old, `"`+key+`":`+strconv.Quote(name), 1))
}

func market(t *testing.T, name string) thing {
	return thing{name: name, raw: madeUp(t, "market", "ticker", name)}
}

// clock is the time of a test. Every look at it moves it on by a millisecond, so that two
// files never get the same name, and a sleep moves it on by the whole wait.
type clock struct {
	mu    sync.Mutex
	at    time.Time
	slept []time.Duration
}

func newClock() *clock {
	return &clock{at: time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC)}
}

func (c *clock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at = c.at.Add(time.Millisecond)
	return c.at
}

func (c *clock) sleep(ctx context.Context, d time.Duration) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if d > 0 {
		c.at = c.at.Add(d)
		c.slept = append(c.slept, d)
	}
	return ctx.Err() == nil
}

func (c *clock) pass(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at = c.at.Add(d)
}

// start gives a recorder as a new process would have it: files of a crash are set aside,
// the state file is read.
func start(t *testing.T, fake *fakeKalshi, dir string, c *clock) *recorder {
	t.Helper()
	if _, err := recoverSegments(dir); err != nil {
		t.Fatal(err)
	}
	st, err := readState(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.begin(c.now().Unix()); err != nil {
		t.Fatal(err)
	}
	kalshi := &rest{client: fake.server.Client(), url: fake.server.URL, now: c.now, sleep: c.sleep, part: func() float64 { return 0 },
		pace: &pacer{now: c.now, sleep: c.sleep}}
	return &recorder{kalshi: kalshi, out: &files{dir: dir, closed: func(string) {}}, state: st, now: c.now, wholeEvery: 7 * 24 * time.Hour}
}

// written is one line of a file.
type written struct {
	stream string
	recv   int64
	Type   string          `json:"type"`
	From   string          `json:"from"`
	Sent   int64           `json:"sent_ms"`
	Msg    json.RawMessage `json:"msg"`
	Event  string          `json:"event"`
	List   string          `json:"list"`
	whole  string
}

// readFiles gives every line below dir, files that are still open or were cut included.
func readFiles(t *testing.T, dir string) []written {
	t.Helper()
	var out []written
	err := filepath.WalkDir(dir, func(path string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() || filepath.Base(path) == stateFile {
			return err
		}
		file, err := os.Open(path)
		if err != nil {
			return err
		}
		defer file.Close()
		dec, err := zstd.NewReader(file)
		if err != nil {
			return err
		}
		defer dec.Close()
		// A file that was not finished ends without the end of its zstd stream.
		data, err := io.ReadAll(dec)
		if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) {
			return err
		}
		stream := strings.TrimPrefix(filepath.Base(filepath.Dir(path)), "stream=")
		for _, text := range bytes.Split(bytes.TrimSuffix(data, []byte("\n")), []byte("\n")) {
			stamp, frame, ok := bytes.Cut(text, []byte("\t"))
			if !ok {
				return fmt.Errorf("%s has a line without a tab: %q", path, text)
			}
			w := written{stream: stream, whole: string(frame)}
			if w.recv, err = strconv.ParseInt(string(stamp), 10, 64); err != nil {
				return err
			}
			if err := json.Unmarshal(frame, &w); err != nil {
				return fmt.Errorf("%s has a line that is no JSON: %q", path, frame)
			}
			out = append(out, w)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// marketLines gives the objects that were written for each ticker.
func marketLines(t *testing.T, dir string) map[string][]string {
	t.Helper()
	out := map[string][]string{}
	for _, w := range readFiles(t, dir) {
		if w.Type != "market" {
			continue
		}
		var m struct {
			Ticker string `json:"ticker"`
		}
		if err := json.Unmarshal(w.Msg, &m); err != nil {
			t.Fatal(err)
		}
		out[m.Ticker] = append(out[m.Ticker], string(w.Msg))
	}
	return out
}
