// Segments: files of raw lines, compressed while they are written.
//
// Line: `<receive time, ns since 1970>\t<frame as Kalshi sent it>\n`. Kalshi's JSON has
// no raw newline. Lines of our own have `"type":"tape"`.
//
// When a line was recorded: after each sync that took new lines along, the writer adds `saved`. Its own time is
// when the disk had confirmed them, `upto` the receive time of the last of them and `lines` how many. So a line was
// safe on the disk at the first `saved` after it, and that minus its receive time is how long it was at risk.
//
// `x.open` is being written. `x.tsv.zst` is complete. `x.cut.tsv.zst` was left by a
// crash: readable up to the last sync, its zstd stream has no end.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/klauspost/compress/zstd"
)

const (
	segmentLength = 5 * time.Minute
	// A crash loses at most this much. The other node has it.
	syncEvery = time.Second
	openEnd   = ".open"
	doneEnd   = ".tsv.zst"
	cutEnd    = ".cut.tsv.zst"
)

type frame struct {
	at   int64
	data []byte
}

type segment struct {
	file  *os.File
	buf   *bufio.Writer
	enc   *zstd.Encoder
	path  string
	until int64
	lines int64
	// The lines since the last sync, and the receive time of the last of them.
	unsaved, last int64
}

type tapeWriter struct {
	dir, stream string
	seg         *segment
	lastSync    int64
	closed      func(path string)
	// Tests have a clock of their own.
	now func() time.Time
	// Notes that come from no connection, for the one stream that carries them (clock.go). nil: none.
	notes <-chan frame
}

// segmentName sorts by time. The folder is the key in the bucket, below the node.
func segmentName(stream string, at int64) string {
	t := time.Unix(0, at).UTC()
	return fmt.Sprintf("date=%s/hour=%s/stream=%s/%d", t.Format("2006-01-02"), t.Format("15"), stream, at)
}

// write puts down a frame of the connection, aside a note that comes from elsewhere. Such a note can overtake frames that were
// received before it and wait, so it does not count for `upto`.
func (w *tapeWriter) write(f frame) error { return w.put(f, true) }
func (w *tapeWriter) aside(f frame) error { return w.put(f, false) }

func (w *tapeWriter) put(f frame, counts bool) error {
	if w.seg != nil && f.at >= w.seg.until {
		if err := w.close(); err != nil {
			return err
		}
	}
	if w.seg == nil {
		if err := w.open(f.at); err != nil {
			return err
		}
	}
	if err := w.seg.add(f); err != nil {
		return err
	}
	w.seg.unsaved++
<<<<<<< HEAD
	w.seg.last = f.at
=======
	if counts {
		w.seg.last = f.at
	}
>>>>>>> pr/576
	return w.syncIfDue(f.at)
}

func (s *segment) add(f frame) error {
	var stamp [20]byte
	line := append(strconv.AppendInt(stamp[:0], f.at, 10), '\t')
	for _, part := range [][]byte{line, f.data, {'\n'}} {
		if _, err := s.enc.Write(part); err != nil {
			return err
		}
	}
	s.lines++
	return nil
}

func (w *tapeWriter) syncIfDue(now int64) error {
	if w.seg == nil || now-w.lastSync < int64(syncEvery) {
		return nil
	}
	w.lastSync = now
	return w.sync()
}

// sync puts the lines on the disk and says so behind them. That note itself is saved with the next lines.
func (w *tapeWriter) sync() error {
	s := w.seg
	if s.unsaved == 0 {
		return nil
	}
	for _, step := range []func() error{s.enc.Flush, s.buf.Flush, s.file.Sync} {
		if err := step(); err != nil {
			return err
		}
	}
	now := time.Now
	if w.now != nil {
		now = w.now
	}
<<<<<<< HEAD
	saved := note(now(), "saved", map[string]any{"upto": s.last, "lines": s.unsaved})
=======
	said := map[string]any{"lines": s.unsaved}
	if s.last > 0 {
		said["upto"] = s.last
	}
	saved := note(now(), "saved", said)
>>>>>>> pr/576
	s.unsaved = 0
	return s.add(saved)
}

func (w *tapeWriter) open(at int64) error {
	path := filepath.Join(w.dir, segmentName(w.stream, at)+openEnd)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	buf := bufio.NewWriterSize(file, 1<<20)
	enc, err := zstd.NewWriter(buf, zstd.WithEncoderConcurrency(1), zstd.WithEncoderLevel(zstd.SpeedDefault))
	if err != nil {
		file.Close()
		return err
	}
	step := int64(segmentLength)
	w.seg = &segment{file: file, buf: buf, enc: enc, path: path, until: at - at%step + step}
	w.lastSync = at
	return nil
}

func (w *tapeWriter) close() error {
	s := w.seg
	if s == nil {
		return nil
	}
	if err := w.sync(); err != nil {
		w.seg = nil
		s.file.Close()
		return err
	}
	w.seg = nil
	for _, step := range []func() error{s.enc.Close, s.buf.Flush, s.file.Sync, s.file.Close} {
		if err := step(); err != nil {
			s.file.Close()
			return err
		}
	}
	done := strings.TrimSuffix(s.path, openEnd) + doneEnd
	if err := os.Rename(s.path, done); err != nil {
		return err
	}
	w.closed(done)
	return nil
}

// recoverSegments returns every file that waits for the bucket, those of a crash included.
// Call it before anything is written.
func recoverSegments(dir string) ([]string, error) {
	var found []string
	err := filepath.WalkDir(dir, func(path string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		if strings.HasSuffix(path, openEnd) {
			cut := strings.TrimSuffix(path, openEnd) + cutEnd
			if err := os.Rename(path, cut); err != nil {
				return err
			}
			path = cut
		}
		if strings.HasSuffix(path, doneEnd) {
			found = append(found, path)
		}
		return nil
	})
	return found, err
}

// note is a line of our own: what happened to the recording itself.
func note(at time.Time, event string, fields map[string]any) frame {
	row := map[string]any{"type": "tape", "event": event}
	for name, value := range fields {
		row[name] = value
	}
	data, err := json.Marshal(row)
	if err != nil {
		data = []byte(`{"type":"tape","event":"unwritable note"}`)
	}
	return frame{at.UnixNano(), data}
}
