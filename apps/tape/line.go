// One connection to Kalshi, from dial to break, again and again. Every frame goes to the
// tape as it came, before anything looks into it.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"math/rand/v2"
	"net/http"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

const (
	batchSize = 1000
	// Kalshi turns down order book commands that come too fast (code 27).
	commandSpacing = 250 * time.Millisecond
	// Kalshi turns down connections that are opened too fast, and does not say how fast that is.
	dialSpacing  = 200 * time.Millisecond
	answerWithin = 20 * time.Second
	// Kalshi pings after 10 quiet seconds.
	silence = 25 * time.Second
	// Frames that wait for the disk. When it is full reading stops, and Kalshi hangs up after 15 s.
	queueLength = 1 << 16
	// Kalshi's error codes for a reason that passes: an error of Kalshi's own, a command that
	// took too long, and commands that come too fast.
	channelError = 10
	tookTooLong  = 18
	tooFast      = 27
)

// passes is true when the same command can work a little later.
func passes(code int) bool { return code == channelError || code == tookTooLong || code == tooFast }

type line struct {
	name  string
	creds credentials
	url   string
	// What the signature covers. It belongs to `url`.
	path string
	// Every line of a machine opens its connections through this one gate.
	gate *pacer
	// The wait between two order book commands.
	spacing time.Duration
	// The wait after the first break or refusal in a row, and the random part of every wait.
	pause time.Duration
	part  func() float64
	// Subscribed as they are, once per connection. Without one this line carries order books.
	channels []map[string]any
	// Called with every message of a market's life. May be nil.
	onLife func(envelope)

	frames chan frame
	stats  lineStats
	// Kalshi's lists of markets that have not been read once since the start. Until then nobody knows every market
	// that this line wants. nil: it waits for none.
	unlisted *atomic.Int32

	// The id of the command that waits for its answer. 0 when none does.
	awaiting atomic.Int64

	mu       sync.Mutex
	books    *books
	patience patience
	// Books to ask for in full again, a batch at a time, the last one first.
	stale [][]string
	// Books that were asked for in full and have not come, by command id.
	asked map[int64]map[string]struct{}
	// This connection has said `whole`: every market it wants was subscribed. Said once, because new markets come all
	// the time. Until then it says `lacking` every `lackingEvery`, and `lacked` is when it did last.
	whole        bool
	lacked       time.Time
	lackingEvery time.Duration
<<<<<<< HEAD
=======
	// Kalshi says ok to a subscription before it has sent the books. So "everything was asked for", which was at
	// `askedAll`, counts after `settle`.
	askedAll time.Time
	settle   time.Duration
	// Messages are missing in between (`gap`), so no book is right until each came in full again, which was all asked for
	// at `mended`. For `/health/whole` alone: on the tape stands the gap.
	torn   bool
	mended time.Time
>>>>>>> pr/576
}

type lineStats struct {
	connected                             atomic.Bool
	want, have, refused, channelsRefused  atomic.Int64
	frames, bytes, missed, breaks, lagSum atomic.Int64
	lagMax, lagCount, heard, full         atomic.Int64
}

func newLine(name string, creds credentials, gate *pacer) *line {
	return &line{name: name, creds: creds, url: socketURL, path: socketPath, gate: gate, spacing: commandSpacing,
		pause: time.Second, part: rand.Float64,
<<<<<<< HEAD
		frames: make(chan frame, queueLength), books: newBooks(), asked: map[int64]map[string]struct{}{}, lackingEvery: time.Minute}
=======
		frames: make(chan frame, queueLength), books: newBooks(), asked: map[int64]map[string]struct{}{}, lackingEvery: time.Minute, settle: 30 * time.Second}
>>>>>>> pr/576
}

func (l *line) follow(tickers ...string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, ticker := range tickers {
		l.books.add(ticker)
	}
}

// reopen follows a market that the list says is open. Kalshi may have turned it down before
// it opened and sends no news of the opening, so it is asked for once more. One that Kalshi
// turns down for good is asked for once per list, with the halving that finds it.
func (l *line) reopen(ticker string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.books.reopen(ticker)
}

// revive follows a market that the news says is new or trades again after a pause. Kalshi
// may have turned it down before, so it is asked for once more.
func (l *line) revive(ticker string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.books.add(ticker)
	l.books.retry(ticker)
}

func (l *line) forget(ticker string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.books.drop(ticker)
}

// keepOnly follows these markets and no others.
func (l *line) keepOnly(tickers []string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for ticker := range l.books.want {
		if !slices.Contains(tickers, ticker) {
			l.books.drop(ticker)
		}
	}
	for _, ticker := range tickers {
		l.books.add(ticker)
	}
}

// refresh asks for every book in full, so that each hour can be read without the one before.
func (l *line) refresh() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.stale = slices.Collect(slices.Chunk(l.books.held(), batchSize))
	clear(l.asked)
}

func (l *line) listsUnread() int32 {
	if l.unlisted == nil {
		return 0
	}
	return l.unlisted.Load()
}

// isWhole: every book is there, or the line holds none.
func (l *line) isWhole() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
<<<<<<< HEAD
	return l.whole || (len(l.books.want) == 0 && l.unlisted == nil)
=======
	return (l.whole && !l.torn) || (len(l.books.want) == 0 && l.unlisted == nil)
>>>>>>> pr/576
}

func (l *line) note(event string, fields map[string]any) {
	l.frames <- note(time.Now(), event, fields)
}

func (l *line) run(ctx context.Context) {
	for failures := 1; l.gate.wait(ctx); failures++ {
		began := time.Now()
		err := l.connect(ctx)
		l.stats.connected.Store(false)
		if ctx.Err() != nil {
			break
		}
		l.stats.breaks.Add(1)
		if time.Since(began) > time.Minute {
			failures = 1
		}
		wait := waitAfter(failures, l.pause, l.part())
		l.note("disconnected", map[string]any{"why": fmt.Sprint(err), "again_after_ms": wait.Milliseconds()})
		sleep(ctx, wait)
	}
	l.note("stopped", nil)
	close(l.frames)
}

func (l *line) connect(parent context.Context) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	headers, err := l.creds.headers(l.path, time.Now())
	if err != nil {
		return err
	}
	var heard atomic.Int64
	heard.Store(time.Now().UnixNano())
	dialCtx, dialed := context.WithTimeout(ctx, 15*time.Second)
	defer dialed()
	conn, _, err := websocket.Dial(dialCtx, l.url, &websocket.DialOptions{
		HTTPHeader:      headers,
		CompressionMode: websocket.CompressionDisabled,
		HTTPClient:      &http.Client{},
		OnPingReceived: func(context.Context, []byte) bool {
			heard.Store(time.Now().UnixNano())
			return true
		},
	})
	if err != nil {
		return err
	}
	// The goroutines of this connection end before the next one starts, and before the
	// frames are closed: they write notes and change the set of books.
	var workers sync.WaitGroup
	defer func() {
		cancel()
		conn.CloseNow()
		workers.Wait()
	}()
	conn.SetReadLimit(256 << 20)

	l.mu.Lock()
	l.books.disconnected()
	l.patience = patience{}
	l.stale = nil
<<<<<<< HEAD
	l.whole, l.lacked = false, time.Now()
=======
	l.whole, l.lacked, l.askedAll, l.torn = false, time.Now(), time.Time{}, false
>>>>>>> pr/576
	clear(l.asked)
	l.mu.Unlock()
	l.awaiting.Store(0)
	l.stats.channelsRefused.Store(0)
	l.note("connected", nil)
	l.stats.connected.Store(true)

	// One command waits at a time, so one place is enough and reading never stops here.
	answers := make(chan envelope, 1)
	failed := make(chan error, 2)
	workers.Go(func() { failed <- l.command(ctx, conn, answers) })
	workers.Go(func() {
		for sleep(ctx, time.Second) {
			if time.Since(time.Unix(0, heard.Load())) > silence {
				failed <- fmt.Errorf("silent for %s", silence)
				conn.CloseNow()
				return
			}
		}
	})

	seen := sequences{}
	for {
		_, data, err := conn.Read(ctx)
		at := time.Now().UnixNano()
		if err != nil {
			select {
			case first := <-failed:
				if first != nil {
					return first
				}
			default:
			}
			return err
		}
		heard.Store(at)
		l.keep(frame{at, data})
		var e envelope
		if err := json.Unmarshal(data, &e); err != nil {
			l.note("unreadable", map[string]any{"why": err.Error()})
			continue
		}
		l.measure(at, len(data), e.Sent)
		if missing := seen.see(e.SID, e.Seq); missing > 0 {
			l.stats.missed.Add(missing)
			l.note("gap", map[string]any{"sid": e.SID, "seq": e.Seq, "missing": missing})
			l.refresh()
			l.mu.Lock()
			l.torn, l.mended = true, time.Time{}
			l.mu.Unlock()
		}
		switch e.Type {
		case "subscribed", "ok", "error":
			if e.Type == "error" && e.ID == 0 {
				return fmt.Errorf("kalshi ended a subscription: %d %s", e.Msg.Code, e.Msg.Text)
			}
			if e.ID != 0 && l.awaiting.CompareAndSwap(e.ID, 0) {
				answers <- e
			} else if e.Type == "error" {
				l.askAgain(e)
			}
		case "orderbook_snapshot":
			if e.ID != 0 {
				l.arrived(e.ID, e.Msg.Ticker)
			}
		case "unsubscribed":
			return fmt.Errorf("kalshi unsubscribed %d", e.SID)
		case "market_lifecycle_v2", "multivariate_market_lifecycle", "cover_market_lifecycle":
			if l.onLife != nil {
				l.onLife(e)
			}
		}
	}
}

// arrived crosses off a book that was asked for in full.
func (l *line) arrived(id int64, ticker string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.patience.accepted()
	delete(l.asked[id], ticker)
	if len(l.asked[id]) == 0 {
		delete(l.asked, id)
	}
}

// askAgain puts back what a refused request for full books still owes.
func (l *line) askAgain(e envelope) {
	l.mu.Lock()
	batch := slices.Sorted(maps.Keys(l.asked[e.ID]))
	delete(l.asked, e.ID)
	l.mu.Unlock()
	if len(batch) == 0 {
		return
	}
	next := l.heed(e, "get_snapshot", batch)
	l.mu.Lock()
	defer l.mu.Unlock()
	l.stale = append(l.stale, next...)
}

// heed takes in the refusal of a command about these markets, and gives the batches to ask
// for next: the same one when the reason passes, else its halves, until the market that
// spoils it stands alone. For that one market there is none.
func (l *line) heed(e envelope, action string, batch []string) [][]string {
	said := map[string]any{"action": action, "markets": len(batch)}
	if len(batch) == 1 {
		said["market"] = batch[0]
	}
	if l.putOff(e, said) {
		return [][]string{batch}
	}
	if half := len(batch) / 2; half > 0 {
		return [][]string{batch[half:], batch[:half]}
	}
	return nil
}

// putOff writes a refusal on the tape. true: the reason passes, so the same command goes out
// again, after a wait that holds for every command of this connection.
func (l *line) putOff(e envelope, said map[string]any) bool {
	said["code"], said["why"] = e.Msg.Code, e.Msg.Text
	later := passes(e.Msg.Code)
	if later {
		l.mu.Lock()
		said["again_after_ms"] = l.patience.refused(time.Now(), l.pause, l.part()).Milliseconds()
		l.mu.Unlock()
	}
	l.note("refused", said)
	return later
}

func (l *line) keep(f frame) {
	select {
	case l.frames <- f:
	default:
		l.stats.full.Add(1)
		l.frames <- f
	}
}

func (l *line) measure(at int64, size int, sent int64) {
	s := &l.stats
	s.frames.Add(1)
	s.bytes.Add(int64(size))
	s.heard.Store(at)
	if sent == 0 {
		return
	}
	lag := at/int64(time.Millisecond) - sent
	s.lagSum.Add(lag)
	s.lagCount.Add(1)
	if lag > s.lagMax.Load() {
		s.lagMax.Store(lag)
	}
}
