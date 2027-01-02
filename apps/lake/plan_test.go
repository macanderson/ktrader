package main

import (
	"context"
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

// Two healthy recorders put their files up at the same moment, and a list sees one of them
// first. The hour keeps its node all the same, and no file is loaded only to be taken out again.
func TestTheHoursNodeStaysWhileTheNewestFileIsOnItsWay(t *testing.T) {
	tape := sources(settings{tapeBucket: "raw", nodes: []string{"a", "b"}})[0]
	state := unitState{done: map[string]bool{}, held: map[string]bool{}, breaks: map[string]uint64{}}
	var listed []rawFile
	loads, unloads := 0, 0
	look := func() {
		plan := planUnit(listed, false, state)
		if len(plan.count) != 0 {
			t.Fatalf("files to count: %v", keysOf(plan.count))
		}
		for _, key := range plan.unload {
			delete(state.held, key)
			delete(state.done, key)
			unloads++
		}
		for _, f := range plan.load {
			state.held[f.key], state.done[f.key] = true, true
			loads++
		}
	}
	for slot := range 12 {
		a, b := madeUpFile(tape, "a", "ticker", slot*5), madeUpFile(tape, "b", "ticker", slot*5)
		state.breaks[a.key], state.breaks[b.key] = 0, 0
		// The slot has just ended: its files may still be on their way.
		state.young = a.slot()
		first, second := a, b
		if slot%2 == 0 {
			first, second = b, a
		}
		listed = append(listed, first)
		look()
		listed = append(listed, second)
		look()
	}
	if loads != 12 || unloads != 0 {
		t.Errorf("an hour of 12 files from each of two healthy nodes: %d files were loaded and %d taken out, wanted 12 and 0", loads, unloads)
	}
	// The node whose file was seen first in the hour: it had the only file then.
	for key := range state.held {
		if f, _ := tape.parse(key); f.node != "b" {
			t.Errorf("%s is loaded: the hour's node was to stay b", key)
		}
	}
	// A node that stays away: once its five minutes are old enough, the other node's file is taken.
	// Node a lost its connection twice in the hour, so b stays the better node with a file missing.
	late := madeUpFile(tape, "a", "ticker", 60)
	state.breaks[late.key] = 2
	listed = append(listed, late)
	state.young = late.slot()
	look()
	if state.held[late.key] {
		t.Error("the other node's file was taken while the hour's node may still bring its own")
	}
	state.young = late.slot() + 1
	look()
	if !state.held[late.key] || unloads != 0 {
		t.Errorf("the other node's file for five minutes that the hour's node has no file of: loaded %v, and %d files were taken out", state.held[late.key], unloads)
	}
}

// A recorder that crashed leaves a file without an end, and one that was stopped says so in its
// last line. Both were away, and the other node's hour is the better one.
func TestARecorderThatCrashedOrWasStoppedHasABreak(t *testing.T) {
	tape := sources(settings{tapeBucket: "raw", nodes: []string{"a", "b"}})[0]
	cut, after, whole := madeUpFile(tape, "a", "ticker", 0, ".cut.tsv.zst"), madeUpFile(tape, "a", "ticker", 3), madeUpFile(tape, "b", "ticker", 0)
	plan := planUnit([]rawFile{cut, after, whole}, false, unitState{breaks: map[string]uint64{cut.key: 0, after.key: 0, whole.key: 0}})
	if got := keysOf(plan.load); !reflect.DeepEqual(got, []string{"b0"}) {
		t.Errorf("node a crashed and came back in the same five minutes, node b has them whole: to load %v, wanted b0", got)
	}
	lines := [][]byte{
		[]byte("1893456000001000003\t{\"type\":\"tape\",\"event\":\"connected\"}"),
		[]byte("1893456000002000003\t{\"type\":\"tape\",\"event\":\"stopped\"}"),
	}
	// `connected` counts too: at the top of an hour it is all that is left of a break in the hour before.
	if count := countLines(lines); count.Breaks != 2 {
		t.Errorf("a file with `connected` and `stopped` counts %d breaks, wanted 2", count.Breaks)
	}
}

// The same through ClickHouse: a recorder that is stopped closes its file, so the file is counted
// there (`countSQL`) and not as a cut one.
func TestAClosedFileWithStoppedHasABreak(t *testing.T) {
	w := newWorld(t)
	for event, want := range map[string]uint64{"stopped": 1, "gap": 1, "disconnected": 1, "connected": 1, "lacking": 1, "saved": 0, "whole": 0, "clock": 0} {
		f := w.put("a", "ticker", 0, append(madeUp(t, "ticker", 0, 0), "", note(1, 0, event)))
		without := w.put("a", "ticker", 5, madeUp(t, "ticker", 5, 0))
		count, err := w.loader().countRaw(context.Background(), f)
		if err != nil {
			t.Fatal(explain(err))
		}
		plain, err := w.loader().countRaw(context.Background(), without)
		if err != nil {
			t.Fatal(explain(err))
		}
		if count.Breaks != plain.Breaks+want {
			t.Errorf("a closed file with %q counts %d breaks, wanted %d", event, count.Breaks, plain.Breaks+want)
		}
	}
}
