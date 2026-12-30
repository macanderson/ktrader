// Health: `GET 127.0.0.1:8788/health`, and each minute one line in the log and one sign
// of life (watch.go).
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
}

type health struct {
	OK       bool         `json:"ok"`
	Problems []string     `json:"problems"`
	Node     string       `json:"node"`
	Started  time.Time    `json:"started"`
	Markets  int64        `json:"markets"`
	Wanted   int64        `json:"wanted"`
	Frames   int64        `json:"frames"`
	Bytes    int64        `json:"bytes"`
	Missed   int64        `json:"missed"`
	Waiting  int64        `json:"filesWaiting"`
	Sent     int64        `json:"filesSent"`
	Stored   int64        `json:"bytesStored"`
	FreePct  float64      `json:"diskFreePct"`
	HeapMB   uint64       `json:"heapMb"`
	Lines    []lineReport `json:"lines"`
}

func look(set settings, started time.Time, lines []*line, bucket *store) health {
	h := health{Node: set.node, Started: started, Waiting: bucket.waiting.Load(),
		Sent: bucket.sent.Load(), Stored: bucket.bytes.Load(), Problems: []string{}}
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
		if !r.Connected {
			h.Problems = append(h.Problems, l.name+" is not connected")
		}
		if s.channelsRefused.Load() > 0 {
			h.Problems = append(h.Problems, l.name+" was refused by Kalshi")
		}
		h.Markets += r.Have
		h.Wanted += r.Want
		h.Frames += r.Frames
		h.Bytes += r.Bytes
		h.Missed += r.Missed
		h.Lines = append(h.Lines, r)
	}
	var disk syscall.Statfs_t
	if err := syscall.Statfs(set.dir, &disk); err == nil && disk.Blocks > 0 {
		h.FreePct = 100 * float64(disk.Bavail) / float64(disk.Blocks)
		if h.FreePct < 15 {
			h.Problems = append(h.Problems, fmt.Sprintf("the disk has %.0f%% left", h.FreePct))
		}
	}
	var memory runtime.MemStats
	runtime.ReadMemStats(&memory)
	h.HeapMB = memory.HeapAlloc >> 20
	h.Problems = append(h.Problems, stalls(time.Now(), started, time.Unix(0, bucket.sentAt.Load()), h)...)
	h.OK = len(h.Problems) == 0
	return h
}

func report(ctx context.Context, set settings, lines []*line, bucket *store, to metrics) {
	started := time.Now().UTC()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		h := look(set, started, lines, bucket)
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
		h := look(set, started, lines, bucket)
		log.Printf("ok=%t markets=%d/%d frames=%d bytes=%d missed=%d stored=%d waiting=%d free=%.0f%% heap=%dMB %v",
			h.OK, h.Markets, h.Wanted, h.Frames, h.Bytes, h.Missed, h.Stored, h.Waiting, h.FreePct, h.HeapMB, h.Problems)
		if err := beat(ctx, to, set.node, h.OK); err != nil && ctx.Err() == nil {
			log.Printf("no sign of life was sent: %v", err)
		}
	}
}
