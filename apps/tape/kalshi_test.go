package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"
)

func TestListsEveryPage(t *testing.T) {
	var asked []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.Query().Get("cursor")+"/"+r.URL.Query().Get("mve_filter"))
		if r.URL.Query().Get("cursor") == "" {
			fmt.Fprint(w, `{"markets":[{"ticker":"A"}],"cursor":"two"}`)
			return
		}
		fmt.Fprint(w, `{"markets":[{"ticker":"B"}],"cursor":""}`)
	}))
	defer server.Close()
	kalshi := rest{client: server.Client(), url: server.URL, pace: &pacer{every: time.Millisecond}}
	var got []string
	err := kalshi.listMarkets(context.Background(), "only", func(page []market) {
		for _, m := range page {
			got = append(got, m.Ticker)
		}
	})
	if err != nil || !slices.Equal(got, []string{"A", "B"}) || !slices.Equal(asked, []string{"/only", "two/only"}) {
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
