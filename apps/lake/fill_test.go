package main

import (
	"bytes"
	"context"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestHolesComeFromTheNotes(t *testing.T) {
	const s = uint64(time.Second)
	at := func(n uint64) uint64 { return 1_000_000*s + n*s }
	for _, c := range []struct {
		name, stream string
		marks        []mark
		away, holes  []span
	}{
		{"a break, one hole for both of its notes", "ticker",
			[]mark{{"disconnected", at(30), at(5), at(40)}, {"connected", at(38), at(5), at(40)}},
			[]span{{at(5), at(40)}}, []span{{at(3), at(42)}}},
		{"books are whole again only after a while", "books-03",
			[]mark{{"connected", at(38), at(5), at(40)}}, []span{{at(5), at(40)}}, []span{{at(3), at(340)}}},
		{"messages that are missing in between", "trades",
			[]mark{{"gap", at(100), at(99), at(101)}}, []span{{at(99), at(100)}}, []span{{at(39), at(103)}}},
		{"away from before the first file, and never back", "ticker",
			[]mark{{"connected", at(1), 0, at(2)}, {"stopped", at(50), at(49), 0}},
			[]span{{0, at(2)}, {at(49), endless}}, []span{{0, at(4)}, {at(47), endless}}},
		{"not every book yet, minute after minute", "books-03",
			[]mark{{"lacking", at(100), at(99), at(101)}, {"lacking", at(160), at(159), at(161)}},
			[]span{{at(30), at(160)}}, []span{{at(30), at(230)}}},
	} {
		if got := spansOf(c.marks); !reflect.DeepEqual(got, c.away) {
			t.Errorf("%s: away %v, wanted %v", c.name, got, c.away)
		}
		if got := holesOf(c.stream, c.marks); !reflect.DeepEqual(got, c.holes) {
			t.Errorf("%s: holes %v, wanted %v", c.name, got, c.holes)
		}
	}
	if got := shared([]span{{1, 5}, {8, 12}}, []span{{4, 9}}); !reflect.DeepEqual(got, []span{{4, 5}, {8, 9}}) {
		t.Errorf("what both lists have: %v", got)
	}
}

// quotesAt gives made-up price messages of one connection: one a second, from `from` to `to` in seconds
// of the hour. `sid` and the lag are the connection's own.
func quotesAt(sid, lagMs, from, to int) (lines []string) {
	for second := from; second <= to; second++ {
		at := testdataStart + uint64(second)*uint64(time.Second)
		lines = append(lines, fmt.Sprintf(`%d	{"type":"ticker","sid":%d,"seq":%d,"sending_ts_ms":%d,"msg":{"market_ticker":"KXMADEUP-30JAN01-T%d","price_dollars":"0.5000","ts_ms":%d}}`,
			at+uint64(lagMs)*uint64(time.Millisecond), sid, second+1, at/1e6, second, at/1e6))
	}
	return lines
}

func noteAt(second int, event string) string {
	return fmt.Sprintf("%d\t{\"type\":\"tape\",\"event\":%q}", testdataStart+uint64(second)*uint64(time.Second)+500_000_000, event)
}

const secondsOfQuotes = "SELECT count(), uniqExact(ticker) FROM lake.quotes"

// Node a is away from 0:40 to 1:20, and node b at another time, twice. Neither node is whole, and the lake is:
// every message once, those of the hole from node b, and everything else from node a.
func TestAGapInsideAnHourIsFilledFromTheOtherNode(t *testing.T) {
	w := newWorld(t)
	join := func(parts ...[]string) (all []string) {
		for _, part := range parts {
			all = append(all, part...)
		}
		return all
	}
	w.put("a", "ticker", 0, join(quotesAt(3, 2, 0, 40), []string{noteAt(60, "disconnected"), noteAt(79, "connected")}, quotesAt(4, 2, 80, 290)))
	w.put("a", "ticker", 5, quotesAt(4, 2, 300, 590))
	w.put("b", "ticker", 0, join([]string{noteAt(-1, "connected")}, quotesAt(9, 5, 0, 290)))
	w.put("b", "ticker", 5, join(quotesAt(9, 5, 300, 400), []string{noteAt(401, "disconnected"), noteAt(409, "connected")},
		quotesAt(10, 5, 410, 500), []string{noteAt(501, "disconnected"), noteAt(509, "connected")}, quotesAt(11, 5, 510, 590)))
	w.load()
	const all = 291 + 291
	if got, want := w.ask(secondsOfQuotes), fmt.Sprintf("%d\t%d", all, all); got != want {
		t.Errorf("rows and different messages: %q, wanted %q", got, want)
	}
	if got := w.ask("SELECT count(), min(toUInt32(splitByChar('T', ticker)[2])), max(toUInt32(splitByChar('T', ticker)[2])) FROM lake.quotes WHERE node = 'b' AND startsWith(src_key, 'tape/v1/node=b/')"); got != "39\t41\t79" {
		t.Errorf("the rows of node b, the first and the last second: %q, wanted 39 from 41 to 79", got)
	}
	// The notes of the node that fills are its own affair: a reader of notes sees the picked node's alone.
	if got := w.ask("SELECT DISTINCT node FROM lake.notes"); got != "a" {
		t.Errorf("notes of the nodes %q, wanted those of a alone", got)
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check of a lake with a filled gap: %v\n%s", err, said)
	}
	if w.load() {
		t.Error("the loader found work in a lake that is filled")
	}
	// Two days later the hour stays as it is, filled.
	before := w.picture()
	w.clock = w.clock.Add(72 * time.Hour)
	if w.load() {
		t.Error("the loader found work in an old hour that is filled")
	}
	sameLake(t, "an old hour", w.picture(), before)
	var out bytes.Buffer
	l := w.loader()
	if err := l.holes(context.Background(), w.set.since, &out); err != nil {
		t.Errorf("holes: %v, wanted none that both nodes have\n%s", explain(err), out.String())
	}
	if !strings.Contains(out.String(), "node a was away or lacked books: 00:00:40.002 to 00:01:20.002") || strings.Contains(out.String(), "NO NODE was whole: 00:00:4") {
		t.Errorf("when the nodes were away:\n%s", out.String())
	}
}

// The hour's first file of node a ends with a break, and its next file comes late: the gap is filled again then,
// and a message that came back with node a is not there twice.
func TestAHoleEndsWhenTheNodesNextFileComes(t *testing.T) {
	w := newWorld(t)
	w.put("a", "ticker", 0, append(quotesAt(3, 2, 0, 200), noteAt(201, "stopped")))
	w.put("b", "ticker", 0, append(quotesAt(9, 5, 0, 299), noteAt(299, "gap"), noteAt(299, "gap")))
	w.load()
	if got := w.ask(secondsOfQuotes); got != "300\t300" {
		t.Errorf("while node a is away: %q rows and messages, wanted 300 of each", got)
	}
	w.put("a", "ticker", 5, append([]string{noteAt(300, "connected")}, quotesAt(4, 2, 302, 500)...))
	w.put("b", "ticker", 5, append(quotesAt(9, 5, 300, 500), noteAt(500, "gap")))
	w.load()
	if got := w.ask(secondsOfQuotes); got != "501\t501" {
		t.Errorf("after node a came back: %q rows and messages, wanted 501 of each", got)
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check: %v\n%s", err, said)
	}
}

// A crash leaves a file without an end and no note.
func TestACrashIsFilledToo(t *testing.T) {
	w := newWorld(t)
	w.putAs("a", "ticker", 0, ".cut.tsv.zst", cutShort(t, strings.Join(quotesAt(3, 2, 0, 100), "\n")+"\n", "never written"))
	w.put("b", "ticker", 0, append(quotesAt(9, 5, 0, 290), noteAt(5, "gap"), noteAt(6, "gap"), noteAt(7, "gap")))
	w.load()
	rows, messages, _ := strings.Cut(w.ask(secondsOfQuotes), "\t")
	if rows != messages || messages != "291" {
		t.Errorf("%s rows of %s messages, wanted 291 of 291", rows, messages)
	}
}

func TestBothNodesAwayIsToldAndEndsWithOne(t *testing.T) {
	w := newWorld(t)
	for _, node := range []string{"a", "b"} {
		w.put(node, "ticker", 0, append(append(quotesAt(3, 2, 0, 40), noteAt(41, "disconnected"), noteAt(50, "connected")), quotesAt(4, 2, 60, 100)...))
	}
	var out bytes.Buffer
	l := w.loader()
	if err := l.holes(context.Background(), w.set.since, &out); err != lost || !strings.Contains(out.String(), "NO NODE was whole: 00:00:40.002 to 00:01:00.002") {
		t.Errorf("ended with %v and said\n%s", err, out.String())
	}
}

// `tape coins` had one machine and no node in its keys. Those files stay readable beside the nodes' own.
func TestTheCoinsOfBeforeTheNodesStandBesideThem(t *testing.T) {
	coins := sources(settings{marketBucket: "raw", nodes: []string{"a", "b"}})[1]
	bare, ok := coins.parse("live/v1/date=2030-01-01/hour=00/stream=kraken-BTC/1893456000000000007.tsv.zst")
	a, okA := coins.parse("live/v1/node=a/date=2030-01-01/hour=00/stream=kraken-BTC/1893456000000000007.tsv.zst")
	if !ok || !okA || bare.node != "" || a.node != "a" || bare.unit() != a.unit() {
		t.Fatalf("%v %v: %q and %q", ok, okA, bare.unit(), a.unit())
	}
	if bare.lakeKey("v1", "under_book") != "v1/under_book/date=2030-01-01/hour=00/kraken-BTC.coins.1893456000000000007.parquet" {
		t.Errorf("the Parquet of an old file has another name now: %s", bare.lakeKey("v1", "under_book"))
	}
	plan := planUnit([]rawFile{bare, a}, false, unitState{breaks: map[string]uint64{bare.key: 0, a.key: 0}, held: map[string]bool{bare.key: true}, done: map[string]bool{bare.key: true}})
	if plan.node != "" || len(plan.load)+len(plan.unload) != 0 {
		t.Errorf("what is loaded stays: node %q, %d to load, %v to take out", plan.node, len(plan.load), plan.unload)
	}
	if tape := sources(settings{tapeBucket: "raw", nodes: []string{"a", "b"}})[0]; tape.bare {
		t.Error("the tape had nodes from its first day")
	}
}

// Node a is away over a full hour, and node b's own break is later. Node a's first message comes a little before its next file, so
// the hole reaches into a file with no break beside it. Each message is there once.
func TestAHoleThatReachesFurtherThanTheBreakCopiesNothingTwice(t *testing.T) {
	w := newWorld(t)
	w.put("a", "ticker", 0, []string{noteAt(100, "connected")})
	for five := 5; five < 20; five += 5 {
		from := 60 * five
		if five < 15 {
			// A quiet connection: nothing until the fourth file.
			w.put("a", "ticker", five, []string{noteAt(from+1, "saved")})
		} else {
			w.put("a", "ticker", five, quotesAt(3, 2, from, from+290))
		}
	}
	for five := 0; five < 20; five += 5 {
		lines := quotesAt(9, 5, 60*five, 60*five+290)
		if five == 15 {
			lines = append(lines, noteAt(60*five+291, "gap"), noteAt(60*five+292, "gap"))
		}
		w.put("b", "ticker", five, lines)
	}
	w.load()
	const all = 4 * 291
	if got, want := w.ask(secondsOfQuotes), fmt.Sprintf("%d\t%d", all, all); got != want {
		t.Errorf("rows and different messages: %q, wanted %q", got, want)
	}
}

// What was counted before the notes `connected` and `lacking` were breaks says 0 for the first file after an outage over
// a full hour. That one is counted again, in an hour of long ago too.
func TestAnOutageThatAnOlderLoaderDidNotSeeIsFilledLater(t *testing.T) {
	w := newWorld(t)
	w.put("a", "ticker", 0, append([]string{noteAt(100, "connected")}, quotesAt(3, 2, 102, 290)...))
	w.put("b", "ticker", 0, append(quotesAt(9, 5, 0, 290), noteAt(291, "gap"), noteAt(292, "gap")))
	w.load()
	before := w.ask(secondsOfQuotes)
	w.spoil("ALTER TABLE lake_load.seen UPDATE breaks = 0, rule = 0 WHERE src_key LIKE '%node=a/%' SETTINGS mutations_sync = 2")
	w.spoil("ALTER TABLE lake.quotes_fast DELETE WHERE node = 'b' SETTINGS mutations_sync = 2")
	w.spoil("ALTER TABLE lake.loaded_fast DELETE WHERE src_key LIKE '%node=b/%' SETTINGS mutations_sync = 2")
	if got := w.ask(secondsOfQuotes); got == before {
		t.Fatal("the made-up older lake has the filled rows")
	}
	w.clock = w.clock.Add(72 * time.Hour)
	w.load()
	if got := w.ask(secondsOfQuotes); got != before || before != "291\t291" {
		t.Errorf("%q rows and messages, and %q at first, wanted 291 of each", got, before)
	}
	if w.load() {
		t.Error("the loader found work again")
	}
}

// The counts of the notes lie on the disk alone. Without them an old hour keeps what fills it.
func TestALostDiskLeavesOldHoursFilled(t *testing.T) {
	w := newWorld(t)
	w.put("a", "ticker", 0, append(append(quotesAt(3, 2, 0, 40), noteAt(60, "disconnected"), noteAt(79, "connected")), quotesAt(4, 2, 80, 290)...))
	w.put("b", "ticker", 0, append(quotesAt(9, 5, 0, 290), noteAt(291, "gap"), noteAt(292, "gap"), noteAt(293, "gap")))
	w.load()
	before := w.picture()
	if got := w.ask(secondsOfQuotes); got != "291\t291" {
		t.Fatalf("%q rows and messages before the disk is lost, wanted 291 of each", got)
	}
	w.loseTheDisk()
	w.rebuild()
	w.clock = w.clock.Add(72 * time.Hour)
	w.load()
	sameLake(t, "an old hour after the disk was lost", w.picture(), before)
}

// Coinbase packs the changes of its book for each connection by itself: no frame of node b is one of node a. So node b's are taken for
// the time between node a's last message and its next one alone, and the trades, which both have alike, by their content.
func TestABookThatIsPackedForEachConnectionFillsTheGapAlone(t *testing.T) {
	w := newWorld(t)
	w.only = nil
	frames := func(node string, sizeOf, lagMs, from, to int) (lines []string) {
		for second := from; second <= to; second++ {
			at := testdataStart + uint64(second)*uint64(time.Second)
			when := time.Unix(0, int64(at)).UTC().Format("2006-01-02T15:04:05.000000Z")
			lines = append(lines,
				fmt.Sprintf(`%d	{"type":"l2update","product_id":"BTC-USD","changes":[["buy","90.01","%d.%d"]],"time":%q}`, at+uint64(lagMs)*1_000_000, second, sizeOf, when),
				fmt.Sprintf(`%d	{"type":"match","trade_id":%d,"maker_order_id":"m","taker_order_id":"t","side":"buy","size":"1","price":"90.01","product_id":"BTC-USD","sequence":%d,"time":%q}`, at+uint64(lagMs)*1_000_000+1, second, second, when))
		}
		return lines
	}
	put := func(node string, lines []string) {
		w.putMarket(fmt.Sprintf("live/v1/node=%s/date=2030-01-01/hour=00/stream=coinbase-BTC/%d.tsv.zst", node, testdataStart+7), lines)
	}
	put("a", append(append(frames("a", 1, 2, 0, 40), noteAt(60, "disconnected"), noteAt(79, "connected")), frames("a", 1, 2, 80, 290)...))
	put("b", append(frames("b", 2, 5, 0, 290), noteAt(291, "gap"), noteAt(292, "gap"), noteAt(293, "gap")))
	w.load()
	// Node a's last price before the gap is there as node b packed it too. It names a size and not a change, so a book stays right.
	for _, c := range []struct{ table, want string }{{"under_book", "292\t291\t40"}, {"under_trades", "291\t291\t39"}} {
		if got := w.ask("SELECT count(), uniqExact(intDiv(recv_ns, 1000000000)), countIf(node = 'b') FROM lake." + c.table); got != c.want {
			t.Errorf("%s: %q rows, seconds and rows of node b, wanted %q", c.table, got, c.want)
		}
	}
}

// Node a is back and hears heartbeats, and its book comes half a minute later. That time is filled as well.
func TestABookThatComesLaterThanTheConnectionIsFilledUntilThen(t *testing.T) {
	w := newWorld(t)
	w.only = nil
	lines := func(from, to int, form string) (all []string) {
		for second := from; second <= to; second++ {
			all = append(all, at(0, second, strings.ReplaceAll(form, "SECOND", fmt.Sprint(second))))
		}
		return all
	}
	const when = `"time":"2030-01-01T00:00:00.000000Z"}`
	beat := `{"type":"heartbeat","product_id":"BTC-USD","sequence":SECOND,"last_trade_id":1,` + when
	book := func(node int) string {
		return fmt.Sprintf(`{"type":"l2update","product_id":"BTC-USD","changes":[["buy","90.01","SECOND.%d"]],`, node) + when
	}
	put := func(node string, parts ...[]string) {
		w.putMarket(fmt.Sprintf("live/v1/node=%s/date=2030-01-01/hour=00/stream=coinbase-BTC/%d.tsv.zst", node, testdataStart+7), slices.Concat(parts...))
	}
	put("a", lines(0, 40, book(1)), []string{noteAt(60, "disconnected"), noteAt(79, "connected")}, lines(80, 110, beat), lines(111, 290, book(1)))
	put("b", lines(0, 290, book(2)), []string{noteAt(291, "gap"), noteAt(292, "gap"), noteAt(293, "gap")})
	w.load()
	if got := w.ask("SELECT count(), uniqExact(recv_ns) FROM lake.under_book"); got != "291\t291" {
		t.Errorf("%q rows and seconds of the book, wanted 291 of each", got)
	}
}

// Node b was down and sent its files days later. They fill what node a lacks, also when node a had the hour for itself until then.
func TestAFileThatComesAfterDaysStillFillsTheHour(t *testing.T) {
	w := newWorld(t)
	w.put("a", "ticker", 0, append(append(quotesAt(3, 2, 0, 40), noteAt(60, "disconnected"), noteAt(79, "connected")), quotesAt(4, 2, 80, 290)...))
	w.load()
	w.clock = w.clock.Add(72 * time.Hour)
	w.put("b", "ticker", 0, append(quotesAt(9, 5, 0, 290), noteAt(291, "gap"), noteAt(292, "gap"), noteAt(293, "gap")))
	w.load()
	if got := w.ask(secondsOfQuotes); got != "291\t291" {
		t.Errorf("%q rows and messages, wanted 291 of each", got)
	}
}
