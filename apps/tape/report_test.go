package main

import (
	"os"
	"slices"
	"testing"
	"time"
)

// The disk of the machine that runs the tests must not decide them: with less than 15% free, every test
// that asks for a healthy recorder failed. The tests have half a disk, and one below reads the real one.
func TestMain(m *testing.M) {
	freeDisk = func(string) (float64, bool) { return 50, true }
	os.Exit(m.Run())
}

func TestADiskThatFillsUpShowsInHealth(t *testing.T) {
	stood := freeDisk
	defer func() { freeDisk = stood }()
	for _, c := range []struct {
		free  float64
		known bool
		says  string
	}{
		{14.4, true, "the disk has 14% left"},
		{15, true, ""},
		{90, true, ""},
		// The system does not tell: nothing is known, so nothing is said.
		{0, false, ""},
	} {
		freeDisk = func(dir string) (float64, bool) {
			if dir != "/files" {
				t.Errorf("the disk of %q was asked for, want the folder of the files", dir)
			}
			return c.free, c.known
		}
		h := look(settings{dir: "/files"}, time.Now(), nil, &store{})
		if c.says == "" && !h.OK || c.says != "" && !slices.Equal(h.Problems, []string{c.says}) {
			t.Errorf("%v%% free, known %t: health says %q", c.free, c.known, h.Problems)
		}
		if c.known && h.FreePct != c.free {
			t.Errorf("the page shows %v%% free, want %v", h.FreePct, c.free)
		}
	}
	// The real one, on a folder that is there and on one that is not.
	if free, known := diskOf(t.TempDir()); !known || free < 0 || free > 100 {
		t.Errorf("the system says %v%% free, known %t", free, known)
	}
	if _, known := diskOf("/no/such/folder"); known {
		t.Error("a folder that is not there has a disk")
	}
}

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

// The upgrade of one node waits for this of the other.
func TestThePageSaysWhichConnectionsLackBooks(t *testing.T) {
	trades, books := newLine("trades", credentials{}, &pacer{}), newLine("books-00", credentials{}, &pacer{})
	trades.stats.connected.Store(true)
	books.stats.connected.Store(true)
	books.follow("A")
	page := func() []string { return look(settings{}, time.Now(), []*line{trades, books}, &store{}).Lacking }
	if got := page(); !slices.Equal(got, []string{"books-00"}) {
		t.Errorf("before every book is there: %v lack some, wanted books-00", got)
	}
	books.whole = true
	if got := page(); len(got) != 0 {
		t.Errorf("with every book: %v lack some", got)
	}
	trades.stats.channelsRefused.Store(1)
	if got := page(); !slices.Equal(got, []string{"trades"}) {
		t.Errorf("with a channel that Kalshi does not give: %v, wanted trades", got)
	}
	trades.stats.channelsRefused.Store(0)
	// A break of the perpetual futures is a break. Away for long, Kalshi has closed them.
	perps := newLine("perps-books", credentials{}, &pacer{})
	for ago, lacking := range map[time.Duration]int{time.Minute: 1, time.Hour: 0} {
		perps.stats.left.Store(time.Now().Add(-ago).UnixNano())
		if got := look(settings{}, time.Now(), []*line{perps}, &store{}).Lacking; len(got) != lacking {
			t.Errorf("perpetual futures away for %s: %v lack some", ago, got)
		}
	}
	trades.stats.connected.Store(false)
	if got := page(); !slices.Equal(got, []string{"trades"}) {
		t.Errorf("with a connection down: %v, wanted trades", got)
	}
}
