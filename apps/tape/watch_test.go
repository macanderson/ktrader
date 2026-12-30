package main

import (
	"slices"
	"testing"
	"time"
)

func wellRecorder() health {
	return health{Markets: 95, Wanted: 100, Lines: []lineReport{
		{Name: "books-00", QuietMs: 1000}, {Name: "trades"}, {Name: "ticker"},
		// These rest for long stretches.
		{Name: "life", QuietMs: 3_600_000}, {Name: "index", QuietMs: 3_600_000},
	}}
}

func TestWhatStopsARecorderThatIsConnected(t *testing.T) {
	started := time.Unix(1_800_000_000, 0)
	now := started.Add(time.Hour)
	if got := stalls(now, started, wellRecorder()); got != nil {
		t.Fatalf("rings for a recorder that is well: %v", got)
	}
	for name, step := range map[string]struct {
		change func(*health)
		want   string
	}{
		"a stream that fell silent": {func(h *health) { h.Lines[0].QuietMs = 240_000 }, "books-00 has had nothing for 4m0s"},
		"no list":                   {func(h *health) { h.Markets, h.Wanted = 0, 0 }, "no market is listed"},
		"missing books":             {func(h *health) { h.Markets = 89 }, "only 89 of 100 markets have a book"},
	} {
		h := wellRecorder()
		step.change(&h)
		if got := stalls(now, started, h); !slices.Equal(got, []string{step.want}) {
			t.Errorf("%s: %v, want %q", name, got, step.want)
		}
		if got := stalls(started.Add(time.Minute), started, h); got != nil {
			t.Errorf("%s: rings while the process is still starting: %v", name, got)
		}
	}
}

func TestWhatKalshiRefusesDoesNotTakeTheSignOfLifeAway(t *testing.T) {
	started := time.Unix(1_800_000_000, 0)
	h := wellRecorder()
	h.Lines[1] = lineReport{Name: "trades", QuietMs: 3_600_000, ChannelRefused: true}
	h.Markets, h.Refused = 80, 15
	if got := stalls(started.Add(time.Hour), started, h); got != nil {
		t.Fatalf("a refusal hides a later stop: %v", got)
	}
	want := []string{"trades was refused by Kalshi", "Kalshi refuses 15 of 100 markets"}
	if got := refusals(h); !slices.Equal(got, want) {
		t.Fatalf("%v, want %v", got, want)
	}
	if got := refusals(wellRecorder()); got != nil {
		t.Fatalf("a recorder that gets everything is missing %v", got)
	}
}

func TestAConnectionThatIsNearlyFullIsNamedBeforeKalshiRefuses(t *testing.T) {
	h := wellRecorder()
	h.Lines[0].Want = 450_000
	if got := refusals(h); got != nil {
		t.Fatalf("rings with room left: %v", got)
	}
	h.Lines[0].Want = 450_001
	want := []string{"books-00 is nearly full with 450001 markets: raise TAPE_BOOK_CONNECTIONS"}
	if got := refusals(h); !slices.Equal(got, want) {
		t.Fatalf("%v, want %v", got, want)
	}
}

func TestHealthSaysWhatStopped(t *testing.T) {
	h := look(settings{dir: t.TempDir()}, time.Now().Add(-time.Hour), []*line{newLine("trades", credentials{}, &pacer{})}, &store{})
	for _, want := range []string{"trades has had nothing for 1h0m0s", "no market is listed"} {
		if !slices.Contains(h.Problems, want) {
			t.Errorf("health %v, want %q", h.Problems, want)
		}
	}
}
