package match

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strconv"
)

// The list in two forms. `match.jsonl` is the whole list as it stands: the recorder of Polymarket reads it to
// know what to subscribe to. A tape line is the raw form that the lake turns into the table `match`:
// `<time of the run in ns>\t<the row as JSON>`, like every other stream of the tape.

// Line is one row in the tape's form, with the line break.
func Line(ns int64, row Row) ([]byte, error) {
	body, err := json.Marshal(row)
	if err != nil {
		return nil, err
	}
	line := strconv.AppendInt(nil, ns, 10)
	line = append(line, '\t')
	line = append(line, body...)
	return append(line, '\n'), nil
}

// WriteTape writes every row as a tape line.
func WriteTape(w io.Writer, ns int64, rows []Row) error {
	for _, row := range rows {
		line, err := Line(ns, row)
		if err != nil {
			return err
		}
		if _, err := w.Write(line); err != nil {
			return err
		}
	}
	return nil
}

// WriteJSONL replaces a file with one JSON line for each item. A reader sees the old file or the new one, never half.
func WriteJSONL[T any](path string, items []T) error {
	file, err := os.CreateTemp(dirOf(path), ".writing-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	out := bufio.NewWriter(file)
	encoder := json.NewEncoder(out)
	encoder.SetEscapeHTML(false)
	for _, item := range items {
		if err := encoder.Encode(item); err != nil {
			file.Close()
			return err
		}
	}
	if err := out.Flush(); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return os.Rename(file.Name(), path)
}

// ReadJSONL reads what WriteJSONL wrote. Empty lines are skipped.
func ReadJSONL[T any](path string) ([]T, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	var items []T
	lines := bufio.NewScanner(file)
	lines.Buffer(make([]byte, 1<<20), 1<<26)
	for n := 1; lines.Scan(); n++ {
		if len(lines.Bytes()) == 0 {
			continue
		}
		var item T
		if err := json.Unmarshal(lines.Bytes(), &item); err != nil {
			return nil, fmt.Errorf("%s line %d: %w", path, n, err)
		}
		items = append(items, item)
	}
	return items, lines.Err()
}

func dirOf(path string) string {
	for i := len(path) - 1; i >= 0; i-- {
		if path[i] == '/' {
			return path[:i+1]
		}
	}
	return "."
}
