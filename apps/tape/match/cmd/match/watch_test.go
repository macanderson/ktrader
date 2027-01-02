package main

import (
	"strings"
	"testing"
	"time"

	"github.com/macanderson/ktrader/apps/tape/match"
)

// What opened while nothing ran is no measure of the service. What it brought itself is.
func TestTheStateCountsWhatCameTooLateSinceTheFirstList(t *testing.T) {
	at := time.Unix(1798752600, 0).UTC()
	s := state{Started: at}
	s.take(match.Beat{Step: "whole", At: at.Add(time.Minute), Problem: "Kalshi's list: 503"})
	s.take(match.Beat{Step: "whole", At: at.Add(2 * time.Minute), Written: true, Rows: 40, New: 40, Late: 30, Longest: time.Hour})
	s.take(match.Beat{Step: "news", At: at.Add(3 * time.Minute), Written: true, Rows: 42, New: 2, Longest: -time.Hour})
	if s.New != 2 || s.Late != 0 || s.LongestMs != 0 || s.Problem != "" {
		t.Fatalf("%+v", s)
	}
	s.take(match.Beat{Step: "news", At: at.Add(4 * time.Minute), Written: true, Rows: 44, New: 2, Late: 1, Longest: 40 * time.Second})
	if s.New != 4 || s.Late != 1 || s.LongestMs != 40_000 || !s.LateAt.Equal(at.Add(4*time.Minute)) {
		t.Fatalf("%+v", s)
	}
	for after, want := range map[time.Duration][]string{
		5 * time.Minute:  nil,
		10 * time.Minute: {"no news"},
		48 * time.Minute: {"no whole list", "no news"},
	} {
		problems := s.problems(at.Add(after))
		if len(problems) != len(want) {
			t.Fatalf("after %s: %v", after, problems)
		}
		for i := range want {
			if !strings.HasPrefix(problems[i], want[i]) {
				t.Errorf("after %s: %v", after, problems)
			}
		}
	}
}
