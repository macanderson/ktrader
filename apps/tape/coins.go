// `tape coins` records what the price sources say in public about the coins: every change of the
// order book and every trade on Kraken and Bitstamp. No key, reads only. It shares the files
// and the bucket code with the recorder of Kalshi and runs on a machine of its own. README.md, "The coins".
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/rand/v2"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/coder/websocket"
)

const (
	krakenURL        = "wss://ws.kraken.com/v2"
	bitstampURL      = "wss://ws.bitstamp.net"
	bitstampBooksURL = "https://www.bitstamp.net/api/v2/order_book/%s/?group=2"
	// A whole book is asked for every full hour. Older than this, and one of those did not come.
	bookWithin = 65 * time.Minute
)

// source is one coin on one exchange: one connection, one stream of files.
type source struct {
	name, url string
	// Sent after connecting, in this order. The answers and everything after go on the tape.
	subscribe []string
	// Sent every full hour, so that an hour can be read alone.
	again []string
	// The whole book over REST, for an exchange whose socket only sends changes. Empty: none.
	book string

	frames chan frame
	stats  lineStats
	// When the last whole book came, in nanoseconds. 0: none yet.
	booked atomic.Int64
	// What the exchange refused last. Empty: it is well.
	refusal atomic.Value
	// How long without a word until the connection counts as broken.
	silence time.Duration
	pause   time.Duration
	// How long a new connection must hold before it counts as good.
	settling time.Duration
}

func krakenSource(coin string) *source {
	say := func(method, channel, more string) string {
		return fmt.Sprintf(`{"method":%q,"params":{"channel":%q,"symbol":["%s/USD"]%s}}`, method, channel, coin, more)
	}
	// 1000 is the deepest book that Kraken gives without a key.
	const deep = `,"depth":1000`
	return newSource("kraken-"+coin, krakenURL, "",
		[]string{say("subscribe", "trade", `,"snapshot":true`), say("subscribe", "book", deep)},
		[]string{say("unsubscribe", "book", deep), say("subscribe", "book", deep)})
}

func bitstampSource(coin string) *source {
	pair := strings.ToLower(coin) + "usd"
	var all []string
	// live_orders has each single order: placed, changed, taken away. diff_order_book has the sum at each price.
	for _, channel := range []string{"live_trades", "live_orders", "diff_order_book"} {
		all = append(all, fmt.Sprintf(`{"event":"bts:subscribe","data":{"channel":"%s_%s"}}`, channel, pair))
	}
	return newSource("bitstamp-"+coin, bitstampURL, fmt.Sprintf(bitstampBooksURL, pair), all, nil)
}

func newSource(name, url, book string, subscribe, again []string) *source {
	s := &source{name: name, url: url, book: book, subscribe: subscribe, again: again,
		frames: make(chan frame, queueLength), silence: silence, pause: time.Second, settling: 5 * time.Second}
	s.refusal.Store("")
	return s
}

func (s *source) note(event string, fields map[string]any) {
	s.frames <- note(time.Now(), event, fields)
}

func (s *source) run(ctx context.Context) {
	for failures := 1; ctx.Err() == nil; failures++ {
		began := time.Now()
		err := s.connect(ctx)
		s.stats.connected.Store(false)
		if ctx.Err() != nil {
			break
		}
		s.stats.breaks.Add(1)
		if time.Since(began) > time.Minute {
			failures = 1
		}
		wait := waitAfter(failures, s.pause, rand.Float64())
		s.note("disconnected", map[string]any{"why": fmt.Sprint(err), "again_after_ms": wait.Milliseconds()})
		sleep(ctx, wait)
	}
	s.note("stopped", nil)
	close(s.frames)
}

func (s *source) connect(parent context.Context) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	dialCtx, dialed := context.WithTimeout(ctx, 15*time.Second)
	defer dialed()
	conn, _, err := websocket.Dial(dialCtx, s.url, &websocket.DialOptions{CompressionMode: websocket.CompressionDisabled, HTTPClient: &http.Client{}})
	if err != nil {
		return err
	}
	// The goroutine of this connection ends before the next one starts, and before the frames are closed.
	var workers sync.WaitGroup
	defer func() {
		cancel()
		conn.CloseNow()
		workers.Wait()
	}()
	conn.SetReadLimit(64 << 20)
	began := time.Now()
	s.note("connected", nil)
	say := func(commands []string) error {
		for _, command := range commands {
			if err := conn.Write(ctx, websocket.MessageText, []byte(command)); err != nil {
				return err
			}
		}
		return nil
	}
	if err := say(s.subscribe); err != nil {
		return err
	}
	workers.Go(func() {
		s.wholeBook(ctx)
		everyHour(ctx, func() {
			if err := say(s.again); err != nil {
				conn.CloseNow()
				return
			}
			s.wholeBook(ctx)
		})
	})
	for {
		// Both exchanges say something every second: a heartbeat on Kraken, orders on Bitstamp.
		readCtx, read := context.WithTimeout(ctx, s.silence)
		_, data, err := conn.Read(readCtx)
		read()
		at := time.Now().UnixNano()
		if err != nil {
			return err
		}
		s.frames <- frame{at, data}
		s.stats.frames.Add(1)
		s.stats.bytes.Add(int64(len(data)))
		s.stats.heard.Store(at)
		why, leave := heed(data)
		if why != "" {
			s.refusal.Store(why)
		}
		if leave {
			return errors.New(why)
		}
		// A refusal comes within a second. Until then nothing says that this connection is good.
		if at-began.UnixNano() > int64(s.settling) {
			s.refusal.Store("")
			s.stats.connected.Store(true)
		}
	}
}

// heed finds the few messages that ask something of the recorder. leave: connect again.
func heed(data []byte) (why string, leave bool) {
	// Nearly every message is a price, and none of those is this short.
	if len(data) > 2000 || !(bytes.Contains(data, []byte(`"success":false`)) || bytes.Contains(data, []byte(`"bts:error"`)) || bytes.Contains(data, []byte(`"bts:request_reconnect"`))) {
		return "", false
	}
	var said struct {
		Event string `json:"event"`
		Error string `json:"error"`
		Data  struct {
			Message string `json:"message"`
		} `json:"data"`
	}
	if err := json.Unmarshal(data, &said); err != nil {
		return "a refusal that cannot be read", true
	}
	if said.Event == "bts:request_reconnect" {
		return "the exchange asked for a new connection", true
	}
	return "refused: " + said.Error + said.Data.Message, true
}

// wholeBook puts the book from REST on the tape as one line, `{"type":"tape","event":"book","book":…}`.
// Its own `microtimestamp` says which changes it already holds.
func (s *source) wholeBook(ctx context.Context) {
	if s.book == "" {
		return
	}
	for failures := 1; ; failures++ {
		book, err := getBook(ctx, s.book)
		if err == nil {
			s.booked.Store(time.Now().UnixNano())
			s.note("book", map[string]any{"book": book})
			return
		}
		wait := waitAfter(failures, s.pause, rand.Float64())
		if ctx.Err() != nil {
			return
		}
		log.Printf("%s: no full book: %v", s.name, err)
		s.note("no book", map[string]any{"why": err.Error(), "again_after_ms": wait.Milliseconds()})
		if !sleep(ctx, wait) {
			return
		}
	}
}

func getBook(ctx context.Context, address string) (json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	answer, err := http.DefaultClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer answer.Body.Close()
	body, err := io.ReadAll(io.LimitReader(answer.Body, 64<<20))
	if err != nil {
		return nil, err
	}
	if answer.StatusCode != http.StatusOK || !json.Valid(body) {
		return nil, fmt.Errorf("the book did not come: %s", answer.Status)
	}
	return body, nil
}

type coinSettings struct {
	bucket, region, dir string
	coins               []string
	port                int
}

func readCoinSettings(env func(string) string) (coinSettings, error) {
	s := coinSettings{bucket: env("TAPE_BUCKET"), region: env("AWS_REGION"), dir: env("TAPE_DIR"), port: 8788}
	for name, value := range map[string]string{"TAPE_BUCKET": s.bucket, "AWS_REGION": s.region, "TAPE_DIR": s.dir} {
		if value == "" {
			return s, fmt.Errorf("%s is missing", name)
		}
	}
	for _, coin := range strings.Split(env("TAPE_COINS"), ",") {
		if coin = strings.ToUpper(strings.TrimSpace(coin)); coin != "" {
			s.coins = append(s.coins, coin)
		}
	}
	if len(s.coins) == 0 {
		return s, errors.New("TAPE_COINS is missing, for example BTC,ETH,SOL,XRP")
	}
	return s, nil
}

func coinSources(coins []string) (all []*source) {
	for _, coin := range coins {
		all = append(all, krakenSource(coin), bitstampSource(coin))
	}
	return all
}

func recordCoins(set coinSettings) error {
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
	bucket := &store{client: s3.NewFromConfig(aws), bucket: set.bucket, dir: set.dir, prefix: "live/v1/", queue: make(chan string, 1<<16)}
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
	sources := coinSources(set.coins)
	var running sync.WaitGroup
	broken := make(chan error, len(sources))
	for _, s := range sources {
		running.Go(func() { s.run(ctx) })
		running.Go(func() {
			if err := drain(s.frames, &tapeWriter{dir: set.dir, stream: s.name, closed: bucket.add}); err != nil {
				broken <- fmt.Errorf("%s cannot be written: %w", s.name, err)
				stop()
				// Keeps the source from hanging on a full queue while it ends.
				for range s.frames {
				}
			}
		})
	}
	go reportCoins(ctx, set, sources, bucket)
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

type coinHealth struct {
	OK       bool         `json:"ok"`
	Problems []string     `json:"problems"`
	Waiting  int64        `json:"filesWaiting"`
	Sent     int64        `json:"filesSent"`
	Stored   int64        `json:"bytesStored"`
	Lines    []lineReport `json:"lines"`
}

func lookAtCoins(now, started time.Time, sources []*source, waiting, took int64) coinHealth {
	h := coinHealth{Problems: []string{}, Waiting: waiting}
	for _, s := range sources {
		r := lineReport{Name: s.name, Connected: s.stats.connected.Load(), Frames: s.stats.frames.Load(), Bytes: s.stats.bytes.Load(), Breaks: s.stats.breaks.Load(), Queue: len(s.frames)}
		if at := s.stats.heard.Load(); at > 0 {
			r.QuietMs = now.Sub(time.Unix(0, at)).Milliseconds()
		}
		if !r.Connected {
			h.Problems = append(h.Problems, strings.TrimSpace(s.name+" is not connected "+s.refusal.Load().(string)))
		}
		if s.book != "" {
			// Without a whole book the changes of an hour have nothing to stand on.
			since := started
			if at := s.booked.Load(); at > 0 {
				since = time.Unix(0, at)
			}
			if age := now.Sub(since); age > bookWithin {
				h.Problems = append(h.Problems, fmt.Sprintf("%s has had no full book for %d minutes", s.name, int(age.Minutes())))
			}
		}
		h.Lines = append(h.Lines, r)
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

func reportCoins(ctx context.Context, set coinSettings, sources []*source, bucket *store) {
	started := time.Now()
	look := func() coinHealth {
		h := lookAtCoins(time.Now(), started, sources, bucket.waiting.Load(), bucket.took.Load())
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
		log.Printf("ok=%t stored=%d waiting=%d %v", h.OK, h.Stored, h.Waiting, h.Problems)
	}
}
