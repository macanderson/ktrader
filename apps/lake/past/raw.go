// The raw form: `rest/v1/date=<UTC>/hour=<UTC>/stream=<s>/<start of the hour in ns>.tsv.zst`,
// one line `<receive time in ns>\t<JSON>` as on the tape (apps/tape/README.md, "Format").
// Date and hour are those of the trades and candles inside, not of the download.
// A line of Kalshi's is `{"type":<kind>,"from":<path>,"sent_ms":<ms>,"msg":<object>}`, with
// `msg` last and byte for byte, as apps/lake/reference writes its lines below `rest/v1/`.
package past

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/klauspost/compress/zstd"
)

const (
	// Root is where every key of this program starts.
	Root         = "rest/v1/"
	TradeStream  = "past-trades"
	CandleStream = "past-candles"
	// The `type` of a line: one trade, one candle, and a line of this program's own.
	TradeType  = "trade"
	CandleType = "candle"
	NoteType   = "tape"
)

// ErrNoFile is what a Store answers for a key that it does not hold.
var ErrNoFile = errors.New("no such file")

// Store is the bucket. A folder stands in for it in tests and trial runs.
type Store interface {
	// Put replaces the whole object, or changes nothing.
	Put(ctx context.Context, key, path string) error
	Get(ctx context.Context, key string) (io.ReadCloser, error)
}

// Key names the file of one hour of one stream.
func Key(stream string, hour time.Time) string {
	hour = hour.UTC()
	return fmt.Sprintf("%sdate=%s/hour=%02d/stream=%s/%019d.tsv.zst", Root, hour.Format("2006-01-02"), hour.Hour(), stream, hour.UnixNano())
}

// MarketsKey names the list of one UTC day's markets: one ticker a line, from a source that
// is not the stored trades (README.md, "The list of a day's markets"). `past markets` writes it.
func MarketsKey(day time.Time) string {
	return Root + "_lists/past-markets/date=" + day.UTC().Format(time.DateOnly) + ".txt"
}

// rawFile is one file on its way to the store. Nothing reaches the store before Send.
type rawFile struct {
	path  string
	file  *os.File
	buf   *bufio.Writer
	enc   *zstd.Encoder
	lines int
}

func newRawFile(dir string) (*rawFile, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	file, err := os.CreateTemp(dir, "past-*.tsv.zst")
	if err != nil {
		return nil, err
	}
	buf := bufio.NewWriterSize(file, 1<<20)
	enc, err := zstd.NewWriter(buf, zstd.WithEncoderConcurrency(1), zstd.WithEncoderLevel(zstd.SpeedDefault))
	if err != nil {
		file.Close()
		os.Remove(file.Name())
		return nil, err
	}
	return &rawFile{path: file.Name(), file: file, buf: buf, enc: enc}, nil
}

// line writes one line. JSON that Kalshi sent on several lines is put on one, and nothing
// else of it is changed.
func (f *rawFile) line(at time.Time, data []byte) error {
	if bytes.ContainsAny(data, "\n\r") {
		var one bytes.Buffer
		if err := json.Compact(&one, data); err != nil {
			return err
		}
		data = one.Bytes()
	}
	var stamp [20]byte
	head := append(strconv.AppendInt(stamp[:0], at.UnixNano(), 10), '\t')
	for _, part := range [][]byte{head, data, {'\n'}} {
		if _, err := f.enc.Write(part); err != nil {
			return err
		}
	}
	f.lines++
	return nil
}

// frame writes one object of Kalshi's with what is known about its answer. `more` is
// `,"name":<JSON>` for a field of this program's own, or empty.
func (f *rawFile) frame(at time.Time, kind, from string, sent int64, more string, msg []byte) error {
	line := make([]byte, 0, len(msg)+len(from)+len(more)+64)
	line = append(line, `{"type":"`+kind+`","from":"`+from+`","sent_ms":`...)
	line = strconv.AppendInt(line, sent, 10)
	line = append(append(append(append(line, more...), `,"msg":`...), msg...), '}')
	return f.line(at, line)
}

// note writes a line of this program's own.
func (f *rawFile) note(at time.Time, event string, fields map[string]any) error {
	row := map[string]any{"type": NoteType, "event": event}
	for name, value := range fields {
		row[name] = value
	}
	data, err := json.Marshal(row)
	if err != nil {
		return err
	}
	return f.line(at, data)
}

func (f *rawFile) finish() error {
	for _, step := range []func() error{f.enc.Close, f.buf.Flush, f.file.Sync, f.file.Close} {
		if err := step(); err != nil {
			f.file.Close()
			return err
		}
	}
	return nil
}

// drop takes the file from the disk. Safe to call twice.
func (f *rawFile) drop() {
	f.file.Close()
	os.Remove(f.path)
}

// eachLine reads one raw file. `each` gets the receive time and the JSON, which it must not keep.
func eachLine(ctx context.Context, store Store, key string, each func(ns int64, data []byte) error) error {
	body, err := store.Get(ctx, key)
	if err != nil {
		return err
	}
	defer body.Close()
	dec, err := zstd.NewReader(body, zstd.WithDecoderConcurrency(1))
	if err != nil {
		return err
	}
	defer dec.Close()
	lines := bufio.NewReaderSize(dec, 1<<20)
	for {
		line, err := lines.ReadBytes('\n')
		if len(line) > 1 {
			line = bytes.TrimSuffix(line, []byte{'\n'})
			stamp, data, found := bytes.Cut(line, []byte{'\t'})
			ns, bad := strconv.ParseInt(string(stamp), 10, 64)
			if !found || bad != nil {
				return fmt.Errorf("%s holds a line without a receive time", key)
			}
			if err := each(ns, data); err != nil {
				return err
			}
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return fmt.Errorf("%s: %w", key, err)
		}
	}
}

// Folder is a Store on the disk.
type Folder string

func (f Folder) Put(_ context.Context, key, path string) error {
	target := filepath.Join(string(f), filepath.FromSlash(key))
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		return err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	// Written beside the target and then renamed, so a reader never sees half a file.
	half, err := os.CreateTemp(filepath.Dir(target), ".half-*")
	if err != nil {
		return err
	}
	defer os.Remove(half.Name())
	if _, err := half.Write(data); err != nil {
		half.Close()
		return err
	}
	if err := half.Close(); err != nil {
		return err
	}
	return os.Rename(half.Name(), target)
}

func (f Folder) Get(_ context.Context, key string) (io.ReadCloser, error) {
	file, err := os.Open(filepath.Join(string(f), filepath.FromSlash(key)))
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNoFile
	}
	return file, err
}

// Keys lists every key below Root, in order. Tests compare two runs with it.
func (f Folder) Keys() ([]string, error) {
	var keys []string
	err := filepath.WalkDir(string(f), func(path string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		name, err := filepath.Rel(string(f), path)
		if err == nil && !strings.HasPrefix(filepath.Base(name), ".half-") {
			keys = append(keys, filepath.ToSlash(name))
		}
		return err
	})
	sort.Strings(keys)
	return keys, err
}

// Bucket is a Store on S3.
type Bucket struct {
	Client *s3.Client
	Name   string
}

func (b Bucket) Put(ctx context.Context, key, path string) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	// The SDK sends the checksum along, and S3 refuses a body that does not match it.
	_, err = b.Client.PutObject(ctx, &s3.PutObjectInput{
		Bucket: &b.Name, Key: aws.String(key), Body: file,
		ContentLength: aws.Int64(info.Size()), ChecksumAlgorithm: types.ChecksumAlgorithmSha256,
	})
	return err
}

func (b Bucket) Get(ctx context.Context, key string) (io.ReadCloser, error) {
	out, err := b.Client.GetObject(ctx, &s3.GetObjectInput{Bucket: &b.Name, Key: aws.String(key)})
	var missing *types.NoSuchKey
	if errors.As(err, &missing) {
		return nil, ErrNoFile
	}
	if err != nil {
		return nil, err
	}
	return out.Body, nil
}
