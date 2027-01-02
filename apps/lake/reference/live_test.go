package main

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

func stone(t *testing.T, id string, start, end time.Time) thing {
	raw := madeUp(t, "milestone", "id", id)
	raw = strings.Replace(raw, `"start_date":"2026-12-31T18:00:00Z"`, `"start_date":"`+start.Format(time.RFC3339)+`"`, 1)
	if end.IsZero() {
		raw = strings.Replace(raw, `"end_date":"2026-12-31T21:30:00Z"`, `"end_date":null`, 1)
	} else {
		raw = strings.Replace(raw, `"end_date":"2026-12-31T21:30:00Z"`, `"end_date":"`+end.Format(time.RFC3339)+`"`, 1)
	}
	return thing{name: id, raw: raw, updated: 1, start: start}
}

func liveLines(t *testing.T, dir string) []string {
	var out []string
	for _, w := range readFiles(t, dir) {
		if w.Type == "live_data" {
			if w.stream != "live" || w.From != "/live_data/batch" {
				t.Fatalf("live data in stream %s from %s", w.stream, w.From)
			}
			out = append(out, string(w.Msg))
		}
	}
	return out
}

func TestOnlyGamesInPlayAreAskedAndOnlyNewDataIsWritten(t *testing.T) {
	fake, _ := exchange(t)
	c := newClock()
	now := c.now()
	fake.stones = []thing{
		stone(t, "game-in-play", now.Add(-time.Hour), now.Add(2*time.Hour)),
		stone(t, "game-tomorrow", now.Add(24*time.Hour), now.Add(27*time.Hour)),
		stone(t, "game-last-week", now.Add(-7*24*time.Hour), now.Add(-7*24*time.Hour+3*time.Hour)),
		stone(t, "race-without-end", now.Add(-3*time.Hour), time.Time{}),
	}
	score := func(points int) string {
		return strings.Replace(madeUp(t, "live_data", "milestone_id", "game-in-play"), `"home_points":14`, fmt.Sprintf(`"home_points":%d`, points), 1)
	}
	fake.live["game-in-play"] = score(14)
	dir := t.TempDir()
	r := start(t, fake, dir, c)
	games := &live{r: r, fast: 10 * time.Second, slow: 5 * time.Minute, games: map[string]*game{}}
	r.seen = games.see
	if err := games.fill(t.Context()); err != nil {
		t.Fatal(err)
	}
	round := func() {
		t.Helper()
		if err := games.round(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	round()
	asked := fake.requests("/live_data/batch")
	if len(asked) != 1 || asked[0] != "/live_data/batch?milestone_ids=game-in-play&milestone_ids=race-without-end" {
		t.Fatalf("asked %v, want the game in play and the race that has begun", asked)
	}
	if got := liveLines(t, dir); !slices.Equal(got, []string{score(14)}) {
		t.Fatalf("live lines %q", got)
	}

	// A second later nothing is due. Ten seconds later the same score comes back: no line.
	c.pass(time.Second)
	round()
	if got := len(fake.requests("/live_data/batch")); got != 1 {
		t.Fatalf("asked again after a second: %d requests", got)
	}
	c.pass(10 * time.Second)
	round()
	if got := len(fake.requests("/live_data/batch")); got != 2 {
		t.Fatalf("%d requests after ten seconds, want 2", got)
	}
	if got := liveLines(t, dir); len(got) != 1 {
		t.Fatalf("the same score was written again: %q", got)
	}

	// A touchdown.
	fake.mu.Lock()
	fake.live["game-in-play"] = score(21)
	fake.mu.Unlock()
	c.pass(10 * time.Second)
	round()
	if got := liveLines(t, dir); !slices.Equal(got, []string{score(14), score(21)}) {
		t.Fatalf("live lines %q, want both scores", got)
	}

	// A day later the game is long over: it is asked for no more, and forgotten.
	c.pass(24 * time.Hour)
	fake.mu.Lock()
	fake.asked = nil
	fake.mu.Unlock()
	round()
	asked = fake.requests("/live_data/batch")
	if len(asked) != 1 || strings.Contains(asked[0], "game-in-play") || !strings.Contains(asked[0], "game-tomorrow") {
		t.Fatalf("asked %v, want yesterday's game gone and today's there", asked)
	}
	if games.games["game-in-play"] != nil || games.games["game-last-week"] != nil {
		t.Fatal("games that are over are still remembered")
	}
}

func TestAGameIsAskedOftenWhileItMovesAndSeldomAfter(t *testing.T) {
	start := time.Date(2026, 12, 31, 18, 0, 0, 0, time.UTC)
	fast, slow := 10*time.Second, 5*time.Minute
	for _, c := range []struct {
		what               string
		end                time.Time
		at, changed        time.Duration
		want               time.Duration
		over, neverChanged bool
	}{
		{what: "an hour before", at: -time.Hour, neverChanged: true},
		{what: "four minutes before", at: -4 * time.Minute, want: fast, neverChanged: true},
		{what: "in the second hour", at: 90 * time.Minute, changed: 80 * time.Minute, want: fast},
		{what: "after seven quiet hours", at: 7 * time.Hour, changed: 3 * time.Hour, want: slow},
		{what: "in overtime after seven hours", at: 7 * time.Hour, changed: 7*time.Hour - time.Minute, want: fast},
		{what: "two days later, no end named", at: 49 * time.Hour, changed: 3 * time.Hour, over: true},
		{what: "an hour after its end", end: start.Add(3 * time.Hour), at: 4 * time.Hour, changed: 3 * time.Hour, want: fast},
		{what: "three hours after its end", end: start.Add(3 * time.Hour), at: 6*time.Hour + time.Minute, changed: 3 * time.Hour, over: true},
		{what: "a race of a year, in its fifth month", end: start.Add(365 * 24 * time.Hour), at: 150 * 24 * time.Hour, changed: 24 * time.Hour, want: slow},
	} {
		g := game{start: start, end: c.end}
		if !c.neverChanged {
			g.changed = start.Add(c.changed)
		}
		every, over := g.pace(start.Add(c.at), fast, slow)
		if every != c.want || over != c.over {
			t.Errorf("%s: asked every %s, over %v, want %s, %v", c.what, every, over, c.want, c.over)
		}
	}
}

func TestMoreThanAHundredGamesAreAskedInSeveralRequests(t *testing.T) {
	fake, _ := exchange(t)
	fake.pageSize = 1000
	c := newClock()
	now := c.now()
	for i := range 230 {
		id := fmt.Sprintf("game-%03d", i)
		fake.stones = append(fake.stones, stone(t, id, now.Add(-time.Hour), now.Add(time.Hour)))
		fake.live[id] = madeUp(t, "live_data", "milestone_id", id)
	}
	fake.spoiled["game-117"] = true
	dir := t.TempDir()
	r := start(t, fake, dir, c)
	games := &live{r: r, fast: 10 * time.Second, slow: 5 * time.Minute, games: map[string]*game{}}
	r.seen = games.see
	if err := games.fill(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := games.round(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := len(liveLines(t, dir)); got != 229 {
		t.Fatalf("%d games have live data, want all 230 but the one that Kalshi refuses", got)
	}
	for _, asked := range fake.requests("/live_data/batch") {
		if n := strings.Count(asked, "milestone_ids="); n > 100 {
			t.Fatalf("a request named %d milestones: Kalshi takes 100", n)
		}
	}
	// The one that Kalshi refuses is left alone for an hour, the others go on.
	c.pass(10 * time.Second)
	fake.mu.Lock()
	fake.asked = nil
	fake.mu.Unlock()
	if err := games.round(t.Context()); err != nil {
		t.Fatal(err)
	}
	asked := fake.requests("/live_data/batch")
	if len(asked) != 3 || strings.Contains(strings.Join(asked, " "), "game-117") {
		t.Fatalf("the next round took %d requests, want 3 without the refused game", len(asked))
	}
}

// A score is remembered as written only when the disk has it. Remembered before, a write
// that failed would lose that version for good: a final score never changes again.
func TestLiveDataThatDidNotReachTheDiskIsWrittenTheNextTime(t *testing.T) {
	fake, _ := exchange(t)
	c := newClock()
	now := c.now()
	fake.stones = []thing{stone(t, "game-in-play", now.Add(-time.Hour), now.Add(2*time.Hour))}
	final := madeUp(t, "live_data", "milestone_id", "game-in-play")
	fake.live["game-in-play"] = final
	dir := t.TempDir()
	r := start(t, fake, dir, c)
	games := &live{r: r, fast: 10 * time.Second, slow: 5 * time.Minute, games: map[string]*game{}}
	r.seen = games.see
	if err := games.fill(t.Context()); err != nil {
		t.Fatal(err)
	}
	// The disk is gone for one round: the folder for files is below a file.
	blocked := filepath.Join(t.TempDir(), "a-file")
	if err := os.WriteFile(blocked, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := r.out.rotate(0, true); err != nil {
		t.Fatal(err)
	}
	r.out.dir = filepath.Join(blocked, "below")
	if err := games.round(t.Context()); err == nil {
		t.Fatal("the line could not be written and the round says nothing")
	}
	if pages, lines := r.pages.Load(), r.lines.Load(); lines != 1 || pages != 1 {
		t.Fatalf("counted %d pages and %d lines: only the milestone of fill is on the disk", pages, lines)
	}
	r.out.dir = dir
	c.pass(11 * time.Second)
	if err := games.round(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := liveLines(t, dir); !slices.Equal(got, []string{final}) {
		t.Fatalf("after the disk came back the live data has these lines, want the one score: %q", got)
	}
	c.pass(11 * time.Second)
	if err := games.round(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := liveLines(t, dir); len(got) != 1 {
		t.Fatalf("the same score was written again: %q", got)
	}
}

// What an answer of live data holds beside its list is kept once, and again when it differs.
func TestWhatLiveDataHoldsBesideItsListIsKeptWhenItChanges(t *testing.T) {
	fake := newFakeKalshi(t)
	c := newClock()
	now := c.now()
	beside := `"field_of_tomorrow":1`
	fake.server.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fake.mu.Lock()
		defer fake.mu.Unlock()
		fmt.Fprintf(w, `{"live_datas":[{"milestone_id":"game-in-play","details":{"home_points":14}}],%s}`, beside)
	})
	dir := t.TempDir()
	r := start(t, fake, dir, c)
	games := &live{r: r, fast: 10 * time.Second, slow: 5 * time.Minute, games: map[string]*game{}}
	games.see("milestone", []byte(stone(t, "game-in-play", now.Add(-time.Hour), now.Add(2*time.Hour)).raw))
	kept := func() []string {
		var out []string
		for _, w := range readFiles(t, dir) {
			if w.Event == "unlisted" {
				out = append(out, w.whole)
			}
		}
		return out
	}
	for range 3 {
		if err := games.round(t.Context()); err != nil {
			t.Fatal(err)
		}
		c.pass(11 * time.Second)
	}
	first := `{"type":"tape","event":"unlisted","list":"live","path":"/live_data/batch","query":"","fields":{"field_of_tomorrow":1}}`
	if got := kept(); !slices.Equal(got, []string{first}) {
		t.Fatalf("three answers with the same field beside the list: %q, want one line %q", got, first)
	}
	fake.mu.Lock()
	beside = `"field_of_tomorrow":2`
	fake.mu.Unlock()
	if err := games.round(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := kept(); len(got) != 2 || !strings.Contains(got[1], `"field_of_tomorrow":2`) {
		t.Fatalf("the field changed: %q", got)
	}
	// Gone for one answer and back with the same value: that is a change too.
	for _, next := range []string{`"cursor":""`, `"field_of_tomorrow":2`} {
		fake.mu.Lock()
		beside = next
		fake.mu.Unlock()
		c.pass(11 * time.Second)
		if err := games.round(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	if got := kept(); len(got) != 3 || got[2] != got[1] {
		t.Fatalf("the field went and came back: %q", got)
	}
	if got := r.unlisted(); !reflect.DeepEqual(got, map[string][]string{"live": {"field_of_tomorrow"}}) {
		t.Fatalf("/health would name %v", got)
	}
}

// The list that starts live data, with a page that Kalshi refuses every time: tried ever more
// seldom, named by `/health`, and no reason to leave the games unasked that are known.
func TestTheListOfGamesThatKalshiRefusesIsTriedEverMoreSeldomAndHealthSaysSo(t *testing.T) {
	fake, _ := exchange(t)
	c := newClock()
	now := c.now()
	for i := range 4 {
		id := fmt.Sprintf("game-%d", i)
		fake.stones = append(fake.stones, stone(t, id, now.Add(-time.Hour), now.Add(48*time.Hour)))
		fake.live[id] = madeUp(t, "live_data", "milestone_id", id)
	}
	refuses := true
	fake.before = func(_ int, req *http.Request) (int, http.Header) {
		if refuses && req.URL.Path == "/milestones" && req.URL.Query().Has("cursor") {
			return http.StatusBadRequest, nil
		}
		return 0, nil
	}
	dir := t.TempDir()
	r := start(t, fake, dir, c)
	games := &live{r: r, fast: 10 * time.Second, slow: 5 * time.Minute, games: map[string]*game{}}
	r.seen = games.see
	h := &report{r: r, bucket: &store{}, games: games, behind: 30 * time.Minute, started: c.now()}
	firstPages := func() int {
		n := 0
		for _, asked := range fake.requests("/milestones") {
			if !strings.Contains(asked, "cursor=") {
				n++
			}
		}
		return n
	}
	// A round a minute, as main.go runs them, for a day.
	for minute := range 24 * 60 {
		_ = games.fillRound(t.Context())
		if minute == 0 {
			if err := games.round(t.Context()); err != nil {
				t.Fatal(err)
			}
			if got := len(liveLines(t, dir)); got != 3 {
				t.Fatalf("live data of %d games, want the 3 of the page that came", got)
			}
			if got := h.problems(c.now()); len(got) != 0 {
				t.Fatalf("one refusal is no alarm yet: %v", got)
			}
		}
		c.pass(time.Minute)
		h.caughtUp.Store(c.now().UnixNano())
	}
	if got := firstPages(); got < 10 || got > 14 {
		t.Fatalf("the first page was asked %d times in a day, want each try to wait twice as long as the one before, up to 6 hours", got)
	}
	if got := h.problems(c.now()); len(got) != 1 || !strings.Contains(got[0], "milestones-near") {
		t.Fatalf("no game of the refused page for a day: /health says %v", got)
	}
	fake.mu.Lock()
	refuses = false
	fake.mu.Unlock()
	c.pass(6 * time.Hour)
	h.caughtUp.Store(c.now().UnixNano())
	before := firstPages()
	for range 3 {
		if err := games.fillRound(t.Context()); err != nil {
			t.Fatal(err)
		}
		c.pass(time.Minute)
	}
	if got := firstPages(); got != before+1 || games.games["game-3"] == nil {
		t.Fatalf("Kalshi answers again: asked %d times, want once. Games: %d", got-before, len(games.games))
	}
	if got := h.problems(c.now()); len(got) != 0 {
		t.Fatalf("all is well again and /health says %v", got)
	}
}

// Live data names no event. Each line has those of its milestone beside Kalshi's object, as the milestone last had
// them, so that the lake can keep the row shut with the market that it is about.
func TestLiveDataNamesTheEventsOfItsMilestone(t *testing.T) {
	fake, _ := exchange(t)
	c := newClock()
	now := c.now()
	match := stone(t, "game-in-play", now.Add(-time.Hour), now.Add(2*time.Hour))
	nothing := stone(t, "about-nothing", now.Add(-time.Hour), now.Add(2*time.Hour))
	nothing.raw = strings.Replace(nothing.raw, `"related_event_tickers":["KXMADEUPGAME-26DEC31AB","KXMADEUPSPREAD-26DEC31AB"]`, `"related_event_tickers":null`, 1)
	nothing.raw = strings.Replace(nothing.raw, `"primary_event_tickers":["KXMADEUPGAME-26DEC31AB"]`, `"primary_event_tickers":[]`, 1)
	fake.stones = []thing{match, nothing}
	for _, id := range []string{"game-in-play", "about-nothing"} {
		fake.live[id] = madeUp(t, "live_data", "milestone_id", id)
	}
	dir := t.TempDir()
	r := start(t, fake, dir, c)
	games := &live{r: r, fast: 10 * time.Second, slow: 5 * time.Minute, games: map[string]*game{}}
	r.seen = games.see
	if err := games.fill(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := games.round(t.Context()); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"game-in-play":  `,"event_tickers":["KXMADEUPGAME-26DEC31AB","KXMADEUPSPREAD-26DEC31AB"],"msg":{`,
		"about-nothing": `,"event_tickers":[],"msg":{`,
	}
	for _, w := range readFiles(t, dir) {
		if w.Type != "live_data" {
			continue
		}
		for id, beside := range want {
			if strings.Contains(string(w.Msg), id) {
				if !strings.Contains(w.whole, beside) {
					t.Errorf("the line of %s is %s, wanted %s in it", id, w.whole, beside)
				}
				delete(want, id)
			}
		}
	}
	if len(want) != 0 {
		t.Errorf("no live data was written of %v", want)
	}
}
