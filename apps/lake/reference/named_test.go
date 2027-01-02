package main

import (
	"fmt"
	"slices"
	"strings"
	"testing"
)

func TestBatchesKeepToKalshisHundredAndToAShortAddress(t *testing.T) {
	var names []string
	for i := range 250 {
		names = append(names, fmt.Sprintf("KXMADEUP-%03d", i))
	}
	got := batches(names)
	if len(got) != 3 || len(got[0]) != 100 || len(got[2]) != 50 {
		t.Fatalf("250 short names came in %d batches", len(got))
	}
	long := strings.Repeat("X", 1500)
	if got := batches([]string{long + "1", long + "2", long + "3"}); len(got) != 2 || len(got[0]) != 2 {
		t.Fatalf("three names of 1,500 letters came in %v batches", len(got))
	}
}

// One name that Kalshi refuses must not cost the others of its batch.
func TestANameThatKalshiRefusesIsFoundAndLeftOut(t *testing.T) {
	fake, _ := exchange(t)
	var want []string
	for i := range 40 {
		m := market(t, fmt.Sprintf("KXMADEUPBYNAME-%02d", i))
		fake.markets = append(fake.markets, m)
		want = append(want, m.name)
	}
	fake.spoiled["KXMADEUPBYNAME-17"] = true
	dir := t.TempDir()
	r := start(t, fake, dir, newClock())
	unknown, err := r.cover(t.Context(), want)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(unknown, []string{"KXMADEUPBYNAME-17"}) {
		t.Fatalf("cover names %v as unknown, want the one that Kalshi refuses", unknown)
	}
	have := marketLines(t, dir)
	for _, ticker := range want {
		if (len(have[ticker]) == 0) != (ticker == "KXMADEUPBYNAME-17") {
			t.Errorf("%s has %d lines", ticker, len(have[ticker]))
		}
	}
	var refused []string
	for _, w := range readFiles(t, dir) {
		if w.Event == "refused" {
			refused = append(refused, w.List)
		}
	}
	if !slices.Equal(refused, []string{"markets-named", "markets-old-named"}) {
		t.Fatalf("notes of refusals: %v", refused)
	}
}

func TestCoverAsksOnlyOnceForEachTicker(t *testing.T) {
	fake, traded := exchange(t)
	r := start(t, fake, t.TempDir(), newClock())
	unknown, err := r.cover(t.Context(), append(slices.Clone(traded), traded[0], " "+traded[1]+" ", ""))
	if err != nil || len(unknown) != 0 {
		t.Fatalf("unknown %v, error %v", unknown, err)
	}
	// 15 are served live in one request. Only the 5 of the archive are asked for there.
	archive := fake.requests("/historical/markets")
	if len(fake.requests("/markets")) != 1 || len(archive) != 2 || strings.Count(archive[0], "KXMADEUPOLD") != 5 || strings.Contains(archive[0], "KXTESTCOMBO") {
		t.Fatalf("asked %v", fake.asked)
	}
}
