package main

import (
	"fmt"
	"reflect"
	"sort"
	"testing"
	"time"
)

// madeUpFile gives a file of the made-up day 1 January 2030, `minute` minutes into hour 0.
func madeUpFile(s *source, node, stream string, minute int, more ...string) rawFile {
	ns := uint64(time.Date(2030, 1, 1, 0, minute, 0, 0, time.UTC).UnixNano()) + 7
	end := ".tsv.zst"
	if len(more) > 0 {
		end = more[0]
	}
	key := fmt.Sprintf("%snode=%s/date=2030-01-01/hour=00/stream=%s/%d%s", s.prefix, node, stream, ns, end)
	f, ok := s.parse(key)
	if !ok {
		panic("a made-up key that the source cannot read: " + key)
	}
	return f
}

func keysOf(files []rawFile) []string {
	keys := []string{}
	for _, f := range files {
		keys = append(keys, f.node+fmt.Sprint(f.slot()%12))
	}
	sort.Strings(keys)
	return keys
}

func TestKeysAreReadAndNamed(t *testing.T) {
	tape := sources(settings{tapeBucket: "raw", nodes: []string{"a", "b"}})[0]
	f, ok := tape.parse("tape/v1/node=b/date=2030-01-01/hour=07/stream=books-03/1893481500000000123.cut.tsv.zst")
	if !ok || f.node != "b" || f.day != "2030-01-01" || f.hour != 7 || f.stream != "books-03" || f.ns != 1893481500000000123 || !f.cut || f.plain {
		t.Fatalf("read as %+v, %v", f, ok)
	}
	if got, want := f.lakeKey("v1-sealed", "book_full"), "v1-sealed/book_full/date=2030-01-01/hour=07/books-03.b.1893481500000000123.cut.parquet"; got != want {
		t.Fatalf("the Parquet of it lies at %s, wanted %s", got, want)
	}
	if f.partition() != "20300101" || f.unit() != "2030-01-01 07 books-03" {
		t.Fatalf("partition %s, unit %s", f.partition(), f.unit())
	}
	for _, key := range []string{
		"tape/v1/node=b/date=2030-01-01/hour=07/stream=books-03/1893481500000000123.open",
		"tape/v1/date=2030-01-01/hour=07/stream=books-03/1893481500000000123.tsv.zst",
		"tape/v1/node=b/date=2030-01-01/hour=24/stream=books-03/1893481500000000123.tsv.zst",
		"tape/v1/node=b/date=2030-13-01/hour=07/stream=books-03/1893481500000000123.tsv.zst",
		"tape/v1/node=b/date=2030-01-01/hour=07/stream=a'b/1893481500000000123.tsv.zst",
		"other/v1/node=b/date=2030-01-01/hour=07/stream=books-03/1893481500000000123.tsv.zst",
	} {
		if _, ok := tape.parse(key); ok {
			t.Errorf("%s was taken for a raw file", key)
		}
	}
}

func TestOneNodeForEachStreamAndHour(t *testing.T) {
	tape := sources(settings{tapeBucket: "raw", nodes: []string{"a", "b"}})[0]
	file := func(node string, minute int) rawFile { return madeUpFile(tape, node, "ticker", minute) }
	a0, a5, a10 := file("a", 0), file("a", 5), file("a", 10)
	b0, b5, b10 := file("b", 0), file("b", 5), file("b", 10)
	all := []rawFile{a0, a5, a10, b0, b5, b10}
	none := map[string]uint64{a0.key: 0, a5.key: 0, a10.key: 0, b0.key: 0, b5.key: 0, b10.key: 0}
	with := func(base map[string]uint64, key string, n uint64) map[string]uint64 {
		out := map[string]uint64{}
		for k, v := range base {
			out[k] = v
		}
		out[key] = n
		return out
	}
	set := func(files ...rawFile) map[string]bool {
		out := map[string]bool{}
		for _, f := range files {
			out[f.key] = true
		}
		return out
	}
	cases := []struct {
		name         string
		files        []rawFile
		everyNode    bool
		state        unitState
		count, load  []string
		unloadNumber int
	}{
		{name: "nothing is counted yet: count first, load nothing",
			files: all, state: unitState{}, count: []string{"a0", "a1", "a2", "b0", "b1", "b2"}, load: []string{}},
		{name: "no breaks anywhere: the first name",
			files: all, state: unitState{breaks: none}, count: []string{}, load: []string{"a0", "a1", "a2"}},
		{name: "a gap on a: b",
			files: all, state: unitState{breaks: with(none, a5.key, 1)}, count: []string{}, load: []string{"b0", "b1", "b2"}},
		{name: "a tie: the node that is loaded stays",
			files: all, state: unitState{breaks: none, held: set(b0, b5), done: set(b0, b5)}, count: []string{}, load: []string{"b2"}},
		{name: "the loaded node got a gap: the other one, and its files go",
			files: all, state: unitState{breaks: with(none, b10.key, 2), held: set(b0, b5), done: set(b0, b5)},
			count: []string{}, load: []string{"a0", "a1", "a2"}, unloadNumber: 2},
		{name: "a has no file for a slot: a missing slot counts as a break, so b",
			files: []rawFile{a0, a10, b0, b5, b10}, state: unitState{breaks: none}, count: []string{}, load: []string{"b0", "b1", "b2"}},
		{name: "b lacks a slot and a has two gaps: b, and a's file where b has none",
			files: []rawFile{a0, a5, a10, b0, b10}, state: unitState{breaks: with(none, a0.key, 2)},
			count: []string{}, load: []string{"a1", "b0", "b2"}},
		{name: "trades: every node, and nothing is counted",
			files: all, everyNode: true, state: unitState{}, count: []string{}, load: []string{"a0", "a1", "a2", "b0", "b1", "b2"}},
		{name: "an old hour that is loaded whole from one node stays, uncounted",
			files: all, state: unitState{settled: true, held: set(b0, b5, b10), done: set(b0, b5, b10)}, count: []string{}, load: []string{}},
		{name: "an old hour with a file missing is counted again",
			files: all, state: unitState{settled: true, held: set(b0, b5), done: set(b0, b5)},
			count: []string{"a0", "a1", "a2", "b0", "b1", "b2"}, load: []string{}},
		{name: "a file whose etag changed is loaded again",
			files: all, state: unitState{breaks: none, held: set(a0, a5, a10), done: set(a0, a10)}, count: []string{}, load: []string{"a1"}},
		{name: "one node alone needs no count",
			files: []rawFile{b0, b5}, state: unitState{}, count: []string{}, load: []string{"b0", "b1"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			plan := planUnit(c.files, c.everyNode, c.state)
			if got := keysOf(plan.count); !reflect.DeepEqual(got, c.count) {
				t.Errorf("to count: %v, wanted %v", got, c.count)
			}
			if got := keysOf(plan.load); !reflect.DeepEqual(got, c.load) {
				t.Errorf("to load: %v, wanted %v", got, c.load)
			}
			if len(plan.unload) != c.unloadNumber {
				t.Errorf("to unload: %v, wanted %d", plan.unload, c.unloadNumber)
			}
		})
	}
}

func TestACrashLeavesTwoFilesInOneSlot(t *testing.T) {
	tape := sources(settings{tapeBucket: "raw", nodes: []string{"a", "b"}})[0]
	cut := madeUpFile(tape, "a", "ticker", 5, ".cut.tsv.zst")
	after := madeUpFile(tape, "a", "ticker", 7)
	other := madeUpFile(tape, "b", "ticker", 5)
	plan := planUnit([]rawFile{cut, after, other}, false, unitState{breaks: map[string]uint64{cut.key: 0, after.key: 0, other.key: 1}})
	if got := keysOf(plan.load); !reflect.DeepEqual(got, []string{"a1", "a1"}) {
		t.Fatalf("both files of the slot belong to the node: got %v", got)
	}
}

func TestSealedFromItsHourOn(t *testing.T) {
	tape := sources(settings{tapeBucket: "raw", nodes: []string{"a", "b"}})[0]
	lines := []sealLine{{series: "KXSHUT", from: time.Date(2030, 1, 1, 1, 0, 0, 0, time.UTC)}}
	before := madeUpFile(tape, "a", "ticker", -5)
	inHour := madeUpFile(tape, "a", "ticker", 0)
	if sealVersion(lines, before) != "open" {
		t.Error("a file that ends more than an hour before the line is touched by it")
	}
	if sealVersion(lines, inHour) == "open" {
		t.Error("a file of the hour before the line can hold a row of it and has to be touched")
	}
	if sealVersion(lines, inHour) == sealVersion(append(lines, sealLine{series: "KXOTHER", from: lines[0].from}), inHour) {
		t.Error("another list has to give another version, or what is loaded stays where it is")
	}
}
