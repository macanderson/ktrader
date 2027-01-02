package main

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

// books counts the rows of the whole order book in one part of its tables, open and shut ones.
func (w *world) books(part string) uint64 {
	w.t.Helper()
	n := uint64(0)
	for _, table := range []string{"lake.book_changes", "lake_sealed.book_changes", "lake.book_full", "lake_sealed.book_full"} {
		n += w.number("SELECT count() FROM " + table + part)
	}
	return n
}

// quotesAndNotes counts what the made-up `ticker` gives, in one part of its tables.
func (w *world) quotesAndNotes(part string) uint64 {
	w.t.Helper()
	return w.number("SELECT (SELECT count() FROM lake.quotes" + part + ") + (SELECT count() FROM lake.notes" + part + ")")
}

// The note of the window is true wherever a start dies that makes the window narrower. Else a
// later start with the old setting fills nothing, and the views miss those days for good.
func TestANarrowerWindowThatDiedBeforeItsNoteIsFilledAgain(t *testing.T) {
	w := newWorld(t)
	w.put("a", "books-00", 0, madeUp(t, "books-00", 0, 0))
	w.load() // fastBookDays is 14
	all := w.books("")
	if all == 0 || w.books("_fast") != all {
		t.Fatalf("the books were to lie on the fast disk: %d rows, %d there", all, w.books("_fast"))
	}
	w.set.fastBookDays = 0
	l := w.loader()
	dropped := 0
	l.db.before = func(statement string) error {
		if dropped == 2 {
			return errKilled
		}
		if strings.Contains(statement, "DROP PARTITION") {
			dropped++
		}
		return nil
	}
	if _, err := everything(context.Background(), l); !errors.Is(err, errKilled) {
		t.Fatalf("the start with the narrower window was to die after two of its DROP PARTITION: %v", err)
	}
	if got := w.books(""); got != all {
		t.Errorf("right after the kill the views give %d rows of the books, wanted %d", got, all)
	}
	w.set.fastBookDays = 14
	w.load()
	if got := w.books(""); got != all {
		t.Errorf("with the old setting again the views give %d rows of the books, wanted %d. The bucket has %d", got, all, w.books("_older"))
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check: %v\n%s", err, said)
	}
}

// midnight loads a file of the window's oldest day one second after that day has left the
// window by the clock, while the views are still drawn for it. It gives back the loader.
func (w *world) midnight() *loader {
	w.t.Helper()
	w.set.fastDays = 1
	w.put("a", "ticker", 0, madeUp(w.t, "ticker", 0, 0))
	l := w.loader()
	if err := l.start(context.Background()); err != nil {
		w.t.Fatal(explain(err))
	}
	w.clock = time.Unix(0, int64(testdataStart)).UTC().Add(24*time.Hour + time.Second)
	if _, _, err := l.pass(context.Background(), scope{day: l.today().AddDate(0, 0, -1), hour: -1}); err != nil {
		w.t.Fatal(explain(err))
	}
	return l
}

func TestAFileLoadedJustAfterMidnightIsInTheViewsAtOnce(t *testing.T) {
	w := newWorld(t)
	l := w.midnight()
	loaded := w.number("SELECT sum(rows) FROM lake.loaded")
	if got := w.quotesAndNotes(""); got != loaded || loaded == 0 {
		t.Errorf("before the next round the views give %d rows, and %d are loaded", got, loaded)
	}
	// The next round moves the window on: the day is read from the bucket, and off the fast disk.
	if _, err := l.round(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	if got, fast := w.quotesAndNotes(""), w.quotesAndNotes("_fast"); got != loaded || fast != 0 {
		t.Errorf("after the next round the views give %d rows and the fast disk has %d, wanted %d and 0", got, fast, loaded)
	}
}

func TestALoaderStoppedJustAfterMidnightStartsWithADayMore(t *testing.T) {
	w := newWorld(t)
	w.midnight()
	loaded := w.number("SELECT sum(rows) FROM lake.loaded")
	w.set.fastDays = 2
	w.load()
	if got := w.quotesAndNotes(""); got != loaded || loaded == 0 {
		t.Errorf("the views give %d rows, wanted %d. The bucket has %d", got, loaded, w.quotesAndNotes("_older"))
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check: %v\n%s", err, said)
	}
}

// Two commands make the window narrower: a start of `lake load`, and `lake rebuild`. Each dies
// before every one of its statements from the first read of the note on, a rebuild before those
// that write the note or change a fast table's place, and then a start with the old setting ends
// with the old lake. After a start that died the views have every row at once. A rebuild says
// that it has to run to its end (rebuild.go).
func TestKilledBeforeEveryStatementThatMakesTheWindowNarrower(t *testing.T) {
	commands := map[string]func(l *loader) error{
		"start":   func(l *loader) error { return l.start(context.Background()) },
		"rebuild": func(l *loader) error { return l.rebuild(context.Background()) },
	}
	made := worlds(t, servers, func(w *world) {
		w.put("a", "books-00", 0, madeUp(w.t, "books-00", 0, 0))
		w.put("a", "books-00", 10, madeUp(w.t, "books-00", 10, 0, "KXMADEUP", "KXSHUT"))
		w.load()
	})
	want, all := made[0].picture(), made[0].books("")
	for name, command := range commands {
		// run does the command with the narrower window and lets it die before statement `at`.
		// `points`: the statements before which it is to die.
		run := func(w *world, at int) (sent int, points []int, err error) {
			w.set.fastBookDays = 0
			defer func() { w.set.fastBookDays = 14 }()
			l, read := w.loader(), false
			l.db.before = func(statement string) error {
				if sent+1 >= at {
					return errKilled
				}
				sent++
				if read && (name == "start" || strings.Contains(statement, "lake_load.fast_from") || strings.HasPrefix(statement, "EXCHANGE TABLES")) {
					points = append(points, sent)
				}
				read = read || strings.Contains(statement, "FROM lake_load.fast_from")
				return nil
			}
			err = command(l)
			return sent, points, err
		}
		whole, points, err := run(made[0], 1<<30)
		if err != nil || len(points) < 10 {
			t.Fatalf("%s: %d statements, and it is to die before these: %v: %v", name, whole, points, err)
		}
		if n := made[0].books("_fast"); n != 0 {
			t.Fatalf("%s: with the narrower window %d rows of the books are on the fast disk", name, n)
		}
		made[0].load()
		sameLake(t, name+": undisturbed, and then the old window", made[0].picture(), want)
		several(t, made, len(points), func(w *world, number int) {
			at := points[number-1]
			when := name + ": killed before statement " + itoa(at) + " of " + itoa(whole)
			if _, _, err := run(w, at); !errors.Is(err, errKilled) {
				t.Errorf("%s: it was to die: %v", when, err)
				return
			}
			if got := w.books(""); name == "start" && got != all {
				t.Errorf("%s: the views give %d rows of the books, wanted %d", when, got, all)
			}
			w.load()
			sameLake(t, when, w.picture(), want)
		})
		t.Logf("%s died before each of %d statements, of %d", name, len(points), whole)
	}
}
