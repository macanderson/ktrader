// Segments: files of raw lines, compressed while they are written. The same format as
// `apps/tape/segment.go`, so that one loader reads both.
//
// Line: `<receive time, ns since 1970>\t<JSON>\n`. lists.go says what the JSON is.
//
// `x.open` is being written. `x.tsv.zst` is complete. `x.cut.tsv.zst` was left by a
// crash, or by a write that the disk did not take: readable up to the last sync, its zstd
// stream has no end.
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/klauspost/compress/zstd"
)

const (
	segmentLength = 5 * time.Minute
	openEnd       = ".open"
	doneEnd       = ".tsv.zst"
	cutEnd        = ".cut.tsv.zst"
)

type segment struct {
	file  *os.File
	buf   *bufio.Writer
	enc   *zstd.Encoder
	path  string
	until int64
	// The length of the file after the last sync: up to here it holds whole answers.
	synced int64
}

// files holds one open segment for each stream. Several passes write at the same time.
type files struct {
	dir string
	// Called with each finished file.
	closed func(path string)

	mu   sync.Mutex
	open map[string]*segment
	// Files of `setAside` that still have the name of an open one.
	stuck []string
}

// segmentName sorts by time. The folder is the key in the bucket.
func segmentName(stream string, at int64) string {
	t := time.Unix(0, at).UTC()
	return fmt.Sprintf("date=%s/hour=%s/stream=%s/%d", t.Format("2006-01-02"), t.Format("15"), stream, at)
}

// write puts the lines of one answer into the stream's file and returns when the disk has
// them. Only then may the caller remember that it got this answer. After an error the lines of
// this answer are in no file, and the next call starts a new one.
func (f *files) write(stream string, at int64, lines [][]byte) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	s := f.open[stream]
	if s != nil && at >= s.until {
		f.finish(stream)
		s = nil
	}
	if s == nil {
		var err error
		if s, err = f.start(stream, at); err != nil {
			return err
		}
	}
	if err := s.add(at, lines); err != nil {
		// `bufio.Writer` and the encoder keep their first error for ever, so this file takes
		// nothing more.
		delete(f.open, stream)
		f.setAside(s, err)
		return err
	}
	return nil
}

// add writes lines and returns when the disk has them.
func (s *segment) add(at int64, lines [][]byte) error {
	var stamp [21]byte
	head := append(strconv.AppendInt(stamp[:0], at, 10), '\t')
	for _, line := range lines {
		for _, part := range [][]byte{head, line, {'\n'}} {
			if _, err := s.enc.Write(part); err != nil {
				return err
			}
		}
	}
	for _, step := range []func() error{s.enc.Flush, s.buf.Flush, s.file.Sync} {
		if err := step(); err != nil {
			return err
		}
	}
	size, err := s.file.Seek(0, io.SeekCurrent)
	if err != nil {
		return err
	}
	s.synced = size
	return nil
}

func (f *files) start(stream string, at int64) (*segment, error) {
	path := filepath.Join(f.dir, segmentName(stream, at)+openEnd)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	buf := bufio.NewWriterSize(file, 1<<20)
	enc, err := zstd.NewWriter(buf, zstd.WithEncoderConcurrency(1), zstd.WithEncoderLevel(zstd.SpeedDefault))
	if err != nil {
		file.Close()
		return nil, err
	}
	step := int64(segmentLength)
	s := &segment{file: file, buf: buf, enc: enc, path: path, until: at - at%step + step}
	if f.open == nil {
		f.open = map[string]*segment{}
	}
	f.open[stream] = s
	return s, nil
}

// finish ends the stream's file and hands it on. When the disk does not take its end, the
// lines in it are safe all the same (`setAside`), so that is no error of the caller's.
func (f *files) finish(stream string) {
	s := f.open[stream]
	delete(f.open, stream)
	for _, step := range []func() error{s.enc.Close, s.buf.Flush, s.file.Sync} {
		if err := step(); err != nil {
			f.setAside(s, err)
			return
		}
	}
	done := strings.TrimSuffix(s.path, openEnd) + doneEnd
	if err := os.Rename(s.path, done); err != nil {
		f.setAside(s, err)
		return
	}
	s.file.Close()
	f.closed(done)
}

// setAside takes a file that the disk failed out of use, cut back to its last sync, and hands
// it on as `.cut`. The process goes on for weeks, so nobody else would find its lines.
func (f *files) setAside(s *segment, why error) {
	log.Printf("%s takes no more lines: %v", s.path, why)
	if s.synced == 0 {
		s.file.Close()
		if err := os.Remove(s.path); err != nil {
			log.Printf("an empty file stays: %v", err)
		}
		return
	}
	// A failure costs nothing but lines that come twice: what stands behind the last sync is
	// asked for again.
	if err := s.file.Truncate(s.synced); err != nil {
		log.Printf("%s is not cut back to its last sync: %v", s.path, err)
	}
	s.file.Close()
	f.stuck = append(f.stuck, s.path)
	f.unstick()
}

// unstick gives files that were set aside the name of a cut one. What the disk refuses stays
// for the next turn of `rotate`.
func (f *files) unstick() error {
	var left []string
	var problems []error
	for _, path := range f.stuck {
		cut := strings.TrimSuffix(path, openEnd) + cutEnd
		if err := os.Rename(path, cut); err != nil {
			left, problems = append(left, path), append(problems, err)
			continue
		}
		f.closed(cut)
	}
	f.stuck = left
	return errors.Join(problems...)
}

// stuckFiles counts files with lines in them that still have the name of an open one, though
// nobody writes them any more.
func (f *files) stuckFiles() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.stuck)
}

// rotate finishes every file whose five minutes are over. A quiet stream gets no line that
// would do it. With `all` it finishes every file. An error says that a file with lines could
// not be handed on: the next turn tries again.
func (f *files) rotate(at int64, all bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, stream := range sortedKeys(f.open) {
		if all || at >= f.open[stream].until {
			f.finish(stream)
		}
	}
	return f.unstick()
}

func sortedKeys[V any](m map[string]V) []string {
	return slices.Sorted(maps.Keys(m))
}

// recoverSegments returns every file that waits for the bucket, those of a crash included.
// Call it before anything is written. A folder that is not there yet holds none: the first
// write makes it.
func recoverSegments(dir string) ([]string, error) {
	var found []string
	if _, err := os.Lstat(dir); errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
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

// note is a line of our own: what happened to the recording itself. It may name markets and
// never hold what Kalshi says of them: `ref_open_note` (../sql/ref_frames.sql) names the events that
// go into the open table `notes`. What holds more goes where sealed rows go (`besideLine`).
func note(event string, fields map[string]any) []byte {
	row := map[string]any{"type": "tape", "event": event}
	maps.Copy(row, fields)
	data, err := json.Marshal(row)
	if err != nil {
		return []byte(`{"type":"tape","event":"unwritable note"}`)
	}
	return data
}
