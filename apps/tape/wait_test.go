package main

import (
	"testing"
	"time"
)

func TestTheWaitDoublesUpToItsLongestAndHasARandomPart(t *testing.T) {
	for _, c := range []struct {
		failures int
		part     float64
		want     time.Duration
	}{
		{1, 0, time.Second}, {2, 0, 2 * time.Second}, {5, 0, 16 * time.Second},
		{6, 0, longestWait}, {1_000_000, 0, longestWait},
		{1, 0.5, 1500 * time.Millisecond}, {1_000_000, 1, 2 * longestWait},
	} {
		if got := waitAfter(c.failures, time.Second, c.part); got != c.want {
			t.Errorf("after %d failures with a random part of %g: %s, want %s", c.failures, c.part, got, c.want)
		}
	}
}

func TestRefusalsThatComeTogetherCountOnce(t *testing.T) {
	var p patience
	now := time.Unix(1_800_000_000, 0)
	if p.left(now) > 0 {
		t.Fatal("waits before any refusal")
	}
	if got := p.refused(now, time.Second, 0); got != time.Second {
		t.Fatalf("the first wait is %s", got)
	}
	// The answer to a command that was already on its way.
	half := now.Add(500 * time.Millisecond)
	if got := p.refused(half, time.Second, 0); got != 500*time.Millisecond || p.refusals != 1 {
		t.Fatalf("%s left after %d refusals in a row", got, p.refusals)
	}
	now = now.Add(time.Second)
	if got := p.refused(now, time.Second, 0); got != 2*time.Second {
		t.Fatalf("the second wait is %s", got)
	}
	p.accepted()
	if got := p.left(now); got != 2*time.Second {
		t.Fatalf("a command that was taken cut the wait to %s", got)
	}
	if got := p.refused(now.Add(2*time.Second), time.Second, 0); got != time.Second {
		t.Fatalf("a new row begins with %s", got)
	}
}
