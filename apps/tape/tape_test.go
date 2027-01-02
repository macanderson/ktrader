package main

import (
	"bytes"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	rand2 "math/rand/v2"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/klauspost/compress/zstd"
)

func TestHolesCountPerSubscription(t *testing.T) {
	s := sequences{}
	for _, step := range []struct{ sid, seq, missing int64 }{
		{1, 5, 0}, {1, 6, 0}, {2, 1, 0}, {1, 9, 2}, {1, 8, 0}, {1, 10, 0}, {0, 3, 0}, {2, 2, 0},
	} {
		if got := s.see(step.sid, step.seq); got != step.missing {
			t.Fatalf("sid %d seq %d: %d missing, want %d", step.sid, step.seq, got, step.missing)
		}
	}
}

func TestAskForWhatIsMissingOnly(t *testing.T) {
	b := newBooks()
	for _, ticker := range []string{"A", "B", "C"} {
		b.add(ticker)
	}
	if got := len(b.missing(2)); got != 2 {
		t.Fatalf("a batch of %d, want 2", got)
	}
	b.drop("C")
	b.confirmed([]string{"A", "C"})
	b.refuse("B")
	if got := b.missing(9); len(got) != 0 {
		t.Fatalf("asks for %v again", got)
	}
	if got := b.held(); len(got) != 1 || got[0] != "A" {
		t.Fatalf("holds %v: a market that ended on the way must stay out", got)
	}
	b.disconnected()
	if got := len(b.missing(9)); got != 2 {
		t.Fatalf("asks for %d after a reconnect, want both", got)
	}
}

// A list that is kept must say the same as a walk over every market, whatever happens.
func TestTheListOfMissingMarketsKeepsUpWithEveryChange(t *testing.T) {
	b := newBooks()
	random := rand2.New(rand2.NewPCG(1, 2))
	for step := range 20_000 {
		ticker := string(rune('A' + random.IntN(20)))
		switch random.IntN(8) {
		case 0, 1:
			b.add(ticker)
		case 2:
			b.drop(ticker)
		case 3, 4:
			b.confirmed(b.missing(3))
		case 5:
			b.refuse(ticker)
		case 6:
			b.retry(ticker)
		case 7:
			if random.IntN(20) == 0 {
				b.disconnected()
			}
		}
		var walked []string
		for ticker := range b.want {
			if b.isMissing(ticker) {
				walked = append(walked, ticker)
			}
		}
		listed := b.missing(100)
		slices.Sort(walked)
		slices.Sort(listed)
		if !slices.Equal(walked, listed) {
			t.Fatalf("step %d: lists %v, but %v are missing", step, listed, walked)
		}
	}
}

func TestMarketsStayOnTheirConnectionAndSpread(t *testing.T) {
	counts := make([]int, 8)
	for i := range 8000 {
		ticker := "KXTEST-" + time.Duration(i).String()
		if shardOf(ticker, 8) != shardOf(ticker, 8) {
			t.Fatal("moved")
		}
		counts[shardOf(ticker, 8)]++
	}
	for shard, n := range counts {
		if n < 700 || n > 1300 {
			t.Fatalf("connection %d has %d of 8000", shard, n)
		}
	}
}

func read(t *testing.T, path string) (string, error) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	dec, err := zstd.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	defer dec.Close()
	text, err := io.ReadAll(dec)
	return string(text), err
}

func TestSegmentsRotateAndKeepEveryByte(t *testing.T) {
	dir := t.TempDir()
	var closed []string
	w := &tapeWriter{dir: dir, stream: "trades", closed: func(path string) { closed = append(closed, path) },
		now: func() time.Time { return time.Unix(0, 1798606800004000000) }}
	start := time.Date(2026, 12, 30, 4, 59, 59, 0, time.UTC).UnixNano()
	for _, f := range []frame{{start, []byte(`{"a":1}`)}, {start + int64(time.Second), []byte(`{"b":"é"}`)}} {
		if err := w.write(f); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.close(); err != nil {
		t.Fatal(err)
	}
	if len(closed) != 2 || !strings.Contains(closed[0], "hour=04/stream=trades/") || !strings.Contains(closed[1], "hour=05/") {
		t.Fatalf("closed %v", closed)
	}
	if text, err := read(t, closed[1]); err != nil || text != "1798606800000000000\t{\"b\":\"é\"}\n1798606800004000000\t{\"event\":\"saved\",\"lines\":1,\"type\":\"tape\",\"upto\":1798606800000000000}\n" {
		t.Fatalf("read %q, %v", text, err)
	}
}

// The note of the clock can overtake a frame that was received before it and waits in the queue.
func TestANoteFromElsewhereDoesNotSayThatEverythingBeforeItIsSaved(t *testing.T) {
	var closed []string
	w := &tapeWriter{dir: t.TempDir(), stream: "trades", closed: func(path string) { closed = append(closed, path) }}
	start := time.Date(2026, 12, 30, 5, 0, 0, 0, time.UTC)
	for _, err := range []error{w.write(frame{start.UnixNano(), []byte(`{"a":1}`)}), w.aside(note(start.Add(time.Millisecond), "clock", nil)), w.close()} {
		if err != nil {
			t.Fatal(err)
		}
	}
	if text, err := read(t, closed[0]); err != nil || !strings.Contains(text, fmt.Sprintf(`"upto":%d`, start.UnixNano())) {
		t.Errorf("%v, and the file says %s", err, text)
	}
	if err := w.aside(note(start, "clock", nil)); err != nil {
		t.Fatal(err)
	}
	if err := w.close(); err != nil {
		t.Fatal(err)
	}
	if text, err := read(t, closed[1]); err != nil || strings.Contains(text, "upto") {
		t.Errorf("no message was saved, and the file says %s (%v)", text, err)
	}
}

func TestACrashKeepsWhatWasSynced(t *testing.T) {
	dir := t.TempDir()
	w := &tapeWriter{dir: dir, stream: "ticker", closed: func(string) { t.Fatal("not closed") }}
	at := time.Date(2026, 12, 30, 5, 0, 0, 0, time.UTC).UnixNano()
	if err := w.write(frame{at, []byte("{}")}); err != nil {
		t.Fatal(err)
	}
	if err := w.syncIfDue(at + int64(syncEvery)); err != nil {
		t.Fatal(err)
	}
	found, err := recoverSegments(dir)
	if err != nil || len(found) != 1 || !strings.HasSuffix(found[0], cutEnd) {
		t.Fatalf("found %v, %v", found, err)
	}
	if text, _ := read(t, found[0]); text != "1798606800000000000\t{}\n" {
		t.Fatalf("read %q", text)
	}
}

// Every line has a time of receipt and, in the first `saved` after it, the time when the disk had it. A quiet
// stream says nothing: a note about a note would never end.
func TestTheTapeSaysWhenItsLinesWereSaved(t *testing.T) {
	var closed string
	clock := time.Date(2026, 12, 30, 5, 0, 0, 0, time.UTC)
	w := &tapeWriter{dir: t.TempDir(), stream: "trades", closed: func(path string) { closed = path },
		now: func() time.Time { return clock.Add(3 * time.Millisecond) }}
	at := func(ms int) int64 { return clock.Add(time.Duration(ms) * time.Millisecond).UnixNano() }
	do := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	do(w.write(frame{at(0), []byte(`{"n":1}`)}))
	do(w.write(frame{at(10), []byte(`{"n":2}`)}))
	for second := 1; second < 5; second++ {
		do(w.syncIfDue(at(second * 1000)))
	}
	do(w.write(frame{at(5500), []byte(`{"n":3}`)}))
	do(w.write(frame{at(5600), []byte(`{"n":4}`)}))
	do(w.close())
	text, err := read(t, closed)
	do(err)
	var got []string
	for _, line := range strings.Split(strings.TrimSpace(text), "\n") {
		_, body, _ := strings.Cut(line, "\t")
		var row struct {
			N, Lines, Upto int64
		}
		do(json.Unmarshal([]byte(body), &row))
		if row.N > 0 {
			got = append(got, fmt.Sprint(row.N))
		} else {
			got = append(got, fmt.Sprintf("%d lines to %d", row.Lines, (row.Upto-at(0))/1e6))
		}
	}
	want := []string{"1", "2", "2 lines to 10", "3", "1 lines to 5500", "4", "1 lines to 5600"}
	if !slices.Equal(got, want) {
		t.Errorf("the tape says %q, wanted %q", got, want)
	}
}

func TestSignsWhatKalshiChecks(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	text := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})
	parsed, err := parseKey(base64.StdEncoding.EncodeToString(text))
	if err != nil {
		t.Fatal(err)
	}
	h, err := credentials{"id", parsed}.headers(socketPath, time.UnixMilli(1700000000123))
	if err != nil {
		t.Fatal(err)
	}
	signature, err := base64.StdEncoding.DecodeString(h.Get("KALSHI-ACCESS-SIGNATURE"))
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte("1700000000123GET/trade-api/ws/v2"))
	if err := rsa.VerifyPSS(&key.PublicKey, crypto.SHA256, sum[:], signature, nil); err != nil {
		t.Fatal(err)
	}
}

func TestSettingsNameEverythingThatIsMissing(t *testing.T) {
	_, err := readSettings(func(string) string { return "" })
	if err == nil {
		t.Fatal("started without settings")
	}
	for _, name := range []string{"TAPE_BUCKET", "TAPE_NODE", "TAPE_DIR", "AWS_REGION", "KALSHI_API_KEY_ID", "KALSHI_PRIVATE_KEY"} {
		if !strings.Contains(err.Error(), name) {
			t.Errorf("%s is not named in %q", name, err)
		}
	}
}

func TestThePaidFeedIsLeftOutUnlessAskedFor(t *testing.T) {
	for said, want := range map[string]bool{"": false, "false": false, "true": true} {
		set, _ := readSettings(func(name string) string { return map[string]string{"TAPE_PYTH": said}[name] })
		if set.pyth != want {
			t.Errorf("TAPE_PYTH=%q records it: %t", said, set.pyth)
		}
	}
}
