package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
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

// fullDisk takes `room` bytes, then nothing, as a disk without space does.
type fullDisk struct {
	file *os.File
	room int
}

func (d *fullDisk) Write(data []byte) (int, error) {
	n, err := d.file.Write(data[:min(len(data), d.room)])
	if d.room -= n; err == nil && n < len(data) {
		err = syscall.ENOSPC
	}
	return n, err
}

// fill makes the disk full for the open file of a stream alone.
func fill(out *files, stream string, room int) {
	s := out.open[stream]
	s.buf.Reset(&fullDisk{s.file, room})
}

// One write that fails must not cost the next ones, nor hide the lines before it: the process
// goes on for weeks, and only a start would look for a file that nobody writes any more.
func TestAWriteThatFailsCostsNeitherTheLinesBeforeNorTheNextWrite(t *testing.T) {
	dir := t.TempDir()
	var closed []string
	out := &files{dir: dir, closed: func(path string) { closed = append(closed, path) }}
	at := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC)
	write := func(after time.Duration, text string) error {
		return out.write("markets", at.Add(after).UnixNano(), [][]byte{[]byte(text)})
	}
	if err := write(0, `{"n":1}`); err != nil {
		t.Fatal(err)
	}
	before := out.open["markets"].synced
	fill(out, "markets", 5)
	if err := write(time.Second, `{"n":2}`); !errors.Is(err, syscall.ENOSPC) {
		t.Fatalf("the disk was full and write says %v", err)
	}
	cut := filepath.Join(dir, "date=2026-12-31", "hour=12", "stream=markets", fmt.Sprint(at.UnixNano())) + cutEnd
	if !slices.Equal(closed, []string{cut}) {
		t.Fatalf("handed on after the failure: %v, want the file with the line before it, %s", closed, cut)
	}
	// The half answer behind the last sync is gone, or its lines could come twice.
	if info, err := os.Stat(cut); err != nil || info.Size() != before {
		t.Fatalf("the cut file is %v, want the %d bytes of its last sync: %v", info, before, err)
	}
	// The disk has room again, in the same five minutes.
	if err := write(2*time.Second, `{"n":2}`); err != nil {
		t.Fatalf("the disk has room again and the next write fails: %v", err)
	}
	if err := out.rotate(0, true); err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, w := range readFiles(t, dir) {
		got = append(got, w.whole)
	}
	if slices.Sort(got); !slices.Equal(got, []string{`{"n":1}`, `{"n":2}`}) {
		t.Fatalf("lines on the disk: %q", got)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "*", "*", "*", "*"+openEnd)); len(left) != 0 || len(closed) != 2 {
		t.Fatalf("still open: %v. Handed on: %v", left, closed)
	}
}

// The end of a file can fail too, when its five minutes are over.
func TestAFileWhoseEndTheDiskDoesNotTakeIsHandedOn(t *testing.T) {
	dir := t.TempDir()
	var closed []string
	out := &files{dir: dir, closed: func(path string) {
		closed = append(closed, filepath.Base(filepath.Dir(path))+" "+path[strings.Index(path, "."):])
	}}
	at := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC)
	for _, stream := range []string{"events", "markets"} {
		if err := out.write(stream, at.UnixNano(), [][]byte{[]byte(`{"n":1}`)}); err != nil {
			t.Fatal(err)
		}
		fill(out, stream, 0)
	}
	// The first write of the next five minutes ends the old file, and is none the worse for it.
	if err := out.write("events", at.Add(segmentLength).UnixNano(), [][]byte{[]byte(`{"n":2}`)}); err != nil {
		t.Fatalf("the end of the old file failed the write into the new one: %v", err)
	}
	if err := out.rotate(0, true); err != nil {
		t.Fatal(err)
	}
	if want := []string{"stream=events .cut.tsv.zst", "stream=events .tsv.zst", "stream=markets .cut.tsv.zst"}; !slices.Equal(closed, want) {
		t.Fatalf("handed on: %v, want %v", closed, want)
	}
	if got := len(readFiles(t, dir)); got != 3 {
		t.Fatalf("%d lines on the disk, want 3", got)
	}
}

// A file with lines that cannot get its name is kept in mind, and `/health` names it.
func TestAFileThatCannotBeRenamedIsTriedAgainAndHealthSaysSo(t *testing.T) {
	fake, _ := exchange(t)
	dir, c := t.TempDir(), newClock()
	r := start(t, fake, dir, c)
	h := &report{r: r, bucket: &store{}, behind: 30 * time.Minute, started: c.now()}
	var closed []string
	r.out.closed = func(path string) { closed = append(closed, path) }
	at := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC).UnixNano()
	if err := r.out.write("markets", at, [][]byte{[]byte(`{"n":1}`)}); err != nil {
		t.Fatal(err)
	}
	// A folder with something in it stands where each name should go.
	path := strings.TrimSuffix(r.out.open["markets"].path, openEnd)
	for _, end := range []string{doneEnd, cutEnd} {
		if err := os.MkdirAll(filepath.Join(path+end, "in-the-way"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := r.out.rotate(0, true); err == nil {
		t.Fatal("the file has no name for the bucket and rotate says nothing")
	}
	if got := h.problems(c.now()); len(got) != 1 || !strings.Contains(got[0], "1 files with lines") || len(closed) != 0 {
		t.Fatalf("/health says %v, handed on %v", got, closed)
	}
	for _, end := range []string{doneEnd, cutEnd} {
		if err := os.RemoveAll(path + end); err != nil {
			t.Fatal(err)
		}
	}
	if err := r.out.rotate(0, false); err != nil || !slices.Equal(closed, []string{path + cutEnd}) {
		t.Fatalf("the name is free again: error %v, handed on %v", err, closed)
	}
	if got := h.problems(c.now()); len(got) != 0 {
		t.Fatalf("all is well and /health says %v", got)
	}
}
