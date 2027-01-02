// tape records everything Kalshi says in public about every market. README.md has the
// format, the settings and the limits.
//
// Map: kalshi.go REST, signing. track.go wanted and confirmed markets, holes. line.go one
// connection and what it reads. commander.go what it asks for. wait.go how long before the
// next try. segment.go files on disk. store.go the bucket. report.go health. watch.go when it is not ok. main.go joins them.
// coins.go is `tape coins`, a recorder of Kraken and Bitstamp that shares files and bucket.
// poly.go is `tape poly`, a recorder of Polymarket's twins of Kalshi's markets, and has its own map and format.
package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// perpsBooks is the line with the order books of the perpetual futures.
const perpsBooks = "perps-books"

// badSettings is sysexits' EX_CONFIG. systemd does not start the process again after it.
const badSettings = 78

type settings struct {
	creds                     credentials
	bucket, region, node, dir string
	books                     int
	combos, pyth, perps       bool
	indexes                   []string
	port                      int
}

func readSettings(env func(string) string) (settings, error) {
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
	s := settings{
		bucket: need("TAPE_BUCKET"), region: need("AWS_REGION"), node: need("TAPE_NODE"), dir: need("TAPE_DIR"),
		books: number("TAPE_BOOK_CONNECTIONS", 32, 1, 60), port: number("TAPE_HEALTH_PORT", 8788, 1, 65535),
		// The Pyth feed costs money, so nobody gets it by leaving the setting out.
		combos: env("TAPE_COMBOS") != "false", pyth: env("TAPE_PYTH") == "true",
		perps: env("TAPE_PERPS") != "false",
	}
	for _, id := range strings.Split(env("TAPE_INDEX_IDS"), ",") {
		if id = strings.TrimSpace(id); id != "" {
			s.indexes = append(s.indexes, id)
		}
	}
	s.creds.id = need("KALSHI_API_KEY_ID")
	if text := need("KALSHI_PRIVATE_KEY"); text != "" {
		key, err := parseKey(text)
		if err != nil {
			problems = append(problems, err)
		}
		s.creds.key = key
	}
	return s, errors.Join(problems...)
}

func main() {
	log.SetFlags(0)
	recorder := ""
	if len(os.Args) > 1 {
		recorder = os.Args[1]
	}
	var err error
	switch recorder {
	case "":
		err = started(readSettings, record)
	case "coins":
		err = started(readCoinSettings, recordCoins)
	case "poly":
		err = started(readPolySettings, recordPoly)
	default:
		log.Printf("%q is no recorder: give no word for Kalshi, or coins, or poly", recorder)
		os.Exit(badSettings)
	}
	if err != nil {
		log.Fatal(err)
	}
}

// started runs one recorder with its settings from the environment. Wrong settings end the process.
func started[S any](read func(func(string) string) (S, error), run func(S) error) error {
	set, err := read(os.Getenv)
	if err != nil {
		log.Print(err)
		os.Exit(badSettings)
	}
	return run(set)
}

func record(set settings) error {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	aws, err := config.LoadDefaultConfig(ctx, config.WithRegion(set.region))
	if err != nil {
		return err
	}
	old, err := recoverSegments(set.dir)
	if err != nil {
		return err
	}
	bucket := &store{client: s3.NewFromConfig(aws), bucket: set.bucket, dir: set.dir,
		prefix: "tape/v1/node=" + set.node + "/", queue: make(chan string, 1<<16)}
	// The last files are sent after ctx has ended.
	sending, giveUp := context.WithCancel(context.Background())
	defer giveUp()
	var senders sync.WaitGroup
	for range 8 {
		senders.Go(func() { bucket.run(sending) })
	}
	for _, path := range old {
		bucket.add(path)
	}

	lines, books := plan(set)
	lists := map[string]time.Duration{"exclude": 10 * time.Minute}
	if set.combos {
		lists["only"] = time.Hour
	}
	var unlisted atomic.Int32
	unlisted.Store(int32(len(lists)))
	for _, l := range books {
		l.unlisted = &unlisted
	}
<<<<<<< HEAD
=======
	for _, l := range lines {
		if l.name == perpsBooks {
			l.unlisted = &atomic.Int32{}
			l.unlisted.Store(1)
		}
	}
>>>>>>> pr/576
	of := func(ticker string) *line { return books[shardOf(ticker, len(books))] }

	var running sync.WaitGroup
	broken := make(chan error, len(lines))
	clock := watchClock(ctx, chronyAddress, clockEvery)
	for i, l := range lines {
		running.Go(func() { l.run(ctx) })
		running.Go(func() {
			w := &tapeWriter{dir: set.dir, stream: l.name, closed: bucket.add}
			if i == 0 {
				w.notes = clock
			}
			if err := drain(l.frames, w); err != nil {
				broken <- fmt.Errorf("%s cannot be written: %w", l.name, err)
				stop()
				// Keeps the line from hanging on a full queue while it ends.
				for range l.frames {
				}
			}
		})
	}
	kalshi := rest{client: &http.Client{Timeout: 30 * time.Second}, url: restURL, pace: &pacer{every: listSpacing}}
	for mve, every := range lists {
		go keepListing(ctx, kalshi, mve, every, of, &unlisted)
	}
	holders := books
	for _, l := range lines {
		if l.name == perpsBooks {
			go keepListingPerps(ctx, kalshi, 10*time.Minute, l)
			holders = append(slices.Clone(books), l)
		}
	}
	go everyHour(ctx, func() {
		for _, l := range holders {
			l.refresh()
		}
	})
	go report(ctx, set, lines, bucket)

	running.Wait()
	close(bucket.queue)
	// systemd kills after 90 seconds. What is left over, the next start sends.
	late := time.AfterFunc(60*time.Second, giveUp)
	senders.Wait()
	late.Stop()
	select {
	case err := <-broken:
		return err
	default:
		return nil
	}
}

// plan makes the connections: one for each busy channel, so that a burst in one delays no
// other, and `set.books` that share the order books.
func plan(set settings) (lines, books []*line) {
	gate := &pacer{every: dialSpacing}
	books = make([]*line, set.books)
	for i := range books {
		books[i] = newLine(fmt.Sprintf("books-%02d", i), set.creds, gate)
	}
	life := func(e envelope) {
		of := books[shardOf(e.Msg.Ticker, len(books))]
		switch e.Msg.Event {
		case "created", "activated":
			of.revive(e.Msg.Ticker)
		case "determined", "settled":
			of.forget(e.Msg.Ticker)
		}
	}
	single := func(name, channel string, params map[string]any) *line {
		l := newLine(name, set.creds, gate)
		if params == nil {
			params = map[string]any{}
		}
		params["channels"] = []string{channel}
		l.channels = []map[string]any{params}
		lines = append(lines, l)
		return l
	}
	single("life", "market_lifecycle_v2", nil).onLife = life
	single("life-cover", "cover_market_lifecycle", nil).onLife = life
	if set.combos {
		single("life-combos", "multivariate_market_lifecycle", nil).onLife = life
	}
	single("trades", "trade", nil)
	single("ticker", "ticker", nil)
	if len(set.indexes) > 0 {
		single("index", "cfbenchmarks_value", map[string]any{"index_ids": set.indexes})
		single("index-5hz", "cfbenchmarks_value_5hz", map[string]any{"index_ids": set.indexes})
	}
	if set.pyth {
		single("pyth", "pyth_value", map[string]any{"underlying_tickers": []string{"all"}})
	}
	if set.perps {
		perps := single("perps", "trade", nil)
		for _, channel := range []string{"ticker", "market_lifecycle_v2", "auction", "exchange_status", "corporate_actions"} {
			perps.channels = append(perps.channels, map[string]any{"channels": []string{channel}})
		}
		holder := newLine(perpsBooks, set.creds, gate)
		lines = append(lines, holder)
		for _, l := range []*line{perps, holder} {
			l.url, l.path = perpsURL, perpsPath
		}
	}
	return append(lines, books...), books
}

// drain writes frames until the channel is closed, and syncs while it is quiet.
func drain(frames <-chan frame, w *tapeWriter) error {
	tick := time.NewTicker(syncEvery)
	defer tick.Stop()
	for {
		select {
		case f, ok := <-frames:
			if !ok {
				return w.close()
			}
			if err := w.write(f); err != nil {
				return err
			}
		case f := <-w.notes:
<<<<<<< HEAD
			if err := w.write(f); err != nil {
=======
			if err := w.aside(f); err != nil {
>>>>>>> pr/576
				return err
			}
		case now := <-tick.C:
			at := now.UnixNano()
			if w.seg != nil && at >= w.seg.until {
				if err := w.close(); err != nil {
					return err
				}
			}
			if err := w.syncIfDue(at); err != nil {
				return err
			}
		}
	}
}

// keepListing finds what the news did not say. Markets that ended leave by their news only:
// a list that is cut short must not stop a recording.
func keepListing(ctx context.Context, kalshi rest, mve string, every time.Duration, of func(string) *line, unlisted *atomic.Int32) {
	for read := false; ; {
		whole := true
		// Those that do not trade yet too: a window that is first asked for by the list after
		// its opening has lost up to `every` of its book.
		for _, status := range []string{"open", "unopened"} {
			count := 0
			began := time.Now()
			err := kalshi.listMarkets(ctx, status, mve, func(page []market) {
				count += len(page)
				for _, m := range page {
					if l := of(m.Ticker); status == "open" {
						l.reopen(m.Ticker)
					} else {
						l.follow(m.Ticker)
					}
				}
			})
			log.Printf("list %s %s: %d markets in %s, problem: %v", mve, status, count, time.Since(began).Round(time.Second), err)
<<<<<<< HEAD
			whole = whole && err == nil
=======
			// Kalshi always has open markets. A list without one is an answer that went wrong.
			whole = whole && err == nil && (count > 0 || status != "open")
>>>>>>> pr/576
		}
		if whole && !read {
			read = true
			unlisted.Add(-1)
		}
		if !sleep(ctx, every) {
			return
		}
	}
}

// keepListingPerps finds new perpetual futures. Their news does not name them. One that has
// ended is taken out by its absence: Kalshi gives this list whole or not at all.
func keepListingPerps(ctx context.Context, kalshi rest, every time.Duration, l *line) {
	for read := false; ; {
		found, err := kalshi.listPerps(ctx)
		log.Printf("list perps: %d markets, problem: %v", len(found), err)
		if err == nil && len(found) > 0 {
			tickers := make([]string, len(found))
			for i, m := range found {
				tickers[i] = m.Ticker
			}
			l.keepOnly(tickers)
			if !read && l.unlisted != nil {
				read = true
				l.unlisted.Add(-1)
			}
		}
		if !sleep(ctx, every) {
			return
		}
	}
}

func everyHour(ctx context.Context, run func()) {
	for {
		now := time.Now()
		if !sleep(ctx, now.Truncate(time.Hour).Add(time.Hour).Sub(now)) {
			return
		}
		run()
	}
}
