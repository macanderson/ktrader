package main

import (
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"
)

func TestEveryLineIsOneRowOnce(t *testing.T) {
	w := newWorld(t)
	lines := w.corpus()
	if !w.load() {
		t.Fatal("the loader found nothing to do in a bucket full of files")
	}
	// One node for each stream and hour, and both for trades.
	loaded := strings.Split(w.ask("SELECT src_key FROM lake.loaded WHERE position(version, '"+fillMark+"') = 0 ORDER BY src_key"), "\n")
	if len(loaded) != len(lines) {
		t.Errorf("%d files are loaded, wanted %d", len(loaded), len(lines))
	}
	for _, key := range loaded {
		if _, wanted := lines[key]; !wanted {
			t.Errorf("%s is loaded, and the other node's file was to be taken", key)
		}
	}
	// Node b was away in the books, so node a's file was compared with its own. It has nothing that b lacks.
	if got, want := w.ask("SELECT src_key, lines, rows FROM lake.loaded WHERE position(version, '"+fillMark+"') > 0"),
		fmt.Sprintf("tape/v1/node=a/date=2030-01-01/hour=00/stream=books-00/%d.tsv.zst\t0\t0", testdataStart+7); got != want {
		t.Errorf("filled from %q, wanted %q", got, want)
	}
	for _, part := range []string{"_fast", "_older", ""} {
		rows := w.rowsOf(part)
		for key, want := range lines {
			if rows[key] != want {
				t.Errorf("%s has %d lines that are not empty and %d rows in the tables' part %q", key, want, rows[key], part)
			}
		}
		if len(rows) != len(lines) {
			t.Errorf("the tables' part %q holds rows of %d files, wanted %d", part, len(rows), len(lines))
		}
	}
	for key, want := range lines {
		if got, want := w.ask("SELECT lines - blank, rows FROM lake.loaded WHERE src_key = "+text(key)), fmt.Sprintf("%d\t%d", want, want); got != want {
			t.Errorf("`loaded` says %q of %s, wanted %q", got, key, want)
		}
	}
	before := w.picture()
	if !strings.Contains(before, "began and not ended\t0\n") {
		t.Errorf("a file began and did not end:\n%s", before)
	}
	// The fast part, the bucket and the view hold the same rows of every table.
	rows := map[string]string{}
	for _, line := range strings.Split(before, "\n") {
		if table, rest, found := strings.Cut(line, "\t"); found {
			rows[table] = rest
		}
	}
	for table, fast := range rows {
		table, isFast := strings.CutSuffix(table, "_fast")
		// The view with every row: `trades` has one of its own for that.
		view, found := rows[table+heard]
		if !found {
			view = rows[table]
		}
		if isFast && (rows[table+"_older"] != fast || view != fast) {
			t.Errorf("%s: the fast table has %q, the Parquet %q and the view %q (rows, a hash of them, lines)", table, fast, rows[table+"_older"], view)
		}
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check of a day that is loaded whole: %v\n%s", err, said)
	}
	// A second start finds nothing to do and changes nothing.
	if w.load() {
		t.Error("a second start found work")
	}
	if after := w.picture(); after != before {
		t.Errorf("a second start changed the lake.\nbefore:\n%s\nafter:\n%s", before, after)
	}
}

// Counts only: the rows that are kept shut are made up here, and still no test prints one.
// What a file weighs is what it costs for good: pass.go, `loaderSettings`.
func TestParquetIsPackedTightlyAndHasNoBloomFilter(t *testing.T) {
	w := newWorld(t)
	w.corpus()
	w.load()
	for _, folder := range []string{"v1", "v1-sealed"} {
		of := "s3(" + text(w.set.url(lakeBucket, folder+"/**.parquet")) + ", 'ParquetMetadata')"
		if got := w.ask("SELECT DISTINCT arrayJoin(columns.compression) FROM " + of); got != "ZSTD" {
			t.Errorf("the columns in %s are packed with %q, wanted ZSTD", folder, got)
		}
		if got := w.number("SELECT sum(arraySum(g -> arraySum(c -> greatest(c.bloom_filter_bytes, 0), g.columns), row_groups)) FROM " + of); got != 0 {
			t.Errorf("the files in %s hold %d bytes of bloom filters, wanted none", folder, got)
		}
	}
}

func TestRowsThatAreKeptShutGoToTheirOwnPlace(t *testing.T) {
	w := newWorld(t)
	w.corpus()
	w.load()
	from := madeUpSeal[0].from.UnixNano()
	for _, table := range []string{"trades", "quotes", "book_changes", "book_full", "life"} {
		// And a row that has to say its market and does not: the line of the list touches every file here.
		shut := fmt.Sprintf("((startsWith(ticker, 'KXSHUT') AND recv_ns >= %d) OR ticker = '')", from)
		if table == "life" {
			// A message about an event or a series names no market, and any message can name
			// the series somewhere else in its text.
			shut = fmt.Sprintf("(series = 'KXSHUT' OR match(body, '\\\\bKXSHUT\\\\b')) AND recv_ns >= %d", from)
		}
		if n := w.number("SELECT count() FROM lake." + table + " WHERE " + shut); n != 0 {
			t.Errorf("lake.%s holds %d rows of the market that is kept shut, from the moment on that shuts it", table, n)
		}
		if n := w.number("SELECT count() FROM lake_sealed." + table); n == 0 {
			t.Errorf("lake_sealed.%s is empty, and the made-up files hold such rows", table)
		}
		if n := w.number("SELECT count() FROM lake_sealed." + table + " WHERE NOT (" + shut + ")"); n != 0 {
			t.Errorf("lake_sealed.%s holds %d rows that nothing shuts", table, n)
		}
		for _, folder := range []string{"v1", "v1-sealed"} {
			if len(w.s3.names(lakeBucket+"/"+folder+"/"+table+"/date=2030-01-01/hour=00/")) == 0 {
				t.Errorf("no Parquet object under %s/%s/date=2030-01-01/hour=00/", folder, table)
			}
		}
	}
	// The same market before that moment is open.
	if n := w.number(fmt.Sprintf("SELECT count() FROM lake.trades WHERE startsWith(ticker, 'KXSHUT') AND recv_ns < %d", from)); n == 0 {
		t.Error("lake.trades holds no row of the market from before it was shut")
	}
	// A line that nobody could read has no market. In a stream that carries the shut market it is
	// kept shut, in the index's stream it is open.
	if n := w.number("SELECT count() FROM lake_sealed.notes WHERE event = 'lake: unreadable' AND position(src_key, '/stream=index') > 0"); n != 0 {
		t.Errorf("%d unreadable lines of the index are kept shut, and the index carries no market", n)
	}
	if n := w.number("SELECT count() FROM lake.notes WHERE event = 'lake: unreadable' AND position(src_key, '/stream=books-00/') > 0"); n != 0 {
		t.Errorf("%d unreadable lines of the books are open, and the books carry the market that is kept shut", n)
	}
	if n := w.number("SELECT count() FROM lake_sealed.notes WHERE event = 'lake: unreadable' AND position(src_key, '/stream=books-00/') > 0"); n == 0 {
		t.Error("the made-up books hold a line that nobody can read, and it is not among the rows that are kept shut")
	}
}

// A new line in the list of what is kept shut moves the rows that are loaded already, and
// taking it away moves them back.
func TestAChangedListOfWhatIsShutMovesWhatIsLoaded(t *testing.T) {
	w := newWorld(t)
	w.first()
	w.load()
	before := w.picture()
	open := w.number("SELECT count() FROM lake.quotes")
	if open == 0 || w.number("SELECT count() FROM lake_sealed.quotes") != 0 {
		t.Fatal("the made-up quotes were all to be open")
	}
	w.seal = append([]sealLine{{series: "KXMADEUP", from: madeUpSeal[0].from.Add(-time.Hour)}}, madeUpSeal...)
	if !w.load() {
		t.Fatal("the loader found nothing to do after the list changed")
	}
	if n := w.number("SELECT count() FROM lake.quotes"); n != 0 {
		t.Errorf("%d quotes are open after their market was shut", n)
	}
	if n := w.number("SELECT count() FROM lake_sealed.quotes"); n != open {
		t.Errorf("%d quotes are kept shut, wanted all %d", n, open)
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check after the list changed: %v\n%s", err, said)
	}
	w.seal = madeUpSeal
	w.load()
	sameLake(t, "the list is as it was", w.picture(), before)
}

// The same key with other content: its old rows go and its new ones come, none twice.
func TestAFileThatChangedIsLoadedAgain(t *testing.T) {
	w := newWorld(t)
	w.first()
	w.load()
	w.second()
	if !w.load() {
		t.Fatal("the loader found nothing to do after two files changed")
	}
	changed := w.picture()
	if said, err := w.check(); err != nil {
		t.Errorf("the check after two files changed: %v\n%s", err, said)
	}
	// Node a's ticker has two breaks now, so node b's file took its place.
	if got := w.ask("SELECT DISTINCT node FROM lake.quotes"); got != "b" {
		t.Errorf("the quotes are of node %q, wanted b: a has breaks", got)
	}
	w.empty()
	w.load()
	sameLake(t, "loaded in two steps", changed, w.picture())
}

// Both recorders hear every trade, and both files are loaded. `trades` gives one row a trade,
// the one of the node that heard it first, and `trades_heard` every node's row.
func TestATradeThatBothNodesHeardIsOneRow(t *testing.T) {
	w := newWorld(t)
	w.put("a", "trades", 0, madeUp(t, "trades", 0, 1))
	w.put("b", "trades", 0, madeUp(t, "trades", 0, 0))
	// Ten minutes later node a was away, and only node b heard the trades.
	w.put("b", "trades", 10, madeUp(t, "trades", 10, 0, "KXMADEUP", "KXLATER", "-4aaa-", "-4ddd-", "-4bbb-", "-4eee-", "-4ccc-", "-4fff-", "-0000-4000-", "-1111-4000-"))
	w.put("a", "trades", 15, madeUp(t, "trades", 15, 0, "KXMADEUP", "KXSHUT"))
	w.put("b", "trades", 15, madeUp(t, "trades", 15, 1, "KXMADEUP", "KXSHUT"))
	w.load()
	for _, database := range []string{"lake", "lake_sealed"} {
		heard := w.ask("SELECT count(), uniqExact(ticker, trade_id), sum(qty) FROM " + database + ".trades_heard WHERE trade_id != ''")
		one := w.ask("SELECT count(), uniqExact(ticker, trade_id), sum(qty) FROM " + database + ".trades WHERE trade_id != ''")
		want := w.ask("SELECT uniqExact(ticker, trade_id), uniqExact(ticker, trade_id), sum(qty) FROM (SELECT ticker, trade_id, any(qty) AS qty FROM " + database + ".trades_heard WHERE trade_id != '' GROUP BY ticker, trade_id)")
		if one != want || heard == one || strings.HasPrefix(want, "0\t") {
			t.Errorf("%s.trades gives %q (rows, trades, contracts), wanted %q, and every node's rows are %q", database, one, want, heard)
		}
		// Of the node that heard it first: node b, but for the trades that only node a has.
		if got := w.ask("SELECT DISTINCT node FROM " + database + ".trades WHERE trade_id != '' AND NOT startsWith(ticker, 'KXLATER')"); got != "b" && database == "lake" {
			t.Errorf("%s.trades has the rows of node %q, wanted those of b, which heard each trade a second before a", database, got)
		}
		// A trade without an id cannot be joined: every node's row of it stays.
		if all, one := w.number("SELECT count() FROM "+database+".trades_heard WHERE trade_id = ''"), w.number("SELECT count() FROM "+database+".trades WHERE trade_id = ''"); all != one {
			t.Errorf("%s.trades has %d rows without an id of a trade, and %d were heard", database, one, all)
		}
		// Both parts of the view: the same from the fast disk and from the bucket.
		if fast, older := w.ask("SELECT count(), sum(cityHash64(*)) FROM (SELECT * FROM "+database+".trades_fast ORDER BY ticker, recv_ns, node LIMIT 1 BY ticker, trade_id, ts_ms, if(trade_id = '', (toString(src_key), src_line), ('', 0)))"),
			w.ask("SELECT count(), sum(cityHash64(*)) FROM "+database+".trades"); fast != older {
			t.Errorf("%s.trades gives %q (rows, a hash of them), and its fast part alone %q", database, older, fast)
		}
	}
	// A question by the market or by the time of the trade reaches the fast table's index: it is
	// answered before the nodes' rows are joined. Without that every question reads every trade.
	plan := w.ask("EXPLAIN indexes = 1 SELECT count() FROM lake.trades WHERE ticker = 'KXMADEUP-30JAN01-T1' AND ts_ms > 5")
	if !strings.Contains(plan, "Condition: and((ticker in ") && !strings.Contains(plan, "Condition: (ticker in ") || !strings.Contains(plan, "ts_ms > 5") || strings.Index(plan, "LimitBy") > strings.Index(plan, "ts_ms > 5") {
		t.Errorf("a condition on ticker and ts_ms is not applied below the join of the nodes' rows:\n%s", plan)
	}
	// And one by the time of the trade alone skips the days that it does not ask for.
	if plan := w.ask("EXPLAIN indexes = 1 SELECT count() FROM lake.trades WHERE ts_ms > 5"); !strings.Contains(plan, "Name: ts_ms_range") {
		t.Errorf("a condition on ts_ms does not reach the index of the fast table:\n%s", plan)
	}
	// The same rows after the day has left the fast disk.
	before := w.ask("SELECT count(), sum(cityHash64(*)) FROM lake.trades")
	w.clock = w.clock.Add(100 * 24 * time.Hour)
	w.load()
	if n := w.number("SELECT count() FROM lake.trades_fast"); n != 0 {
		t.Fatalf("%d trades are on the fast disk after 100 days", n)
	}
	if after := w.ask("SELECT count(), sum(cityHash64(*)) FROM lake.trades"); after != before {
		t.Errorf("from the bucket lake.trades gives %q (rows, a hash of them), wanted %q", after, before)
	}
}

// A message about a combo names the markets that it is made of, and what it says of a leg is
// what that market came to. So it is kept shut by every market that it names, wherever in it.
func TestAMessageThatNamesAShutMarketAnywhereIsKeptShut(t *testing.T) {
	w := newWorld(t)
	withLeg := func(minute int, series string) []string {
		return madeUp(t, "life-combos", minute, 0, `"event_type":"created"`,
			`"event_type":"created","made_up_legs":[{"market_ticker":"`+series+`-30JAN01-T1","made_up_result":"yes"}]`)
	}
	w.put("a", "life-combos", 0, withLeg(0, "KXSHUT"))
	w.put("a", "life-combos", 10, withLeg(10, "KXSHUT"))
	w.put("a", "life-combos", 15, withLeg(15, "KXMADEUP"))
	w.load()
	from := madeUpSeal[0].from.UnixNano()
	const names = "position(body, 'KXSHUT-30JAN01-T1') > 0"
	if n := w.number(fmt.Sprintf("SELECT count() FROM lake.life WHERE %s AND recv_ns >= %d", names, from)); n != 0 {
		t.Errorf("lake.life holds %d messages that name a market which is kept shut, from the moment on that shuts it", n)
	}
	if n := w.number("SELECT count() FROM lake_sealed.life WHERE " + names); n == 0 {
		t.Error("lake_sealed.life holds no message that names the shut market")
	}
	if n := w.number(fmt.Sprintf("SELECT count() FROM lake_sealed.life WHERE NOT (%s AND recv_ns >= %d)", names, from)); n != 0 {
		t.Errorf("lake_sealed.life holds %d rows that nothing shuts", n)
	}
	if before, other := w.number(fmt.Sprintf("SELECT count() FROM lake.life WHERE %s AND recv_ns < %d", names, from)),
		w.number("SELECT count() FROM lake.life WHERE position(body, 'KXMADEUP-30JAN01-T1') > 0"); before == 0 || other == 0 {
		t.Errorf("lake.life holds %d messages that name the market before it was shut and %d that name an open one, wanted some of both", before, other)
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check: %v\n%s", err, said)
	}
}

// `notes` has whole messages too: one of a type that no table takes, with a market of its own that
// is open, and the name of a shut one somewhere in its text.
func TestAMessageOfAnUnknownTypeThatNamesAShutMarketIsKeptShut(t *testing.T) {
	w := newWorld(t)
	line := func(minute int, text string) string {
		return fmt.Sprintf("%d\t%s", testdataStart+uint64(time.Duration(minute)*time.Minute)+1000003, text)
	}
	message := func(leg string) string {
		return `{"type":"made_up_combo_kind","sid":14,"seq":1,"msg":{"market_ticker":"KXMVEMADEUP-30JAN01-M1","made_up_legs":[{"market_ticker":"` + leg + `-30JAN01-T1","made_up_result":"yes","made_up_price":"0.9700"}]}}`
	}
	w.put("a", "life-combos", 0, []string{line(0, message("KXSHUT"))})
	w.put("a", "life-combos", 10, []string{line(10, message("KXSHUT")), "", line(11, message("KXMADEUP")), "",
		// The recorder's own note holds no price. A reader of an open book needs every one.
		line(12, `{"type":"tape","event":"refused","action":"get_snapshot","market":"KXSHUT-30JAN01-T1"}`)})
	w.load()
	const names = "position(body, 'KXSHUT-30JAN01-T1') > 0 AND event = 'lake: unknown type'"
	from := madeUpSeal[0].from.UnixNano()
	if n := w.number(fmt.Sprintf("SELECT count() FROM lake.notes WHERE %s AND recv_ns >= %d", names, from)); n != 0 {
		t.Errorf("lake.notes holds %d messages that name a market which is kept shut, from the moment on that shuts it", n)
	}
	if got := w.ask(fmt.Sprintf("SELECT count(), countIf(%s AND recv_ns >= %d) FROM lake_sealed.notes", names, from)); got != "1\t1" {
		t.Errorf("lake_sealed.notes has %q rows and rows that name the shut market, wanted one and the same", got)
	}
	if got := w.ask("SELECT event, count() FROM lake.notes GROUP BY event ORDER BY event"); got != "lake: unknown type\t2\nrefused\t1" {
		t.Errorf("lake.notes has %q, wanted the message from before the market was shut, the one that names an open market, and the recorder's note", got)
	}
	if said, err := w.check(); err != nil {
		t.Errorf("the check: %v\n%s", err, said)
	}
	// And `lake check` sees such a row on the open side.
	w.spoil("INSERT INTO lake.notes_fast SELECT * FROM lake_sealed.notes_fast")
	if said, err := w.check(); !errors.Is(err, differs) || !strings.Contains(said, "lake.`notes_fast` holds 1 rows of 2030-01-01 that the list keeps shut") {
		t.Errorf("the check of a lake with a message on the wrong side: %v\n%s", err, said)
	}
}

// questionsOf gives the questions of README.md by their numbers, each about a made-up market and day.
func questionsOf(t *testing.T) map[string]string {
	t.Helper()
	readme, err := os.ReadFile("README.md")
	if err != nil {
		t.Fatal(err)
	}
	questions := map[string]string{}
	for _, found := range regexp.MustCompile("(?s)\n### (\\d+)\\. [^\n]+\n.*?```sql\n(.*?)```").FindAllStringSubmatch(string(readme), -1) {
		questions[found[1]] = strings.NewReplacer("{day:Date}", "toDate('2030-01-01')", "{ticker:String}", "'KXMADEUP-30JAN01-T1'").Replace(found[2])
	}
	return questions
}

// README.md's questions about trades, through the loader's own views: a trade that a second node
// heard as well changes no answer but the newest row's. ask/ask.test.mjs runs all ten as `author`.
func TestTheQuestionsAboutTradesCountEachTradeOnce(t *testing.T) {
	questions := questionsOf(t)
	w := newWorld(t)
	w.put("a", "trades", 0, madeUp(t, "trades", 0, 0))
	w.load()
	asked := []string{"3", "4", "5"}
	before := map[string]string{}
	for _, n := range asked {
		if before[n] = w.ask(questions[n]); before[n] == "" {
			t.Fatalf("question %s gives no row", n)
		}
	}
	if want := "KXMADEUP\t2\t3\t137.25"; before["3"] != want {
		t.Errorf("question 3 gives %q (series, markets, trades, contracts), wanted %q", before["3"], want)
	}
	newest := w.ask(questions["2"])
	w.put("b", "trades", 0, madeUp(t, "trades", 0, 1))
	w.load()
	if n := w.number("SELECT uniqExact(node) FROM lake.trades_heard"); n != 2 {
		t.Fatalf("the trades are of %d nodes, wanted 2", n)
	}
	for _, n := range asked {
		if after := w.ask(questions[n]); after != before[n] {
			t.Errorf("question %s counts a trade that both nodes heard twice. It gives\n%s\nwanted\n%s", n, after, before[n])
		}
	}
	if got := w.ask(questions["2"]); got <= newest {
		t.Errorf("question 2 gives %q after a newer row came, and %q before", got, newest)
	}
}
