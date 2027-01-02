package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync/atomic"
	"testing"
	"time"
)

func TestListsEveryPage(t *testing.T) {
	var asked []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.Query().Get("cursor")+"/"+r.URL.Query().Get("mve_filter")+"/"+r.URL.Query().Get("status"))
		if r.URL.Query().Get("cursor") == "" {
			fmt.Fprint(w, `{"markets":[{"ticker":"A"}],"cursor":"two"}`)
			return
		}
		fmt.Fprint(w, `{"markets":[{"ticker":"B"}],"cursor":""}`)
	}))
	defer server.Close()
	kalshi := rest{client: server.Client(), url: server.URL, pace: &pacer{every: time.Millisecond}}
	var got []string
	err := kalshi.listMarkets(context.Background(), "unopened", "only", func(page []market) {
		for _, m := range page {
			got = append(got, m.Ticker)
		}
	})
	if err != nil || !slices.Equal(got, []string{"A", "B"}) || !slices.Equal(asked, []string{"/only/unopened", "two/only/unopened"}) {
		t.Fatalf("got %v, asked %v, %v", got, asked, err)
	}
}

func TestAllListsShareOnePace(t *testing.T) {
	p := &pacer{every: time.Hour}
	if !p.wait(context.Background()) {
		t.Fatal("the first turn waits")
	}
	ended, cancel := context.WithCancel(context.Background())
	cancel()
	for range 2 {
		if p.wait(ended) {
			t.Fatal("a second turn came at once")
		}
	}
	if ahead := time.Until(p.next); ahead < 2*time.Hour {
		t.Fatalf("turns do not queue: %s", ahead)
	}
}

// A market that was made before the recorder started is in no news. When only open ones were
// listed, a 15-minute window was followed up to ten minutes after it had opened.
func TestAMarketIsFollowedBeforeItOpens(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `{"markets":[{"ticker":"%s"}],"cursor":""}`, r.URL.Query().Get("status"))
	}))
	defer server.Close()
	kalshi := rest{client: server.Client(), url: server.URL, pace: &pacer{every: time.Millisecond}}
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	l := newLine("books-00", credentials{}, &pacer{})
	var asked []string
	var unlisted atomic.Int32
	unlisted.Store(2)
	keepListing(ctx, kalshi, "exclude", time.Hour, func(ticker string) *line {
		asked = append(asked, ticker)
		if len(asked) == 2 {
			stop()
		}
		return l
	}, &unlisted)
	if !slices.Equal(asked, []string{"open", "unopened"}) {
		t.Fatalf("followed %v", asked)
	}
}

// Kalshi sends no news when a market goes from unopened to open, so only the list of open
// markets says that one it turned down before can be asked for again.
func TestTheListOfOpenMarketsAsksAgainForARefusedOne(t *testing.T) {
	served := "unopened"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("status") == served {
			fmt.Fprint(w, `{"markets":[{"ticker":"NEW"},{"ticker":"HELD"}],"cursor":""}`)
			return
		}
		fmt.Fprint(w, `{"markets":[],"cursor":""}`)
	}))
	defer server.Close()
	kalshi := rest{client: server.Client(), url: server.URL, pace: &pacer{}}
	l := newLine("books-00", credentials{}, &pacer{})
	round := func() []string {
		ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		keepListing(ctx, kalshi, "exclude", time.Hour, func(ticker string) *line {
			if ticker == "HELD" {
				stop()
			}
			return l
		}, new(atomic.Int32))
		return l.books.missing(9)
	}

	l.follow("NEW", "HELD")
	l.books.confirmed([]string{"HELD"})
	l.books.refuse("NEW")
	if got := round(); len(got) != 0 {
		t.Fatalf("the list of unopened markets asks for %v", got)
	}
	served = "open"
	if got := round(); !slices.Equal(got, []string{"NEW"}) {
		t.Fatalf("the list of open markets asks for %v", got)
	}
}

func TestAnAnswerWithoutAnyOpenMarketIsNoListThatWasRead(t *testing.T) {
	asked := 0
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if asked++; asked == 4 {
			stop()
		}
		fmt.Fprint(w, `{}`)
	}))
	defer server.Close()
	var unlisted atomic.Int32
	unlisted.Store(1)
	keepListing(ctx, rest{client: server.Client(), url: server.URL, pace: &pacer{every: time.Millisecond}}, "only", time.Millisecond,
		func(string) *line { return nil }, &unlisted)
	if unlisted.Load() != 1 {
		t.Error("an empty answer counts as the list of every market")
	}
}
