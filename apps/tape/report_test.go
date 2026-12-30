package main

import (
	"slices"
	"testing"
	"time"
)

func TestABucketThatTakesNothingShowsInHealth(t *testing.T) {
	now := time.Now()
	for _, c := range []struct {
		name          string
		waiting       int64
		started, took time.Duration
		says          string
	}{
		{"it refuses", 3, 2 * time.Hour, 11*time.Minute + 30*time.Second, "the bucket has taken no file for 11 minutes, and 3 wait"},
		{"it never took one", 1, 20*time.Minute + 30*time.Second, 0, "the bucket has taken no file for 20 minutes, and 1 wait"},
		{"it is on time", 3, 2 * time.Hour, time.Minute, ""},
		{"nothing waits", 0, 2 * time.Hour, time.Hour, ""},
		{"it has just started", 9, time.Minute, 0, ""},
	} {
		bucket := &store{}
		bucket.waiting.Store(c.waiting)
		if c.took > 0 {
			bucket.took.Store(now.Add(-c.took).UnixNano())
		}
		found := slices.DeleteFunc(look(settings{}, now.Add(-c.started), nil, bucket).Problems,
			func(problem string) bool { return problem[:len("the bucket")] != "the bucket" })
		if c.says == "" && len(found) > 0 || c.says != "" && !slices.Equal(found, []string{c.says}) {
			t.Errorf("%s: health says %q", c.name, found)
		}
	}
}
