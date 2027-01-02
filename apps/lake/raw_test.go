package main

import (
	"bytes"
	"strings"
	"testing"

	"github.com/klauspost/compress/zstd"
)

// cutShort gives a zstd stream as a crash leaves it: `whole` can be read, then the stream
// breaks off in the middle of `lost`.
func cutShort(t *testing.T, whole, lost string) []byte {
	t.Helper()
	var out bytes.Buffer
	encoder, err := zstd.NewWriter(&out)
	if err != nil {
		t.Fatal(err)
	}
	write := func(text string) {
		if _, err := encoder.Write([]byte(text)); err != nil {
			t.Fatal(err)
		}
		// The recorder does the same every few seconds: what is written can be read from then on.
		if err := encoder.Flush(); err != nil {
			t.Fatal(err)
		}
	}
	write(whole)
	readable := out.Len()
	if lost == "" {
		return out.Bytes()
	}
	write(lost)
	return out.Bytes()[:readable+(out.Len()-readable)/2]
}

func TestAFileThatACrashCutIsReadToWhereItStops(t *testing.T) {
	w := newWorld(t)
	first, second := madeUp(t, "ticker", 15, 0), madeUp(t, "ticker", 16, 0)
	// The stream breaks off after a whole line.
	atLine := w.putAs("a", "ticker", 15, ".cut.tsv.zst", cutShort(t, strings.Join(first, "\n")+"\n", strings.Join(second, "\n")+"\n"))
	// The stream ends in the middle of a line: the half line is kept, as a line nobody can read.
	half := second[0][:len(second[0])/2]
	inLine := w.putAs("a", "ticker", 20, ".cut.tsv.zst", cutShort(t, strings.Join(first, "\n")+"\n\n"+half, ""))
	// A file that is not compressed, as a test or a person may put one.
	plain := w.putAs("a", "ticker", 25, ".tsv", []byte(strings.Join(first, "\n")+"\n"))
	w.load()
	for file, want := range map[rawFile]uint64{atLine: filled(first), inLine: filled(first) + 1, plain: filled(first)} {
		if got := w.ask("SELECT lines - blank, rows FROM lake.loaded WHERE src_key = " + text(file.key)); got != itoa(int(want))+"\t"+itoa(int(want)) {
			t.Errorf("%s: `loaded` says %q, wanted %d lines that are not empty and as many rows", file.key, got, want)
		}
	}
	rows := w.rowsOf("")
	if rows[atLine.key] != filled(first) || rows[inLine.key] != filled(first)+1 || rows[plain.key] != filled(first) {
		t.Errorf("the rows of the three files: %v", rows)
	}
	// Nobody can tell its market, and the stream carries one that is kept shut.
	if n := w.number("SELECT count() FROM lake_sealed.notes WHERE event = 'lake: unreadable' AND src_key = " + text(inLine.key)); n != 1 {
		t.Errorf("%d lines of the file that ends in a line are kept as unreadable, wanted 1: the half line", n)
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check counts a cut file as the loader does: %v\n%s", err, said)
	}
}
