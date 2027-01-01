// Reading a raw file whose end a crash cut off.
//
// `<ns>.cut.tsv.zst` has a zstd stream without an end (`apps/tape/segment.go`). ClickHouse
// refuses such a file whole (ZSTD_DECODER_FAILED). So the loader asks ClickHouse for the
// file's bytes, decodes them itself up to where they stop, and hands the lines back.
package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"

	"github.com/klauspost/compress/zstd"
)

// cutLines gives every line that can be read, the last one also when it has no end.
func (l *loader) cutLines(ctx context.Context, f rawFile) ([][]byte, error) {
	data, err := l.db.ask(ctx, "", fmt.Sprintf("SELECT data FROM s3(%s, 'RawBLOB', 'data String', 'none') FORMAT RawBLOB",
		text(l.set.url(f.source.bucket, f.key))), nil)
	if err != nil {
		return nil, err
	}
	if !f.plain {
		// One goroutine: what is decoded before the stream breaks off is then given in full.
		decoder, err := zstd.NewReader(bytes.NewReader(data), zstd.WithDecoderConcurrency(1))
		if err != nil {
			return nil, err
		}
		defer decoder.Close()
		// The error is the missing end, which is what makes the file a cut one.
		data, _ = io.ReadAll(decoder)
	}
	if len(data) == 0 {
		return nil, nil
	}
	lines := bytes.Split(data, []byte{'\n'})
	if len(lines[len(lines)-1]) == 0 {
		lines = lines[:len(lines)-1]
	}
	return lines, nil
}

// asRows writes lines as rows of `raw_lines` in ClickHouse's RowBinary: exact for any byte.
func asRows(f rawFile, lines [][]byte) []byte {
	var out bytes.Buffer
	text := func(value []byte) {
		out.Write(binary.AppendUvarint(nil, uint64(len(value))))
		out.Write(value)
	}
	for i, line := range lines {
		text([]byte(f.key))
		_ = binary.Write(&out, binary.LittleEndian, uint32(i+1))
		text([]byte(f.label()))
		text(line)
	}
	return out.Bytes()
}

// countLines says of lines what `countSQL` says of a file that ClickHouse can read.
func countLines(lines [][]byte) (count fileCount) {
	for _, line := range lines {
		count.Lines++
		if len(line) == 0 {
			count.Blank++
			continue
		}
		_, frame, found := bytes.Cut(line, []byte{'\t'})
		if !found || !bytes.Contains(frame, []byte(`"type":"tape"`)) {
			continue
		}
		var note struct {
			Type  string `json:"type"`
			Event string `json:"event"`
		}
		if json.Unmarshal(frame, &note) == nil && note.Type == "tape" && (note.Event == "gap" || note.Event == "disconnected" || note.Event == "stopped") {
			count.Breaks++
		}
	}
	return count
}
