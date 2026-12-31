package main

import (
	"fmt"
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
