package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/service/s3"
)

func TestSettings(t *testing.T) {
	env := map[string]string{"REFERENCE_BUCKET": "a-bucket", "AWS_REGION": "us-east-2", "REFERENCE_DIR": "/var/lib/reference"}
	set, err := readSettings(func(name string) string { return env[name] })
	if err != nil {
		t.Fatal(err)
	}
	if set.spacing != 700*time.Millisecond || set.round != time.Minute || set.live != 10*time.Second || set.whole != 7*24*time.Hour || set.port != 8789 {
		t.Fatalf("the usual settings are %+v", set)
	}
	env["REFERENCE_SPACING_MS"], env["REFERENCE_WHOLE_DAYS"], env["REFERENCE_LIVE_SECONDS"] = "5", "many", "0"
	delete(env, "REFERENCE_BUCKET")
	_, err = readSettings(func(name string) string { return env[name] })
	if err == nil {
		t.Fatal("wrong settings were taken")
	}
	for _, name := range []string{"REFERENCE_BUCKET is missing", "REFERENCE_SPACING_MS must be a number from 50 to 60000", "REFERENCE_WHOLE_DAYS must be"} {
		if !strings.Contains(err.Error(), name) {
			t.Errorf("the error does not say %q: %v", name, err)
		}
	}
	if strings.Contains(err.Error(), "REFERENCE_LIVE_SECONDS") {
		t.Errorf("0 switches live data off and is no mistake: %v", err)
	}
}

type takesFiles struct{ keys []string }

func (b *takesFiles) PutObject(_ context.Context, in *s3.PutObjectInput, _ ...func(*s3.Options)) (*s3.PutObjectOutput, error) {
	b.keys = append(b.keys, *in.Bucket+"/"+*in.Key)
	return &s3.PutObjectOutput{}, nil
}

func TestAFinishedFileGoesToTheBucketBelowRestV1AndLeavesTheDisk(t *testing.T) {
	dir := t.TempDir()
	taker := &takesFiles{}
	bucket := &store{client: taker, bucket: "a-bucket", dir: dir, prefix: bucketPrefix, queue: make(chan string, 4)}
	out := &files{dir: dir, closed: bucket.add}
	at := time.Date(2026, 12, 31, 12, 0, 0, 7, time.UTC)
	if err := out.write("markets", at.UnixNano(), [][]byte{[]byte(`{}`)}); err != nil {
		t.Fatal(err)
	}
	if err := out.rotate(0, true); err != nil {
		t.Fatal(err)
	}
	close(bucket.queue)
	bucket.run(t.Context())
	if want := []string{"a-bucket/rest/v1/date=2026-12-31/hour=12/stream=markets/1798718400000000007.tsv.zst"}; !slices.Equal(taker.keys, want) {
		t.Fatalf("the bucket took %v, want %v", taker.keys, want)
	}
	left, _ := filepath.Glob(filepath.Join(dir, "date=*", "hour=*", "stream=*", "*"))
	if len(left) != 0 || bucket.waiting.Load() != 0 || bucket.waitingSince.Load() != 0 {
		t.Fatalf("after the bucket took it, the disk still has %v", left)
	}
}

func served(t *testing.T) (*fakeKalshi, *report, *httptest.Server, []string) {
	fake, traded := exchange(t)
	r := start(t, fake, t.TempDir(), newClock())
	h := &report{r: r, bucket: &store{}, behind: 30 * time.Minute}
	local := httptest.NewServer(h.pages(t.Context()))
	t.Cleanup(local.Close)
	return fake, h, local, traded
}

func TestReferenceCoverHandsTickersToTheRunningRecorder(t *testing.T) {
	_, h, local, traded := served(t)
	var out bytes.Buffer
	if code := askToCover(local.URL, strings.NewReader(strings.Join(traded, "\n")+"\n"), &out); code != 0 || out.Len() != 0 {
		t.Fatalf("every ticker is known: exit code %d, output %q", code, out.String())
	}
	have := marketLines(t, h.r.out.dir)
	for _, ticker := range traded {
		if len(have[ticker]) != 1 {
			t.Fatalf("%s has %d lines", ticker, len(have[ticker]))
		}
	}
	out.Reset()
	if code := askToCover(local.URL, strings.NewReader("KXNOBODYKNOWS-1\n"+traded[0]+"\n"), &out); code != 1 || out.String() != "KXNOBODYKNOWS-1\n" {
		t.Fatalf("one ticker is unknown: exit code %d, output %q", code, out.String())
	}
}

func TestReferenceCoverSaysWhenKalshiCannotBeAsked(t *testing.T) {
	fake, _, local, traded := served(t)
	// Kalshi's answer is no JSON: nothing can be said about any ticker.
	fake.server.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("<html>")) })
	var out bytes.Buffer
	if code := askToCover(local.URL, strings.NewReader(traded[0]+"\n"), &out); code != 1 || out.Len() != 0 {
		t.Fatalf("exit code %d, output %q: an error must not look like a list of unknown tickers", code, out.String())
	}
	local.Close()
	if code := askToCover(local.URL, strings.NewReader(traded[0]+"\n"), &out); code != 1 {
		t.Fatalf("no recorder runs and the exit code is %d", code)
	}
}

func TestHealthTurnsBadWhenChangesStopComing(t *testing.T) {
	_, h, local, _ := served(t)
	ask := func() (int, map[string]any) {
		res, err := http.Get(local.URL + "/health")
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var body map[string]any
		if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		return res.StatusCode, body
	}
	if code, body := ask(); code != 200 || body["ok"] != true {
		t.Fatalf("just started: %d %v", code, body)
	}
	now := time.Now()
	h.started = now.Add(-31 * time.Minute)
	if code, body := ask(); code != 503 || !strings.Contains(body["problems"].([]any)[0].(string), "no round of changes") {
		t.Fatalf("no round for 31 minutes: %d %v", code, body)
	}
	h.caughtUp.Store(now.Add(-time.Minute).UnixNano())
	if code, _ := ask(); code != 200 {
		t.Fatalf("a round ended a minute ago: %d", code)
	}
	// A round of the combos may take hours, and not days.
	h.combosBehind = 6 * time.Hour
	if code, _ := ask(); code != 200 {
		t.Fatalf("no round of the combos for half an hour is no problem: %d", code)
	}
	h.combosCaughtUp.Store(now.Add(-7 * time.Hour).UnixNano())
	if code, body := ask(); code != 503 || !strings.Contains(body["problems"].([]any)[0].(string), "the combos' changes") {
		t.Fatalf("no round of the combos for seven hours: %d %v", code, body)
	}
	h.combosCaughtUp.Store(now.UnixNano())
	h.bucket.waiting.Store(3)
	h.bucket.waitingSince.Store(now.Add(-31 * time.Minute).UnixNano())
	if code, body := ask(); code != 503 || !strings.Contains(body["problems"].([]any)[0].(string), "3 files wait for the bucket") {
		t.Fatalf("files wait for 31 minutes: %d %v", code, body)
	}
	if _, err := os.Stat(filepath.Join(h.r.out.dir, stateFile)); err != nil {
		t.Fatal(err)
	}
}
