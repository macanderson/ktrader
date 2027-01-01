// `tape poly` records what Polymarket says in public about the markets that have a twin on Kalshi,
// and about no other market (README.md, "Polymarket": the owner's decision). No key, reads only.
// It shares the files and the bucket code with the recorder of Kalshi and runs on a machine of its own.
//
// Map: poly_match.go which markets, from the match list. poly_line.go one connection to the
// market channel. poly_events.go Polymarket's description of each followed market. poly.go
// settings, the parts joined, health.
//
// Format: `poly/v1/date=<UTC>/hour=<UTC>/stream=<s>/<ns>.tsv.zst`, files, lines and notes as
// README.md says for Kalshi. The time of receipt comes first, Polymarket's own time is in the frame.
//
//   - `poly-00`, `poly-01` and so on: one connection each, with TAPE_POLY_ASSETS assets at most.
//     Every message as it came: `book`, `price_change`, `last_trade_price`, `tick_size_change`,
//     `best_bid_ask`, `new_market`, `market_resolved` and whatever comes tomorrow. A message is
//     one event or an array of events. Prices and sizes are text.
//   - `new_market` and `market_resolved` come for every market of Polymarket. Those of a market
//     that is not followed are left out and counted (`skipped` on the health page). A market gets
//     its twin after it was made, so its own `new_market` is left out too: `poly-events` has what it said.
//   - A message is one line. A line break between two fields is taken out, which changes no value.
//     One with a break that is no JSON stands whole in the note `unreadable`, as `text`.
//   - Notes: `connected`, `disconnected`, `stopped`, `subscribe` and `unsubscribe` with the
//     `assets` of one command, `refused` with Polymarket's whole text as `why`, `answer` with a
//     plain `text` of Polymarket that is no refusal, whole (`base64` when it is no text).
//     A book counts from the first `book` after the `subscribe` that names its asset. A
//     connection never gives up an asset that it still wants, so between that `subscribe` and the
//     next `disconnected` or `unsubscribe` of the asset nothing is missing by the recorder's doing.
//   - `poly-whole-00` and so on, one for each connection: every full hour the whole book of each
//     asset, so that an hour can be read alone. Polymarket sends a book only for an asset that it
//     does not send yet, so a second connection asks, for seconds, and the first one goes on.
//     Take only `book` from this stream: whatever else came in those seconds is in `poly-00` too.
//     Changes of `poly-00` whose `timestamp` is that of the book or later go on top of it.
//     Notes: `subscribe`, `refused`, `no books` with `why`, and `whole` with the number of
//     `assets` asked for, the `books` that came and the assets `missing`: a market that is over
//     has no book. A book that did not come is asked for three times, and a connection that
//     fails or is refused is tried again for half an hour, with a problem on the health page.
//   - A market leaves five minutes after `market_resolved`, or a day after its last `to_ts` when no
//     `market_resolved` came, or when a row says that it is no twin. It stays when its row leaves the
//     match list, which happens at Kalshi's close. What is followed stands in
//     `TAPE_DIR/poly-followed.jsonl`, so a restart goes on with it. After a restart the recorder asks
//     again for resolved markets that the list still names, until a day after their `to_ts`.
//   - The assets of one market are on one connection, unless the match list named one later and that
//     connection was full. Then a frame that names both, such as `market_resolved`, is on both.
//   - `poly-events`: see poly_events.go.
//   - `poly-match`: the rows of the match list, as the matcher wrote them. See poly_match.go.
//
// Settings: TAPE_BUCKET, AWS_REGION, TAPE_DIR as for Kalshi. TAPE_POLY_MATCH is the file with
// the match list (poly_match.go). TAPE_POLY_ASSETS is the number of assets on one connection,
// 200 unless set: Polymarket names no limit, so raise it slowly and watch `refused` and `answers`.
// TAPE_HEALTH_PORT, 8788 unless set: `GET 127.0.0.1:<port>/health`, 503 when something is wrong.
//
// The recordings are Polymarket's data: never in this repository, and never to a customer.
// They hold the twins of Bitcoin's 15-minute and 5-minute markets, which no study may read
// before the sealed-weeks test has run (README.md, "Limits it lives with").
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

type polySettings struct {
	bucket, region, dir string
	// The file with the match list.
	match         string
	perLine, port int
	// Polymarket's addresses. Not from the environment: only a test has others.
	channel, events string
}

func readPolySettings(env func(string) string) (polySettings, error) {
	var problems []error
	need := func(name string) string {
		value := strings.TrimSpace(env(name))
		if value == "" {
			problems = append(problems, fmt.Errorf("%s is missing", name))
		}
		return value
	}
	number := func(name string, usual, least, most int) int {
		text := strings.TrimSpace(env(name))
		if text == "" {
			return usual
		}
		n, err := strconv.Atoi(text)
		if err != nil || n < least || n > most {
			problems = append(problems, fmt.Errorf("%s must be a number from %d to %d", name, least, most))
		}
		return n
	}
	s := polySettings{bucket: need("TAPE_BUCKET"), region: need("AWS_REGION"), dir: need("TAPE_DIR"), match: need("TAPE_POLY_MATCH"),
		perLine: number("TAPE_POLY_ASSETS", 200, 1, 100_000), port: number("TAPE_HEALTH_PORT", 8788, 1, 65535),
		channel: polyURL, events: polyEventsURL}
	return s, errors.Join(problems...)
}

func recordPoly(set polySettings) error {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	return recordPolyUntil(ctx, set)
}

// recordPolyUntil records until ctx ends, and then sends what it has.
func recordPolyUntil(ctx context.Context, set polySettings) error {
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	aws, err := config.LoadDefaultConfig(ctx, config.WithRegion(set.region))
	if err != nil {
		return err
	}
	old, err := recoverSegments(set.dir)
	if err != nil {
		return err
	}
	bucket := &store{client: s3.NewFromConfig(aws), bucket: set.bucket, dir: set.dir, prefix: "poly/v1/", queue: make(chan string, 1<<16)}
	// The last files are sent after ctx has ended.
	sending, giveUp := context.WithCancel(context.Background())
	defer giveUp()
	var senders sync.WaitGroup
	for range 2 {
		senders.Go(func() { bucket.run(sending) })
	}
	for _, path := range old {
		bucket.add(path)
	}

	var running sync.WaitGroup
	broken := make(chan error, 1)
	write := func(stream string, frames chan frame) {
		if err := drain(frames, &tapeWriter{dir: set.dir, stream: stream, closed: bucket.add}); err != nil {
			select {
			case broken <- fmt.Errorf("%s cannot be written: %w", stream, err):
			default:
			}
			stop()
			// Keeps the stream from hanging on a full queue while it ends.
			for range frames {
			}
		}
	}
	// A connection is opened by `keep`, which `running` counts already: so it never grows from zero.
	hub := newPolyHub(set.perLine, func(l *polyLine) {
		l.url = set.channel
		running.Go(func() { l.run(ctx) })
		running.Go(func() { write(l.name, l.frames) })
		running.Go(func() { write(l.wholeName, l.whole) })
	})
	hub.rows = make(chan frame, queueLength)
	running.Go(func() { write(polyMatch, hub.rows) })
	hub.memory = filepath.Join(set.dir, "poly-followed.jsonl")
	events := newPolyLister(set.events, hub.followed)
	running.Go(func() { events.run(ctx, polyListEvery) })
	running.Go(func() { write(polyEvents, events.frames) })
	running.Go(func() { hub.keep(ctx, set.match, matchEvery) })
	go reportPoly(ctx, set, hub, events, bucket)

	running.Wait()
	close(bucket.queue)
	// systemd waits 90 seconds. What is not sent by then goes out at the next start.
	late := time.AfterFunc(75*time.Second, giveUp)
	defer late.Stop()
	senders.Wait()
	select {
	case err := <-broken:
		return err
	default:
		return nil
	}
}

type polyHealth struct {
	OK       bool     `json:"ok"`
	Problems []string `json:"problems"`
	// Rows of the match list that can be read, and what is followed of them.
	Rows    int `json:"matchRows"`
	Markets int `json:"markets"`
	Assets  int `json:"assets"`
	// Events about markets without a twin, which were left out.
	Skipped int64            `json:"skipped"`
	Waiting int64            `json:"filesWaiting"`
	Sent    int64            `json:"filesSent"`
	Stored  int64            `json:"bytesStored"`
	Lines   []polyLineReport `json:"lines"`
}

type polyLineReport struct {
	lineReport
	// Plain texts of Polymarket that are no known answer and no refusal.
	Answers int64 `json:"answers"`
	// Of the last full hour: assets whose whole book was asked for, and books that came.
	WholeAsked int64 `json:"wholeAsked"`
	WholeCame  int64 `json:"wholeCame"`
}

// lookAtPoly is the health page. listed: when the last whole list of events ended.
func lookAtPoly(now, started time.Time, lines []*polyLine, list matchState, listed time.Time, waiting, took int64) polyHealth {
	h := polyHealth{Problems: []string{}, Rows: list.rows, Markets: list.markets, Assets: list.assets, Waiting: waiting}
	switch {
	case list.problem != "":
		h.Problems = append(h.Problems, list.problem)
	case list.read.IsZero():
		h.Problems = append(h.Problems, "the match list has not been read")
	case list.rows == 0:
		h.Problems = append(h.Problems, "the match list names no market")
	}
	for _, l := range lines {
		r := polyLineReport{lineReport: lineReport{Name: l.name, Connected: l.stats.connected.Load(), Want: l.stats.want.Load(), Have: l.stats.have.Load(), Refused: l.stats.refused.Load(),
			Frames: l.stats.frames.Load(), Bytes: l.stats.bytes.Load(), Breaks: l.stats.breaks.Load(), Queue: len(l.frames)},
			Answers: l.answers.Load(), WholeAsked: l.wholeAsked.Load(), WholeCame: l.wholeCame.Load()}
		if at := l.stats.heard.Load(); at > 0 {
			r.QuietMs = now.Sub(time.Unix(0, at)).Milliseconds()
		}
		// A connection with nothing to ask for is not open.
		if !r.Connected && r.Want > 0 {
			h.Problems = append(h.Problems, strings.TrimSpace(l.name+" is not connected "+l.refusal.Load().(string)))
		}
		// It may be a refusal in words that are new: the tape has it whole, in a note `answer`.
		if at := l.unknownAt.Load(); at > 0 && now.Sub(time.Unix(0, at)) < polyUnknownShown {
			h.Problems = append(h.Problems, l.name+" got an answer that nobody knows: "+l.unknown.Load().(string))
		}
		if why := l.wholeProblem.Load().(string); why != "" {
			h.Problems = append(h.Problems, l.name+" got no whole books: "+why)
		}
		h.Skipped += l.skipped.Load()
		h.Lines = append(h.Lines, r)
	}
	if listed.Before(started) {
		listed = started
	}
	// The list is only asked for while a market is followed.
	if late := now.Sub(listed); list.markets > 0 && late > 3*polyListEvery {
		h.Problems = append(h.Problems, fmt.Sprintf("Polymarket's list of events has not come for %d minutes", int(late.Minutes())))
	}
	last := started
	if took > 0 {
		last = time.Unix(0, took)
	}
	if waiting > 0 && now.Sub(last) > bucketWithin {
		h.Problems = append(h.Problems, fmt.Sprintf("the bucket has taken no file for %d minutes, and %d wait", int(now.Sub(last).Minutes()), waiting))
	}
	h.OK = len(h.Problems) == 0
	return h
}

func reportPoly(ctx context.Context, set polySettings, hub *polyHub, events *polyLister, bucket *store) {
	started := time.Now()
	look := func() polyHealth {
		h := lookAtPoly(time.Now(), started, hub.all(), hub.state(), time.Unix(0, events.listed.Load()), bucket.waiting.Load(), bucket.took.Load())
		h.Sent, h.Stored = bucket.sent.Load(), bucket.bytes.Load()
		return h
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		h := look()
		w.Header().Set("Content-Type", "application/json")
		if !h.OK {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
		_ = json.NewEncoder(w).Encode(h)
	})
	server := &http.Server{Addr: fmt.Sprintf("127.0.0.1:%d", set.port), Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		if err := server.ListenAndServe(); err != nil && ctx.Err() == nil {
			log.Printf("no health page: %v", err)
		}
	}()
	defer server.Close()
	for sleep(ctx, time.Minute) {
		h := look()
		log.Printf("ok=%t markets=%d assets=%d connections=%d skipped=%d stored=%d waiting=%d %v", h.OK, h.Markets, h.Assets, len(h.Lines), h.Skipped, h.Stored, h.Waiting, h.Problems)
	}
}
