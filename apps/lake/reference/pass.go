// Asking a list: whole, or only what changed. Every answer is on the disk before the state
// file says that it came, so a stop at any point costs the same rows twice and never a hole.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"net/url"
	"slices"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

// A list of changes is asked from this long before the last time. Kalshi's lists come from
// a cache and "can lag", so a change may show up late.
const overlap = 2 * time.Minute

type recorder struct {
	kalshi *rest
	out    *files
	state  *state
	now    func() time.Time
	// After this long a whole list is asked again. 0: never.
	wholeEvery time.Duration
	// Called with every object that was written. May be nil.
	seen func(kind string, object json.RawMessage)

	pages, lines, failures atomic.Int64

	mu sync.Mutex
	// For each list, the names of fields that an answer held beside the list.
	beside map[string][]string
}

// kept writes down the names of fields that an answer held beside its list, and says so
// once for each name: such a field is new, or one that nobody asked for.
func (r *recorder) kept(l list, beside map[string]json.RawMessage) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.beside == nil {
		r.beside = map[string][]string{}
	}
	for _, name := range slices.Sorted(maps.Keys(beside)) {
		if at, found := slices.BinarySearch(r.beside[l.name], name); !found {
			r.beside[l.name] = slices.Insert(r.beside[l.name], at, name)
			log.Printf("kalshi sends %q beside the list %s (%s): kept in notes of the event `unlisted`", name, l.name, l.path)
		}
	}
}

// unlisted gives, for each list, the names of the fields that Kalshi sent beside the list
// since this start.
func (r *recorder) unlisted() map[string][]string {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := map[string][]string{}
	for name, fields := range r.beside {
		out[name] = slices.Clone(fields)
	}
	return out
}

func (r *recorder) note(kind, event string, fields map[string]any) error {
	return r.out.write(streamOf[kind], r.now().UnixNano(), [][]byte{note(event, fields)})
}

// ask gets one page of l and writes it with a note that says what was asked. The page's
// cursor is "" after the last one.
func (r *recorder) ask(ctx context.Context, l list, more url.Values, cursor string) (page, error) {
	query := maps.Clone(l.query)
	maps.Copy(query, more)
	asked := query.Encode()
	said := map[string]any{"list": l.name, "path": l.path, "query": asked}
	if cursor != "" {
		query.Set("cursor", cursor)
	}
	got, err := r.kalshi.get(ctx, l.path, query)
	if err != nil {
		return page{}, err
	}
	p, err := readPage(got.body, l.field)
	if err != nil {
		return page{}, err
	}
	lines := make([][]byte, 0, len(p.objects)+1)
	for _, object := range p.objects {
		lines = append(lines, line(l.kind, l.path, got.sent, object))
	}
	said["rows"], said["more"] = len(p.objects), p.cursor != ""
	if beside := besideLine(l, asked, p.beside); beside != nil {
		lines = append(lines, beside)
	}
	lines = append(lines, note("page", said))
	if err := r.out.write(streamOf[l.kind], got.at, lines); err != nil {
		return page{}, err
	}
	r.kept(l, p.beside)
	r.pages.Add(1)
	r.lines.Add(int64(len(p.objects)))
	if r.seen != nil {
		for _, object := range p.objects {
			r.seen(l.kind, object)
		}
	}
	return p, nil
}

// every asks all pages of l, from `cursor` on. `turned` is called after each page but the
// last with the cursor of the next one. A cursor that comes back unchanged would go round
// for ever: it is an error, and `stuck` says so.
func (r *recorder) every(ctx context.Context, l list, more url.Values, cursor string, turned func(next string) error) (stuck bool, err error) {
	for {
		p, err := r.ask(ctx, l, more, cursor)
		if err != nil {
			return false, err
		}
		if p.cursor == "" {
			return false, nil
		}
		if p.cursor == cursor {
			return true, errors.New("kalshi gave the same cursor again")
		}
		cursor = p.cursor
		if turned != nil {
			if err := turned(cursor); err != nil {
				return false, err
			}
		}
	}
}

// wholeWait is how long a whole list rests after it failed `failures` times in a row: a
// minute, then twice as long each time, up to six hours. Without it a page that Kalshi
// refuses every time would bring the pages before it again every minute, for ever.
func wholeWait(failures int) time.Duration {
	return min(time.Minute<<min(failures-1, 20), 6*time.Hour)
}

// whole asks a list from where the last try stopped to its last page.
func (r *recorder) whole(ctx context.Context, l list) error {
	p := r.state.read(l.name)
	if p.Cursor == "" {
		p.Began = r.now().Unix()
		if err := r.state.change(l.name, func(q *progress) { q.Began, q.Cursor = p.Began, "" }); err != nil {
			return err
		}
	}
	stuck, err := r.every(ctx, l, nil, p.Cursor, func(next string) error {
		return r.state.change(l.name, func(q *progress) { q.Cursor = next })
	})
	if err != nil {
		if ctx.Err() == nil {
			var refused *refusal
			now := r.now().Unix()
			_ = r.state.change(l.name, func(q *progress) {
				if stuck || errors.As(err, &refused) {
					// This cursor leads nowhere. The next try starts at the first page.
					q.Cursor, q.Began = "", 0
				}
				q.fail(now)
			})
		}
		return r.failed(ctx, l, err)
	}
	return r.state.change(l.name, func(q *progress) { *q = progress{Whole: p.Began, Since: q.Since} })
}

// changed asks a list for what is newer than the last time that it was asked to its end.
func (r *recorder) changed(ctx context.Context, l list) error {
	began := r.now()
	from := time.Unix(max(r.state.read(l.name).Since, r.state.first()), 0).Add(-overlap)
	more := url.Values{l.since: {strconv.FormatInt(from.Unix(), 10)}}
	if _, err := r.every(ctx, l, more, "", nil); err != nil {
		return r.failed(ctx, l, err)
	}
	return r.state.change(l.name, func(q *progress) { q.Since = began.Unix() })
}

// failed writes down why a list stopped. A stop on our own wish is no failure.
func (r *recorder) failed(ctx context.Context, l list, err error) error {
	if ctx.Err() == nil {
		r.failures.Add(1)
		_ = r.note(l.kind, "failed", map[string]any{"list": l.name, "path": l.path, "why": err.Error()})
	}
	return fmt.Errorf("%s: %w", l.name, err)
}

// due is true for a whole list that was never finished, or long enough ago.
func (r *recorder) due(l list) bool {
	p := r.state.read(l.name)
	if r.now().Unix() < p.Retry {
		return false
	}
	if p.Whole == 0 || p.Cursor != "" {
		return true
	}
	return l.again && r.wholeEvery > 0 && r.now().Sub(time.Unix(p.Whole, 0)) >= r.wholeEvery
}

// wholeRound asks every whole list that is due, one after the other. The first error does
// not stop the others.
func (r *recorder) wholeRound(ctx context.Context) error {
	var problems []error
	for _, l := range wholeLists {
		if ctx.Err() != nil {
			break
		}
		if r.due(l) {
			problems = append(problems, r.whole(ctx, l))
		}
	}
	return errors.Join(problems...)
}

// changeRound asks every list of changes once, comboRound those of the combos.
func (r *recorder) changeRound(ctx context.Context) error { return r.allChanged(ctx, changeLists) }
func (r *recorder) comboRound(ctx context.Context) error  { return r.allChanged(ctx, comboLists) }

func (r *recorder) allChanged(ctx context.Context, lists []list) error {
	var problems []error
	for _, l := range lists {
		if ctx.Err() != nil {
			break
		}
		problems = append(problems, r.changed(ctx, l))
	}
	return errors.Join(problems...)
}
