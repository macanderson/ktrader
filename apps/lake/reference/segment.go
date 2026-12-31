// Segments: files of raw lines, compressed while they are written. The same format as
// `apps/tape/segment.go`, so that one loader reads both.
//
// Line: `<receive time, ns since 1970>\t<JSON>\n`. lists.go says what the JSON is.
//
// `x.open` is being written. `x.tsv.zst` is complete. `x.cut.tsv.zst` was left by a
// crash: readable up to the last sync, its zstd stream has no end.
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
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
}

// files holds one open segment for each stream. Several passes write at the same time.
type files struct {
	dir string
	// Called with each finished file.
	closed func(path string)

	mu   sync.Mutex
	open map[string]*segment
}

// segmentName sorts by time. The folder is the key in the bucket.
func segmentName(stream string, at int64) string {
	t := time.Unix(0, at).UTC()
	return fmt.Sprintf("date=%s/hour=%s/stream=%s/%d", t.Format("2006-01-02"), t.Format("15"), stream, at)
}

// write puts the lines of one answer into the stream's file and returns when the disk has
// them. Only then may the caller remember that it got this answer.
func (f *files) write(stream string, at int64, lines [][]byte) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	s := f.open[stream]
	if s != nil && at >= s.until {
		if err := f.finish(stream); err != nil {
			return err
		}
		s = nil
	}
	if s == nil {
		var err error
		if s, err = f.start(stream, at); err != nil {
			return err
		}
	}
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

func (f *files) finish(stream string) error {
	s := f.open[stream]
	delete(f.open, stream)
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
	f.closed(done)
	return nil
}

// rotate finishes every file whose five minutes are over. A quiet stream gets no line that
// would do it. With `all` it finishes every file.
func (f *files) rotate(at int64, all bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, stream := range sortedKeys(f.open) {
		if all || at >= f.open[stream].until {
			if err := f.finish(stream); err != nil {
				return err
			}
		}
	}
	return nil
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

// note is a line of our own: what happened to the recording itself. The loader puts every
// line with `"type":"tape"` into the table `notes`.
func note(event string, fields map[string]any) []byte {
	row := map[string]any{"type": "tape", "event": event}
	maps.Copy(row, fields)
	data, err := json.Marshal(row)
	if err != nil {
		return []byte(`{"type":"tape","event":"unwritable note"}`)
	}
	return data
}
