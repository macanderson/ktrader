// Health: `GET 127.0.0.1:8788/health`, and one line in the log each minute.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"runtime"
	"syscall"
	"time"
)

// Files wait longer than this only when the bucket refuses them or cannot be reached. The
// disk holds about a day of them.
const bucketWithin = 10 * time.Minute

// A connection to the perpetual futures that is down for longer is taken for closed by Kalshi, and not for a break.
const perpsClosed = 10 * time.Minute

type lineReport struct {
	Name      string `json:"name"`
	Connected bool   `json:"connected"`
	Want      int64  `json:"want,omitempty"`
	Have      int64  `json:"have,omitempty"`
	Refused   int64  `json:"refused,omitempty"`
	Frames    int64  `json:"frames"`
	Bytes     int64  `json:"bytes"`
	Missed    int64  `json:"missed"`
	Breaks    int64  `json:"breaks"`
	QueueFull int64  `json:"queueFull"`
	Queue     int    `json:"queue"`
	LagMs     int64  `json:"lagMs"`
	LagMaxMs  int64  `json:"lagMaxMs"`
	QuietMs   int64  `json:"quietMs"`
	// Kalshi does not give this line its channel.
	ChannelRefused bool `json:"channelRefused,omitempty"`
}

type health struct {
	OK       bool      `json:"ok"`
	Problems []string  `json:"problems"`
	Missing  []string  `json:"missing"`
	Refused  int64     `json:"refused"`
	Node     string    `json:"node"`
	Started  time.Time `json:"started"`
	Markets  int64     `json:"markets"`
	Wanted   int64     `json:"wanted"`
	Frames   int64     `json:"frames"`
	Bytes    int64     `json:"bytes"`
	Missed   int64     `json:"missed"`
	Waiting  int64     `json:"filesWaiting"`
	Sent     int64     `json:"filesSent"`
	Stored   int64     `json:"bytesStored"`
	FreePct  float64   `json:"diskFreePct"`
	HeapMB   uint64    `json:"heapMb"`
	// The lines that do not hold every book yet. Empty: the other node may be restarted.
	Lacking []string     `json:"lacking"`
	Lines   []lineReport `json:"lines"`
}

// freeDisk says how much of the disk under `dir` is free, in percent. known: the system told. A variable,
// so that the tests name the number (TestMain in report_test.go) and not the machine that they run on.
var freeDisk = diskOf

func diskOf(dir string) (percent float64, known bool) {
	var disk syscall.Statfs_t
	if err := syscall.Statfs(dir, &disk); err != nil || disk.Blocks == 0 {
		return 0, false
	}
	return 100 * float64(disk.Bavail) / float64(disk.Blocks), true
}

func look(set settings, started time.Time, lines []*line, bucket *store) health {
	h := health{Node: set.node, Started: started, Waiting: bucket.waiting.Load(),
		Sent: bucket.sent.Load(), Stored: bucket.bytes.Load(), Problems: []string{}, Missing: []string{}, Lacking: []string{}}
	for _, l := range lines {
		s := &l.stats
		r := lineReport{Name: l.name, Connected: s.connected.Load(), Want: s.want.Load(), Have: s.have.Load(),
			Refused: s.refused.Load(), Frames: s.frames.Load(), Bytes: s.bytes.Load(), Missed: s.missed.Load(),
			Breaks: s.breaks.Load(), QueueFull: s.full.Load(), Queue: len(l.frames), LagMaxMs: s.lagMax.Load()}
		if n := s.lagCount.Load(); n > 0 {
			r.LagMs = s.lagSum.Load() / n
		}
		// A line that never had a frame has been quiet since the start.
		heard := started
		if at := s.heard.Load(); at > 0 {
			heard = time.Unix(0, at)
		}
		r.QuietMs = time.Since(heard).Milliseconds()
		if !r.Connected && !onPerps(l.name) {
			h.Problems = append(h.Problems, l.name+" is not connected")
		}
		r.ChannelRefused = s.channelsRefused.Load() > 0
		l.mu.Lock()
		refusals := l.patience.refusals
		l.mu.Unlock()
		if refusals > 0 && !onPerps(l.name) {
			h.Problems = append(h.Problems, fmt.Sprintf("%s waits: Kalshi did not take %d commands in a row", l.name, refusals))
		}
		// Kalshi closes the perpetual futures for hours and lets members in one by one (watch.go), and no upgrade waits for
		// that. While it lets this node in, its books count as all others do.
		away := started
		if at := s.left.Load(); at > 0 {
			away = time.Unix(0, at)
		}
		closed := onPerps(l.name) && (r.ChannelRefused || !r.Connected && time.Since(away) > perpsClosed)
		if !closed && (!r.Connected || r.ChannelRefused || !l.isWhole()) {
			h.Lacking = append(h.Lacking, l.name)
		}
		h.Markets += r.Have
		h.Wanted += r.Want
		h.Refused += r.Refused
		h.Frames += r.Frames
		h.Bytes += r.Bytes
		h.Missed += r.Missed
		h.Lines = append(h.Lines, r)
	}
	last := started
	if took := bucket.took.Load(); took > 0 {
		last = time.Unix(0, took)
	}
	if since := time.Since(last); h.Waiting > 0 && since > bucketWithin {
		h.Problems = append(h.Problems, fmt.Sprintf("the bucket has taken no file for %d minutes, and %d wait", int(since.Minutes()), h.Waiting))
	}
	if free, known := freeDisk(set.dir); known {
		h.FreePct = free
		if h.FreePct < 15 {
			h.Problems = append(h.Problems, fmt.Sprintf("the disk has %.0f%% left", h.FreePct))
		}
	}
	var memory runtime.MemStats
	runtime.ReadMemStats(&memory)
	h.HeapMB = memory.HeapAlloc >> 20
	h.Problems = append(h.Problems, stalls(time.Now(), started, h)...)
	h.Missing = append(h.Missing, refusals(h)...)
	h.OK = len(h.Problems) == 0
	return h
}

func report(ctx context.Context, set settings, lines []*line, bucket *store) {
	started := time.Now().UTC()
	mux := http.NewServeMux()
	// Two pages, one for each alarm: is anything being recorded that should be, and does
	// Kalshi give everything.
	page := func(path string, well func(health) bool) {
		mux.HandleFunc("GET "+path, func(w http.ResponseWriter, _ *http.Request) {
			h := look(set, started, lines, bucket)
			w.Header().Set("Content-Type", "application/json")
			if !well(h) {
				w.WriteHeader(http.StatusServiceUnavailable)
			}
			_ = json.NewEncoder(w).Encode(h)
		})
	}
	page("/health", func(h health) bool { return h.OK })
	page("/health/complete", func(h health) bool { return len(h.Missing) == 0 })
	// No alarm asks this one: after a start it says no for more than an hour. The upgrade of the other node does.
	page("/health/whole", func(h health) bool { return h.OK && len(h.Lacking) == 0 })
	server := &http.Server{Addr: fmt.Sprintf("127.0.0.1:%d", set.port), Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		if err := server.ListenAndServe(); err != nil && ctx.Err() == nil {
			log.Printf("no health page: %v", err)
		}
	}()
	defer server.Close()
	for sleep(ctx, time.Minute) {
		h := look(set, started, lines, bucket)
		log.Printf("ok=%t markets=%d/%d frames=%d bytes=%d missed=%d stored=%d waiting=%d free=%.0f%% heap=%dMB %v",
			h.OK, h.Markets, h.Wanted, h.Frames, h.Bytes, h.Missed, h.Stored, h.Waiting, h.FreePct, h.HeapMB, append(h.Problems, h.Missing...))
	}
}
