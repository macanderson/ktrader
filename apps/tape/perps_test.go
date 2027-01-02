// The perpetual futures: an exchange of its own at Kalshi, with its own address and list.
package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestPerpetualFuturesHaveTheirOwnAddressAndEveryPublicChannel(t *testing.T) {
	set, _ := readSettings(func(string) string { return "" })
	lines, _ := plan(set)
	var channels []string
	found := 0
	for _, l := range lines {
		if onPerps(l.name) != (l.url == perpsURL && l.path == perpsPath) {
			t.Errorf("%s goes to %s and signs %s", l.name, l.url, l.path)
		}
		if !onPerps(l.name) {
			continue
		}
		found++
		for _, params := range l.channels {
			channels = append(channels, params["channels"].([]string)...)
		}
	}
	want := []string{"trade", "ticker", "market_lifecycle_v2", "auction", "exchange_status", "corporate_actions"}
	if found != 2 || !slices.Equal(channels, want) {
		t.Fatalf("%d lines with %v, want 2 with %v", found, channels, want)
	}
	set, _ = readSettings(func(name string) string { return map[string]string{"TAPE_PERPS": "false"}[name] })
	lines, _ = plan(set)
	if slices.ContainsFunc(lines, func(l *line) bool { return onPerps(l.name) }) {
		t.Fatal("TAPE_PERPS=false still records them")
	}
}

func TestTheListOfPerpetualFuturesDecidesWhichBooksAreFollowed(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/margin/markets" {
			t.Errorf("asked for %s", r.URL)
		}
		_, _ = w.Write([]byte(`{"markets":[{"ticker":"NEW"},{"ticker":"STAYS"}]}`))
	}))
	defer server.Close()
	l := newLine(perpsBooks, credentials{}, &pacer{})
	l.unlisted = &atomic.Int32{}
	l.unlisted.Store(1)
	if l.isWhole() {
		t.Error("whole before the list was read")
	}
	l.follow("STAYS", "ENDED")
	l.books.confirmed([]string{"STAYS", "ENDED"})
	ctx, stop := context.WithCancel(context.Background())
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		keepListingPerps(ctx, rest{client: server.Client(), url: server.URL, pace: &pacer{}}, time.Hour, l)
	}()
	for {
		l.mu.Lock()
		_, listed := l.books.want["NEW"]
		l.mu.Unlock()
		if listed {
			break
		}
		time.Sleep(time.Millisecond)
	}
	stop()
	<-stopped
	if left := l.listsUnread(); left != 0 {
		t.Errorf("%d lists left to read", left)
	}
	if got := l.books.missing(9); !slices.Equal(got, []string{"NEW"}) {
		t.Errorf("asks for %v", got)
	}
	if got := l.books.held(); !slices.Equal(got, []string{"STAYS"}) {
		t.Errorf("keeps %v", got)
	}
	if got := l.books.takeEnded(9); !slices.Equal(got, []string{"ENDED"}) {
		t.Errorf("takes out %v", got)
	}
}

func TestPerpetualFuturesThatAreSilentDoNotTakeTheSignOfLifeAway(t *testing.T) {
	started := time.Now().Add(-time.Hour)
	h := look(settings{dir: t.TempDir()}, started, []*line{newLine("perps", credentials{}, &pacer{})}, &store{})
	if slices.ContainsFunc(h.Problems, func(p string) bool { return strings.Contains(p, "perps") }) {
		t.Errorf("problems %v", h.Problems)
	}
	if !slices.Contains(h.Missing, "perps has had nothing for 1h0m0s") {
		t.Errorf("missing %v", h.Missing)
	}
}
