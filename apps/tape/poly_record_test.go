package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/klauspost/compress/zstd"
)

// written looks at every file of a stream that is on the disk. One can be renamed or sent while it
// looks, and one that is being written has no end: what can be read of it counts.
func written(t *testing.T, dir, stream, part string) bool {
	t.Helper()
	files, _ := filepath.Glob(filepath.Join(dir, "*", "*", "stream="+stream, "*"))
	return slices.ContainsFunc(files, func(path string) bool {
		file, err := os.Open(path)
		if err != nil {
			return false
		}
		defer file.Close()
		unzip, err := zstd.NewReader(file)
		if err != nil {
			return false
		}
		defer unzip.Close()
		text, _ := io.ReadAll(unzip)
		return strings.Contains(string(text), part)
	})
}

// The whole of `tape poly` against stand-ins for Polymarket and the bucket: each stream in the
// bucket under its name, and a restart that goes on with what was followed.
func TestEveryStreamOfPolymarketIsInTheBucketUnderItsName(t *testing.T) {
	var mu sync.Mutex
	sent := map[string]string{}
	bucket := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		unzip, err := zstd.NewReader(r.Body)
		if err != nil {
			t.Error(err)
			return
		}
		defer unzip.Close()
		text, err := io.ReadAll(unzip)
		if err != nil {
			t.Errorf("%s: %v", r.URL.Path, err)
		}
		mu.Lock()
		defer mu.Unlock()
		sent[r.URL.Path] += string(text)
	}))
	defer bucket.Close()
	t.Setenv("AWS_ENDPOINT_URL", bucket.URL)
	t.Setenv("AWS_ACCESS_KEY_ID", "made-up")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "made-up")

	book := func(asset string) string {
		return `[{"event_type":"book","market":"m","asset_id":"` + asset + `","bids":[],"asks":[],"timestamp":"1","hash":""}]`
	}
	channel := polymarket(t, func(ctx context.Context, conn *websocket.Conn, _ int) {
		answerPings(ctx, conn, func(command string) {
			for _, asset := range commandOf(t, command).Assets {
				polySay(ctx, conn, book(asset))
			}
		})
	})
	event := gammaEvent("1", conditionA, "")
	events, _ := gamma(t, func() [][]string { return [][]string{{event}} })
	dir := t.TempDir()
	list := filepath.Join(t.TempDir(), "match.jsonl")
	set := polySettings{bucket: "b", region: "us-east-2", dir: dir, match: list, perLine: 200, channel: channel, events: events}

	// run records until the book and the event are on the disk, and gives each stream as it is in the bucket.
	key := regexp.MustCompile(`^/b/poly/v1/date=\d{4}-\d\d-\d\d/hour=\d\d/stream=([a-z0-9-]+)/\d+\.tsv\.zst$`)
	has := func(stream, part string) bool {
		if written(t, dir, stream, part) {
			return true
		}
		// A file that ended at a full five minutes is in the bucket already.
		mu.Lock()
		defer mu.Unlock()
		for path, text := range sent {
			if strings.Contains(path, "stream="+stream+"/") && strings.Contains(text, part) {
				return true
			}
		}
		return false
	}
	run := func() map[string]string {
		t.Helper()
		ctx, stop := context.WithCancel(context.Background())
		defer stop()
		ended := make(chan error, 1)
		go func() { ended <- recordPolyUntil(ctx, set) }()
		untilIt(t, "the book and the event are written", func() bool {
			return has("poly-00", book(assetA1)) && has(polyEvents, event)
		})
		stop()
		select {
		case err := <-ended:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(30 * time.Second):
			t.Fatal("it does not end")
		}
		mu.Lock()
		defer mu.Unlock()
		streams := map[string]string{}
		for path, text := range sent {
			name := key.FindStringSubmatch(path)
			if name == nil {
				t.Fatalf("a file went to %s", path)
			}
			streams[name[1]] += text
		}
		clear(sent)
		return streams
	}
	check := func(streams map[string]string) {
		t.Helper()
		if len(streams) != 4 {
			t.Fatalf("the bucket has the streams %v", streams)
		}
		for stream, want := range map[string]string{"poly-00": book(assetA1), polyEvents: event, polyMatch: `"kalshi_ticker":"KXMADEUP-1"`, "poly-whole-00": `"event":"stopped"`} {
			if !strings.Contains(streams[stream], want) {
				t.Fatalf("%s is not in %s: %q", want, stream, streams[stream])
			}
		}
	}
	a, b := matched(conditionA, assetA1, time.Now().Add(-time.Minute)), matched(conditionB, assetB1, time.Now().Add(time.Hour))
	writeList(t, list, a)
	check(run())

	// Kalshi has closed and the recorder starts again: the market still awaits its result.
	writeList(t, list, b)
	check(run())
}
