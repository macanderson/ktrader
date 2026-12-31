package main

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestFilesLieAsTheTapesDo(t *testing.T) {
	dir := t.TempDir()
	var closed []string
	out := &files{dir: dir, closed: func(path string) { closed = append(closed, path) }}
	at := time.Date(2026, 12, 31, 23, 58, 0, 5, time.UTC)
	if err := out.write("markets", at.UnixNano(), [][]byte{[]byte(`{"a":1}`), []byte(`{"b":2}`)}); err != nil {
		t.Fatal(err)
	}
	name := filepath.Join(dir, "date=2026-12-31", "hour=23", "stream=markets", "1798761480000000005")
	if _, err := os.Stat(name + ".open"); err != nil {
		t.Fatalf("the file being written is not at %s.open: %v", name, err)
	}
	// Four minutes later the five minutes of the file are over: a new hour, a new day.
	later := at.Add(4 * time.Minute)
	if err := out.write("markets", later.UnixNano(), [][]byte{[]byte(`{"c":3}`)}); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(closed, []string{name + ".tsv.zst"}) {
		t.Fatalf("finished files: %v", closed)
	}
	if _, err := os.Stat(filepath.Join(dir, "date=2027-01-01", "hour=00", "stream=markets")); err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, w := range readFiles(t, dir) {
		got = append(got, w.whole)
	}
	if !slices.Equal(got, []string{`{"c":3}`, `{"a":1}`, `{"b":2}`}) && !slices.Equal(got, []string{`{"a":1}`, `{"b":2}`, `{"c":3}`}) {
		t.Fatalf("lines read back: %v", got)
	}
}

func TestAQuietStreamIsFinishedByTheClock(t *testing.T) {
	var closed []string
	out := &files{dir: t.TempDir(), closed: func(path string) { closed = append(closed, path) }}
	at := time.Date(2026, 12, 31, 12, 1, 0, 0, time.UTC)
	for _, stream := range []string{"series", "live"} {
		if err := out.write(stream, at.UnixNano(), [][]byte{[]byte(`{}`)}); err != nil {
			t.Fatal(err)
		}
	}
	if err := out.rotate(at.Add(3*time.Minute).UnixNano(), false); err != nil || len(closed) != 0 {
		t.Fatalf("finished %v before the five minutes were over, error %v", closed, err)
	}
	if err := out.rotate(at.Add(4*time.Minute).UnixNano(), false); err != nil || len(closed) != 2 {
		t.Fatalf("finished %v after the five minutes, error %v", closed, err)
	}
	for _, path := range closed {
		if !strings.HasSuffix(path, ".tsv.zst") || strings.HasSuffix(path, ".cut.tsv.zst") {
			t.Fatalf("a finished file is called %s", path)
		}
	}
}

// What a crash leaves can be read up to the last answer, and goes to the bucket as `.cut`.
func TestACrashLeavesAFileThatReadsToItsLastAnswer(t *testing.T) {
	dir := t.TempDir()
	out := &files{dir: dir, closed: func(string) {}}
	at := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC).UnixNano()
	if err := out.write("events", at, [][]byte{[]byte(`{"n":1}`)}); err != nil {
		t.Fatal(err)
	}
	if err := out.write("events", at+1, [][]byte{[]byte(`{"n":2}`)}); err != nil {
		t.Fatal(err)
	}
	// The process is gone: nobody closes the file.
	found, err := recoverSegments(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(found) != 1 || !strings.HasSuffix(found[0], ".cut.tsv.zst") {
		t.Fatalf("after a crash these files wait for the bucket: %v", found)
	}
	lines := readFiles(t, dir)
	if len(lines) != 2 || lines[1].whole != `{"n":2}` || lines[1].recv != at+1 {
		t.Fatalf("read back %+v", lines)
	}
}

// The first start of a machine: nothing has made REFERENCE_DIR yet.
func TestAFolderThatIsNotThereYetHoldsNoFiles(t *testing.T) {
	found, err := recoverSegments(filepath.Join(t.TempDir(), "not-made-yet"))
	if err != nil || len(found) != 0 {
		t.Fatalf("a first start must find no files and no error: %v, %v", found, err)
	}
	// Anything else that stops the walk is still an error.
	file := filepath.Join(t.TempDir(), "a-file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := recoverSegments(filepath.Join(file, "below")); err == nil {
		t.Fatal("a folder below a file was read as empty")
	}
}
