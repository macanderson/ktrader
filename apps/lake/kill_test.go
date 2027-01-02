// "Killed at any point and started again, it ends with the same rows and none twice."
//
// A loader talks to ClickHouse one statement after the other, and everything it does to the
// lake is one of them: a list, a count, a Parquet object, rows in a fast table, a row in
// `loaded`. So a loader that is killed dies between two statements, or in the middle of one.
// These tests let it die before every single statement of a whole run, start a new loader each
// time, and compare all that the lake holds with a run that nobody disturbed.
package main

import (
	"context"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// first puts the files of the first run into the bucket: a stream that is loaded from both
// nodes with rows that are kept shut, and a stream of which one node is picked.
func (w *world) first() {
	w.put("a", "trades", 5, madeUp(w.t, "trades", 5, 0, "KXMADEUP", "KXSHUT"))
	w.put("b", "trades", 10, madeUp(w.t, "trades", 10, 0, "KXMADEUP", "KXSHUT"))
	w.put("a", "ticker", 0, madeUp(w.t, "ticker", 0, 0))
	w.put("b", "ticker", 0, madeUp(w.t, "ticker", 0, 1))
}

// second changes the bucket under a lake that holds `first`: a file that is loaded gets other
// content, and node a's ticker gets breaks, so that node b's file has to take its place.
func (w *world) second() {
	w.put("b", "trades", 10, append(madeUp(w.t, "trades", 10, 0, "KXMADEUP", "KXSHUT"), "", madeUp(w.t, "trades", 11, 0)[0]))
	w.put("a", "ticker", 0, append(madeUp(w.t, "ticker", 0, 0), "", note(1, 0, "gap"), "", note(1, 1, "disconnected")))
}

// several runs `try` for every number from 1 to `count`, on as many servers as `worlds`.
func several(t *testing.T, worlds []*world, count int, try func(w *world, at int)) {
	t.Helper()
	next := make(chan int)
	var wait sync.WaitGroup
	for _, w := range worlds {
		wait.Add(1)
		go func() {
			defer wait.Done()
			for at := range next {
				if !t.Failed() {
					try(w, at)
				}
			}
		}()
	}
	for at := 1; at <= count; at++ {
		next <- at
	}
	close(next)
	wait.Wait()
}

func worlds(t *testing.T, count int, fill func(w *world)) []*world {
	t.Helper()
	made := make([]*world, count)
	for i := range made {
		made[i] = newWorld(t)
		fill(made[i])
	}
	return made
}

// sameLake fails when two pictures of the lake differ, and says where.
func sameLake(t *testing.T, when, got, want string) {
	t.Helper()
	if got == want {
		return
	}
	gotLines, wantLines := strings.Split(got, "\n"), strings.Split(want, "\n")
	for i := range max(len(gotLines), len(wantLines)) {
		var g, w string
		if i < len(gotLines) {
			g = gotLines[i]
		}
		if i < len(wantLines) {
			w = wantLines[i]
		}
		if g != w {
			t.Errorf("%s: the lake differs from an undisturbed one, first here:\n  has    %s\n  wanted %s", when, g, w)
			return
		}
	}
}

const servers = 4

func TestKilledBeforeEveryStatementOfAFirstLoad(t *testing.T) {
	made := worlds(t, servers, (*world).first)
	made[0].load()
	want := made[0].picture()
	if !strings.Contains(want, "\nlake_sealed.trades_fast\t") || strings.Contains(want, "\nlake_sealed.trades_fast\t0\t") || strings.Contains(want, "\nlake.trades_fast\t0\t") {
		t.Fatalf("the made-up files were to give rows that are kept shut:\n%s", want)
	}
	made[0].empty()
	whole, died := made[0].killedAt(1 << 30)
	if died || whole < 50 {
		t.Fatalf("a whole run sent %d statements and died: %v", whole, died)
	}
	sameLake(t, "a second undisturbed run", made[0].picture(), want)
	started := time.Now()
	several(t, made, whole, func(w *world, at int) {
		w.empty()
		sent, died := w.killedAt(at)
		if !died || sent != at-1 {
			t.Errorf("the loader was to die before statement %d of %d: it sent %d and died: %v", at, whole, sent, died)
			return
		}
		w.load()
		sameLake(t, "killed before statement "+itoa(at)+" of "+itoa(whole), w.picture(), want)
	})
	t.Logf("a loader died before each of %d statements, in %s", whole, time.Since(started).Round(time.Second))
}

func TestKilledBeforeEveryStatementOfALoadOverWhatIsLoaded(t *testing.T) {
	made := worlds(t, servers, func(w *world) {})
	// The lake that has to come out: the changed bucket, loaded by one undisturbed loader.
	made[0].first()
	made[0].second()
	made[0].load()
	want := made[0].picture()
	made[0].empty()
	// What a loader does that finds the first bucket loaded and the second in its place.
	before := func(w *world) {
		w.empty()
		w.first()
		w.load()
		w.second()
	}
	before(made[0])
	start := made[0].loader()
	if err := start.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	// A start on a lake that is there writes nothing, and the test above has killed every
	// statement of it. So this test begins where the start has ended.
	starting := int(start.db.count.Load())
	whole, died := made[0].killedAt(1 << 30)
	if died || whole <= starting+20 {
		t.Fatalf("a whole run sent %d statements, %d of them to start, and died: %v", whole, starting, died)
	}
	sameLake(t, "an undisturbed run over what is loaded", made[0].picture(), want)
	started := time.Now()
	several(t, made, whole-starting, func(w *world, at int) {
		at += starting
		before(w)
		sent, died := w.killedAt(at)
		if !died || sent != at-1 {
			t.Errorf("the loader was to die before statement %d of %d: it sent %d and died: %v", at, whole, sent, died)
			return
		}
		w.load()
		sameLake(t, "killed before statement "+itoa(at)+" of "+itoa(whole), w.picture(), want)
	})
	t.Logf("a loader died before each of the %d statements after its start, in %s", whole-starting, time.Since(started).Round(time.Second))
}

// The window of the fast tables is made wider, and the start that fills it from the bucket dies
// before each of its statements. The views lose no row at that moment, and the next loader ends
// with the lake of one that had the wider window from its first day.
func TestKilledBeforeEveryStatementOfAStartThatFillsAWiderWindow(t *testing.T) {
	made := worlds(t, servers, func(w *world) {
		w.put("a", "books-00", 0, madeUp(w.t, "books-00", 0, 0))
		w.put("a", "books-00", 10, madeUp(w.t, "books-00", 10, 0, "KXMADEUP", "KXSHUT"))
		w.put("a", "ticker", 0, madeUp(w.t, "ticker", 0, 0))
	})
	rows := func(w *world) string {
		return w.ask("SELECT (SELECT count() FROM lake.book_changes), (SELECT count() FROM lake_sealed.book_changes), (SELECT count() FROM lake.book_full), (SELECT count() FROM lake_sealed.book_full)")
	}
	made[0].load()
	want, wantRows := made[0].picture(), rows(made[0])
	if strings.Contains(want, "\nlake_sealed.book_changes_fast\t0\t") || strings.Contains(want, "\nlake.book_full_fast\t0\t") {
		t.Fatalf("the made-up books were to give open rows and rows that are kept shut on the fast disk:\n%s", want)
	}
	// A lake that was loaded while the books lay in the bucket only, before a start with 14 days.
	before := func(w *world) {
		w.empty()
		w.set.fastBookDays = 0
		w.load()
		w.set.fastBookDays = 14
	}
	before(made[0])
	// A start makes every table and view before it looks at the window, and the first test in
	// here has killed each of those statements. So this one begins where the start reads its note
	// of the window, and goes on to the start's last statement.
	start := made[0].loader()
	sent, reads := 0, 0
	start.db.before = func(statement string) error {
		if sent++; reads == 0 && strings.Contains(statement, "FROM lake_load.fast_from") {
			reads = sent
		}
		return nil
	}
	if err := start.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	starting := sent
	if reads == 0 || starting-reads < 10 {
		t.Fatalf("a start with a wider window sent %d statements and read its note of the window at statement %d", starting, reads)
	}
	sameLake(t, "an undisturbed start with the wider window", made[0].picture(), want)
	several(t, made, starting-reads+1, func(w *world, at int) {
		at += reads - 1
		before(w)
		sent, died := w.killedAt(at)
		if !died || sent != at-1 {
			t.Errorf("the loader was to die before statement %d of %d: it sent %d and died: %v", at, starting, sent, died)
			return
		}
		if got := rows(w); got != wantRows {
			t.Errorf("killed before statement %d of %d: the views give %s rows of the books, wanted %s", at, starting, got, wantRows)
		}
		w.load()
		sameLake(t, "killed before statement "+itoa(at)+" of "+itoa(starting), w.picture(), want)
	})
	t.Logf("a start that fills a wider window died before each of its last %d statements, of %d", starting-reads+1, starting)
}

// A statement can go on in ClickHouse when the loader that sent it is dead. The next start ends it.
func TestAStartEndsWhatADeadLoaderLeftRunning(t *testing.T) {
	w := newWorld(t)
	dead := w.loader()
	dead.db.name = writes + "dead"
	ended := make(chan error, 1)
	go func() {
		// It never ends by itself.
		ended <- dead.db.run(context.Background(), "SELECT count() FROM system.numbers WHERE NOT ignore(sleepEachRow(0.001)) SETTINGS max_block_size = 100, function_sleep_max_microseconds_per_block = 0")
	}()
	running := func() uint64 {
		return w.number("SELECT count() FROM system.processes WHERE startsWith(query_id, " + text(writes+"dead-") + ")")
	}
	for tries := 0; running() == 0; tries++ {
		if tries > 500 {
			t.Fatal("the statement of the dead loader never ran")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := w.loader().start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	if n := running(); n != 0 {
		t.Errorf("%d statements of the dead loader run after a start", n)
	}
	if err := <-ended; err == nil {
		t.Error("the dead loader's statement ended well")
	}
}

func itoa(n int) string { return strconv.Itoa(n) }

// A DELETE is done by ClickHouse later, as a mutation, and goes on when the loader that waited
// for it is dead and its statement is ended. A start waits until none is left: else it finds the
// row in `loaded` that the mutation is about to take away, takes the file for whole, and loads
// it once more on top of its rows.
func TestAStartWaitsForADeleteThatOutlivedItsLoader(t *testing.T) {
	w := newWorld(t)
	w.first()
	w.second()
	w.load()
	want := w.picture()
	w.empty()
	w.first()
	w.load()
	w.second()
	// ClickHouse puts a mutation off while it is busy. Here it is held back for as long as needed.
	w.spoil("SYSTEM STOP MERGES lake.loaded_fast")
	waiting := func() uint64 {
		return w.number("SELECT count() FROM system.mutations WHERE database = 'lake' AND table = 'loaded_fast' AND NOT is_done")
	}
	ctx, die := context.WithCancel(context.Background())
	dead := make(chan error, 1)
	go func() {
		_, err := everything(ctx, w.loader())
		dead <- err
	}()
	for tries := 0; waiting() == 0; tries++ {
		if tries > 3000 {
			t.Fatal("the loader never waited for a DELETE on lake.loaded_fast")
		}
		time.Sleep(10 * time.Millisecond)
	}
	die()
	if err := <-dead; err == nil {
		t.Fatal("the loader that was to die in the middle of a DELETE came to its end")
	}
	// The next loader. The mutation is let go the first time it asks for what is still to be done,
	// and at the latest just before a round reads `loaded`: that is the moment that made rows twice.
	l := w.loader()
	let := false
	l.db.before = func(statement string) error {
		if !let && (strings.Contains(statement, "FROM system.mutations") || strings.Contains(statement, "SELECT src_key, etag, version FROM lake.loaded_fast")) {
			let = true
			w.spoil("SYSTEM START MERGES lake.loaded_fast")
			if !strings.Contains(statement, "FROM system.mutations") {
				for tries := 0; waiting() != 0; tries++ {
					if tries > 3000 {
						t.Fatal("the mutation was never done")
					}
					time.Sleep(10 * time.Millisecond)
				}
			}
		}
		return nil
	}
	if _, err := everything(context.Background(), l); err != nil {
		t.Fatal(explain(err))
	}
	if !let {
		t.Fatal("the second loader never read lake.loaded_fast")
	}
	sameLake(t, "a loader died while it waited for a DELETE", w.picture(), want)
	if said, err := w.check(); err != nil {
		t.Errorf("the check: %v\n%s", err, said)
	}
}
