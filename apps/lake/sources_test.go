// Every source of the lake beside the tape: Kraken and Bitstamp, Polymarket with the match list,
// Kalshi's reference data, and the walk through Kalshi's past. Each line here is made up.
package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Made-up markets of Polymarket: a condition, and its two outcomes.
type made struct{ condition, up, down string }

func madeMarket(n int) made {
	return made{"0xAB" + fmt.Sprintf("%062d", n), fmt.Sprintf("7%074d1", n), fmt.Sprintf("7%074d2", n)}
}

// What `match` says of them in these tests: twinned with an open market, with one that is kept
// shut from 00:07:30 on, and with none.
var ofOpen, ofShut, ofNobody = madeMarket(1), madeMarket(2), madeMarket(3)

// at is a line received so many minutes and seconds into 1 January 2030, UTC.
func at(minute, second int, body string) string {
	return fmt.Sprintf("%d\t%s", testdataStart+uint64(time.Duration(minute)*time.Minute+time.Duration(second)*time.Second), body)
}

func atMs(minute, second int) int64 {
	return int64(testdataStart/1_000_000) + int64(minute*60+second)*1000
}

// pair is a row of the match list as `tape poly` writes it (apps/tape/match, `Row`).
func pair(asset string, m made, ticker, kind string) string {
	return fmt.Sprintf(`{"condition_id":%q,"asset_id":%q,"kalshi_ticker":%q,"kind":%q,"differs":"","why":"made up","checked_by":"rule:made-up","from_ts":0,"to_ts":0,"kalshi_side":"yes","family":"updown","outcome":"Up"}`,
		m.condition, asset, ticker, kind)
}

// twinned gives the lines of the match list that say of both outcomes whose twin they are.
func twinned(minute int, m made, ticker, kind string) []string {
	return []string{at(minute, 0, pair(m.up, m, ticker, kind)), at(minute, 0, pair(m.down, m, ticker, kind))}
}

func quoteOf(minute, second int, m made) string {
	return at(minute, second, fmt.Sprintf(`{"event_type":"best_bid_ask","market":%q,"asset_id":%q,"best_bid":"0.48","best_ask":"0.52","spread":"0.04","timestamp":"%d"}`, m.condition, m.up, atMs(minute, second)))
}

// putMarket puts a raw file where its recorder writes it: `reference` beside the tape, the others
// into the market's bucket.
func (w *world) putMarket(key string, lines []string) rawFile {
	w.t.Helper()
	for _, s := range sources(w.set) {
		if f, ok := s.parse(key); ok && s.name != "tape" {
			w.s3.put(s.bucket+"/"+key, compressed(w.t, []byte(strings.Join(lines, "\n")+"\n")))
			return f
		}
	}
	w.t.Fatalf("no source can read the made-up key %s", key)
	return rawFile{}
}

// putIn writes a raw file of a source without nodes into 1 January 2030, 00:00 UTC.
func (w *world) putIn(prefix, stream string, minute int, lines []string) rawFile {
	w.t.Helper()
	return w.putMarket(fmt.Sprintf("%s/v1/date=2030-01-01/hour=00/stream=%s/%d.tsv.zst", prefix, stream, testdataStart+uint64(minute)*uint64(time.Minute)+7), lines)
}

// putTestdata puts the made-up files of ../sql/<folder> into the bucket.
func (w *world) putTestdata(folder string) (files []rawFile, lines map[string]uint64) {
	w.t.Helper()
	lines = map[string]uint64{}
	paths, err := filepath.Glob("sql/" + folder + "/*/v1/date=*/hour=*/stream=*/*.tsv")
	if err != nil || len(paths) == 0 {
		w.t.Fatalf("no made-up files in sql/%s: %v", folder, err)
	}
	for _, path := range paths {
		body, err := os.ReadFile(path)
		if err != nil {
			w.t.Fatal(err)
		}
		all := strings.Split(strings.TrimSuffix(string(body), "\n"), "\n")
		f := w.putMarket(strings.TrimPrefix(path, "sql/"+folder+"/")+".zst", all)
		files, lines[f.key] = append(files, f), filled(all)
	}
	return files, lines
}

// reference gives lines as apps/lake/reference writes them, of the series `series`.
func reference(minute int, series string) map[string][]string {
	one := func(kind, msg string) string {
		return at(minute, 0, fmt.Sprintf(`{"type":%q,"from":"/made-up","sent_ms":%d,"msg":%s}`, kind, atMs(minute, 0), msg))
	}
	return map[string][]string{
		"series":     {one("series", fmt.Sprintf(`{"ticker":%q,"title":"Made up"}`, series))},
		"events":     {one("event", fmt.Sprintf(`{"event_ticker":"%[1]s-30JAN01","series_ticker":%[1]q,"title":"Made up"}`, series))},
		"markets":    {one("market", fmt.Sprintf(`{"ticker":"%[1]s-30JAN01-T1","event_ticker":"%[1]s-30JAN01","title":"Made up"}`, series)), "", note(minute, 1, "page")},
		"milestones": {one("milestone", fmt.Sprintf(`{"id":"made-up-%s","title":"Made up","related_event_tickers":["%[1]s-30JAN01"]}`, series))},
		// The recorder names the milestone's events beside Kalshi's object, which names none.
		"live": {strings.Replace(one("live_data", fmt.Sprintf(`{"milestone_id":"made-up-%s","details":{"about":"made up"}}`, strings.ToLower(series[2:]))), `,"msg":`, fmt.Sprintf(`,"event_tickers":["%s-30JAN01"],"msg":`, series), 1)},
	}
}

func pastTrade(ticker, id string, minute, second int) string {
	// Fetched a day later: the time of receipt says nothing of the trade.
	return at(24*60, 0, fmt.Sprintf(`{"type":"trade","from":"/markets/trades","sent_ms":%d,"msg":{"trade_id":%q,"ticker":%q,"created_time":%q,"yes_price_dollars":"0.4800","no_price_dollars":"0.5200","count_fp":"3.00","taker_side":"yes","taker_outcome_side":"yes","is_block_trade":false}}`,
		atMs(24*60, 0), id, ticker, time.UnixMilli(atMs(minute, second)).UTC().Format("2006-01-02T15:04:05.000000Z")))
}

func pastCandle(ticker string, minute int) string {
	return at(24*60, 0, fmt.Sprintf(`{"type":"candle","from":"/markets/candlesticks","sent_ms":%d,"ticker":%q,"msg":{"end_period_ts":%d,"yes_bid":{"open_dollars":"0.4100","low_dollars":"0.4000","high_dollars":"0.4300","close_dollars":"0.4200"},"yes_ask":{"open_dollars":"0.4400","low_dollars":"0.4300","high_dollars":"0.4600","close_dollars":"0.4500"},"price":{"open_dollars":"0.4250","low_dollars":"0.4200","high_dollars":"0.4350","close_dollars":"0.4300","mean_dollars":"0.4275","previous_dollars":"0.4150"},"volume_fp":"19.00","open_interest_fp":"100.50"}}`,
		atMs(24*60, 0), ticker, atMs(minute, 0)/1000+60))
}

// sides says of each line of a file where its rows are: `open`, `shut`, or `both`, with the table.
func (w *world) sides(f rawFile) map[int]string {
	w.t.Helper()
	var parts []string
	for _, t := range f.source.tables {
		for _, k := range kinds {
			side := "open"
			if k == sealed {
				side = "shut"
			}
			parts = append(parts, fmt.Sprintf("SELECT DISTINCT src_line, '%s %s' AS at FROM %s.%s WHERE src_key = %s", side, t.name, k.database, name(t.name+"_fast"), text(f.key)))
		}
	}
	found := map[int]string{}
	for _, line := range strings.Split(w.ask("SELECT src_line, arrayStringConcat(arraySort(groupArray(at)), ', ') FROM ("+strings.Join(parts, " UNION ALL ")+") GROUP BY src_line"), "\n") {
		if n, at, ok := strings.Cut(line, "\t"); ok {
			number, _ := strconv.Atoi(n)
			found[number] = at
		}
	}
	return found
}

// sorted fails unless each line of the file lies where `want` says, in the order of the lines.
func (w *world) sorted(f rawFile, want ...string) {
	w.t.Helper()
	got := w.sides(f)
	for i, one := range want {
		if got[i+1] != one {
			w.t.Errorf("line %d of %s lies in %q, wanted %q", i+1, f.key, got[i+1], one)
		}
	}
	if len(got) != len(want) {
		w.t.Errorf("%s has rows of %d lines, wanted %d", f.key, len(got), len(want))
	}
}

func (w *world) well() {
	w.t.Helper()
	if said, err := w.check(); err != nil || !strings.Contains(said, "nothing differs") {
		w.t.Errorf("the check: %v\n%s", err, said)
	}
}

// Every source at once, as the program runs: each line that is not empty has its rows, in every
// part of every table, a second start finds nothing to do, and the check counts all of them.
func TestEverySourceIsLoadedWholeAndOnce(t *testing.T) {
	w := newWorld(t)
	w.only = nil
	lines := w.corpus()
	w.seal = append(slices.Clone(madeUpSeal), sealLine{series: "KXLATER", from: w.set.since.AddDate(1, 0, 0)})
	files := map[string]rawFile{}
	add := func(f rawFile, body []string) { files[f.key], lines[f.key] = f, filled(body) }
	for _, folder := range []string{"under_testdata", "poly_testdata", "bots_testdata"} {
		found, counted := w.putTestdata(folder)
		for _, f := range found {
			files[f.key], lines[f.key] = f, counted[f.key]
		}
	}
	match := slices.Concat(twinned(0, ofOpen, "KXMADEUP-30JAN01-T1", "same"), []string{""}, twinned(0, ofShut, "KXSHUT-30JAN01-T1", "near"))
	add(w.putIn("poly", matchStream, 0, match), match)
	for _, minute := range []int{1, 20} {
		for stream, body := range reference(minute, "KXSHUT") {
			add(w.putIn("rest", stream, minute, body), body)
		}
	}
	trades := []string{pastTrade("KXMADEUP-30JAN01-T1", "made-up-past", 1, 0), "", note(24*60, 1, "connected"), pastTrade("KXSHUT-30JAN01-T1", "made-up-shut", 10, 0)}
	add(w.putIn("rest", "past-trades", 0, trades), trades)
	candles := []string{pastCandle("KXMADEUP-30JAN01-T1", 1), pastCandle("KXSHUT-30JAN01-T1", 10)}
	add(w.putIn("rest", "past-candles", 0, candles), candles)
	// What lies beside the raw files and is none.
	w.s3.put(marketBucket+"/rest/v1/_state/past-walk.json", []byte("{}"))
	w.s3.put(marketBucket+"/rest/v1/_lists/past-markets/date=2030-01-01.txt", []byte("KXMADEUP-30JAN01-T1\n"))

	if !w.load() {
		t.Fatal("the loader did nothing")
	}
	picture := w.picture()
	if w.load() {
		t.Error("a second start found work in a lake that is whole")
	}
	sameLake(t, "after a second start", w.picture(), picture)

	for _, part := range []string{"_fast", "_older"} {
		var tables []string
		for _, table := range w.loader().tables() {
			for _, k := range kinds {
				tables = append(tables, fmt.Sprintf("SELECT toString(src_key) AS src_key, src_line FROM %s.%s", k.database, name(table.name+part)))
			}
		}
		got := map[string]uint64{}
		for _, line := range strings.Split(w.ask("SELECT src_key, uniqExact(src_line) FROM ("+strings.Join(tables, " UNION ALL ")+") GROUP BY src_key"), "\n") {
			key, n, _ := strings.Cut(line, "\t")
			got[key], _ = strconv.ParseUint(n, 10, 64)
		}
		for key, want := range lines {
			if got[key] != want {
				t.Errorf("%s has %d lines that are not empty, and %d of them have rows in the tables' part %s", key, want, got[key], part)
			}
		}
		if len(got) != len(lines) {
			t.Errorf("the part %s has rows of %d files, wanted %d", part, len(got), len(lines))
		}
	}
	// Each table of each source got rows from these files: no stream ends nowhere.
	for _, s := range w.loader().sources {
		for _, table := range s.tables {
			n := w.number(fmt.Sprintf("SELECT (SELECT count() FROM lake.%[1]s WHERE %[2]s) + (SELECT count() FROM lake_sealed.%[1]s WHERE %[2]s)", name(table.name+"_fast"), s.rows()))
			if n == 0 {
				t.Errorf("the source %s put no row into %s", s.name, table.name)
			}
		}
	}
	w.well()
}

// Which rows of the recorders over REST are kept shut. The list: KXSHUT from 00:07:30 on.
func TestWhatIsKeptShutOfTheRecordersOverREST(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"reference", "past"}
	rest := func(stream string, minute int, lines ...string) rawFile {
		return w.putIn("rest", stream, minute, lines)
	}
	table := map[string]string{"series": "ref_series", "events": "ref_events", "markets": "ref_markets", "milestones": "ref_milestones", "live": "ref_live"}
	before, after, others := map[string]rawFile{}, map[string]rawFile{}, map[string]rawFile{}
	for stream := range table {
		before[stream] = rest(stream, 1, reference(1, "KXSHUT")[stream]...)
		after[stream] = rest(stream, 10, reference(10, "KXSHUT")[stream]...)
		others[stream] = rest(stream, 15, reference(15, "KXMADEUP")[stream]...)
	}
	object := func(kind, msg string) string {
		return fmt.Sprintf(`{"type":%q,"from":"/made-up","sent_ms":0,"msg":%s}`, kind, msg)
	}
	more := rest("markets", 20,
		// A combo of another series that names a market which is kept shut.
		at(20, 0, object("market", `{"ticker":"KXCOMBO-1","event_ticker":"KXCOMBO-1","mve_selected_legs":[{"market_ticker":"KXSHUT-30JAN01-T1","side":"yes"}]}`)),
		// What nobody knows is shut, whatever it names: a list of tomorrow, half a line, an event without a name here.
		at(20, 1, object("kind_of_tomorrow", `{"ticker":"KXMADEUP-1"}`)),
		at(20, 2, `{"type":"market","from":"/markets","sent_ms":0,"msg":{"ticker":"KXSHUT-30JAN01-T1","last_price_dollars":"0.9`),
		at(20, 3, `{"type":"tape","event":"unlisted","fields":{"beside":1}}`),
		at(20, 4, `{"type":"tape","event":"refused","why":"KXSHUT-30JAN01-T1"}`),
		// The time of receipt cannot be read: the file's own counts.
		"no-number\t"+object("market", `{"ticker":"KXSHUT-30JAN01-T1"}`),
	)
	trades := rest("past-trades", 0,
		pastTrade("KXSHUT-30JAN01-T1", "1", 7, 29),
		pastTrade("KXSHUT-30JAN01-T1", "2", 7, 30),
		pastTrade("KXMADEUP-30JAN01-T1", "3", 10, 0),
		// Trades without a time, without a ticker, and with a ticker in no column: a shut market's.
		at(24*60, 0, `{"type":"trade","from":"/x","sent_ms":0,"msg":{"trade_id":"4","ticker":"KXSHUT-30JAN01-T1"}}`),
		at(24*60, 0, `{"type":"trade","from":"/x","sent_ms":0,"msg":{"trade_id":"5","price":"0.9","created_time":"2030-01-01T00:10:00.000000Z"}}`),
		at(24*60, 0, `{"type":"trade","from":"/x","sent_ms":0,"msg":{"trade_id":"6","ticker":["KXSHUT-30JAN01-T1"]}}`),
		at(24*60, 0, `{"type":"trade_of_tomorrow","msg":{"market":"KXSHUT-30JAN01-T1","price":"0.9"}}`),
		at(24*60, 0, `{"type":"trade_of_tomorrow","msg":{"market":"nobody can tell","price":"0.9"}}`),
		at(24*60, 0, `{"type":"trade","from":"/x","sent_ms":0,"msg":{"trade_id":"7","pri`),
		at(24*60, 0, `{"type":"tape","event":"asked","ticker":"KXSHUT-30JAN01-T1"}`),
	)
	candles := rest("past-candles", 0,
		pastCandle("KXSHUT-30JAN01-T1", 7), pastCandle("KXSHUT-30JAN01-T1", 8), pastCandle("KXMADEUP-30JAN01-T1", 8))
	// A file of a whole day that began long before the list's moment: the file's name says nothing.
	day := w.putMarket(fmt.Sprintf("rest/v1/date=2029-12-31/hour=00/stream=past-trades/%d.tsv.zst", testdataStart-uint64(24*time.Hour)),
		[]string{pastTrade("KXSHUT-30JAN01-T1", "8", 10, 0), at(24*60, 0, `{"type":"trade","msg":{"half`), pastTrade("KXSHUT-30JAN01-T1", "9", 1, 30)})
	w.set.pastSince = w.set.since.AddDate(0, 0, -1)
	w.load()
	for stream, name := range table {
		page := []string(nil)
		if stream == "markets" {
			page = []string{"open notes"}
		}
		expect := func(f rawFile, side string) {
			t.Helper()
			got := w.sides(f)
			if got[1] != side+" "+name || (page != nil && got[3] != page[0]) {
				t.Errorf("%s lies in %v, wanted %s", f.key, got, side)
			}
		}
		expect(before[stream], "open")
		expect(after[stream], "shut")
		expect(others[stream], "open")
	}
	w.sorted(more, "shut ref_markets", "shut notes", "shut notes", "shut notes", "open notes", "shut ref_markets")
	w.sorted(trades, "open trades", "shut trades", "open trades", "shut trades", "shut trades", "shut trades", "shut notes", "shut notes", "shut notes", "open notes")
	w.sorted(candles, "open candles_1m", "shut candles_1m", "open candles_1m")
	w.sorted(day, "shut trades", "shut notes", "open trades")
	w.well()

	// A list that shuts it earlier moves the day's rows, in the old file too.
	w.seal = []sealLine{{series: "KXSHUT", from: w.set.since.Add(time.Minute)}}
	w.load()
	w.sorted(trades, "shut trades", "shut trades", "open trades", "shut trades", "shut trades", "shut trades", "shut notes", "shut notes", "shut notes", "open notes")
	w.sorted(day, "shut trades", "shut notes", "shut trades")
	w.well()
}

// A market of Polymarket is shut exactly as the Kalshi markets are whose twins it is.
func TestATwinIsShutAsItsKalshiMarketIs(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"poly"}
	w.putIn("poly", matchStream, 0, slices.Concat(twinned(0, ofOpen, "KXMADEUP-30JAN01-T1", "same"), twinned(0, ofShut, "KXSHUT-30JAN01-T1", "near")))
	event := func(minute int, kind string, m made, more string) string {
		return at(minute, 0, fmt.Sprintf(`{"event_type":%q,"market":%q,"asset_id":%q,%s"timestamp":"%d"}`, kind, strings.ToLower(m.condition), m.up, more, atMs(minute, 0)))
	}
	change := func(m made) string {
		return fmt.Sprintf(`{"asset_id":%q,"price":"0.5","size":"1","side":"BUY","best_bid":"0.5","best_ask":"0.6"}`, m.down)
	}
	messages := func(minute int, m made) []string {
		return []string{
			event(minute, "book", m, `"bids":[{"price":"0.48","size":"30"}],"asks":[],"hash":"made-up",`),
			at(minute, 0, fmt.Sprintf(`{"event_type":"price_change","market":%q,"price_changes":[%s,%s],"timestamp":"%d"}`, m.condition, change(m), change(m), atMs(minute, 0))),
			event(minute, "last_trade_price", m, `"price":"0.5","size":"1","side":"BUY","fee_rate_bps":"0",`),
			quoteOf(minute, 0, m),
			at(minute, 0, fmt.Sprintf(`{"event_type":"market_resolved","market":%q,"assets_ids":[%q,%q],"winning_outcome":"Up","timestamp":"%d"}`, m.condition, m.up, m.down, atMs(minute, 0))),
			at(minute, 0, fmt.Sprintf(`{"id":"1","title":"made up","markets":[{"conditionId":%q,"clobTokenIds":"[\"%s\",\"%s\"]"}]}`, m.condition, m.up, m.down)),
			event(minute, "event_of_tomorrow", m, ""),
		}
	}
	tables := []string{"poly_book_full", "poly_book_changes", "poly_trades", "poly_quotes", "poly_life", "poly_markets", "notes"}
	all := func(side string) []string {
		var want []string
		for _, table := range tables {
			want = append(want, side+" "+table)
		}
		return want
	}
	early, late := map[made]rawFile{}, map[made]rawFile{}
	for i, m := range []made{ofOpen, ofShut, ofNobody} {
		early[m] = w.putIn("poly", fmt.Sprintf("poly-0%d", i), 1, messages(1, m))
		late[m] = w.putIn("poly", fmt.Sprintf("poly-0%d", i), 10, messages(10, m))
	}
	list := func(m ...made) string {
		var all []string
		for _, one := range m {
			_, event, _ := strings.Cut(quoteOf(10, 0, one), "\t")
			all = append(all, event)
		}
		return at(10, 0, "["+strings.Join(all, ",")+"]")
	}
	mixed := w.putIn("poly", "poly-03", 10, []string{
		// One frame with events of several markets: each goes to its own side.
		list(ofOpen, ofShut), list(ofOpen, ofOpen), "",
		// A page with two markets of which one is shut.
		at(10, 0, fmt.Sprintf(`{"id":"1","markets":[{"conditionId":%q},{"conditionId":%q}]}`, ofOpen.condition, ofShut.condition)),
		// The recorder's own notes are open, but not what Polymarket says in them.
		at(10, 0, fmt.Sprintf(`{"type":"tape","event":"subscribe","assets":[%q]}`, ofShut.up)),
		at(10, 0, `{"type":"tape","event":"answer","text":"made up, and nobody can tell of what"}`),
		at(10, 0, fmt.Sprintf(`{"type":"tape","event":"answer","text":"about %s and %s"}`, ofOpen.up, ofNobody.up)),
		at(10, 0, fmt.Sprintf(`{"type":"tape","event":"answer","text":"about %s"}`, ofOpen.up)),
		at(10, 0, "PONG"),
		// Half a line: what it names whole is open, and what was cut off nobody can tell.
		at(10, 0, fmt.Sprintf(`[{"event_type":"best_bid_ask","market":%q,"best_bid":"0.4"},{"event_type":"best_bid_ask","market":"0xAB00`, ofOpen.condition)),
		// The list's moment goes by the later one of both times.
		quoteOf(7, 29, ofShut), quoteOf(7, 30, ofShut), strings.Replace(quoteOf(10, 0, ofShut), fmt.Sprint(atMs(10, 0)), fmt.Sprint(atMs(1, 0)), 1),
		// Polymarket cannot write a row of the match list.
		at(10, 0, pair(ofNobody.up, ofNobody, "KXMADEUP-30JAN01-T1", "same")),
		// A text that names a series which is kept shut.
		at(10, 0, fmt.Sprintf(`{"event_type":"event_of_tomorrow","market":%q,"why":"KXSHUT-30JAN01-T1"}`, ofOpen.condition)),
	})
	w.load()
	w.sorted(early[ofOpen], all("open")...)
	w.sorted(late[ofOpen], all("open")...)
	w.sorted(early[ofShut], all("open")...)
	w.sorted(late[ofShut], all("shut")...)
	// Nobody knows a twin: shut from the moment on at which a line of the list touches the file.
	w.sorted(early[ofNobody], all("shut")...)
	w.sorted(late[ofNobody], all("shut")...)
	got := w.sides(mixed)
	for line, want := range map[int]string{1: "open poly_quotes, shut poly_quotes", 2: "open poly_quotes", 4: "open poly_markets, shut poly_markets",
		5: "open notes", 6: "shut notes", 7: "shut notes", 8: "open notes", 9: "open notes", 10: "shut notes",
		11: "open poly_quotes", 12: "shut poly_quotes", 13: "shut poly_quotes", 14: "shut notes", 15: "shut notes"} {
		if got[line] != want {
			t.Errorf("line %d of %s lies in %q, wanted %q", line, mixed.key, got[line], want)
		}
	}
	w.well()

	// The word of `match` changes. A twin comes for the market of nobody, and the open one gets a
	// second twin that is shut. Each file that names one of them is sorted again, and no other.
	w.putIn("poly", matchStream, 11, slices.Concat(twinned(11, ofNobody, "KXMADEUP-30JAN01-T3", "same"), twinned(11, ofOpen, "KXSHUT-30JAN01-T9", "same")))
	before := w.ask("SELECT src_key, version FROM lake.loaded WHERE src_key = " + text(late[ofShut].key))
	w.load()
	w.sorted(early[ofNobody], all("open")...)
	w.sorted(late[ofNobody], all("open")...)
	w.sorted(early[ofOpen], all("open")...)
	w.sorted(late[ofOpen], all("shut")...)
	if after := w.ask("SELECT src_key, version FROM lake.loaded WHERE src_key = " + text(late[ofShut].key)); after != before {
		t.Errorf("a file that names neither has the version %s, before %s", after, before)
	}
	w.well()

	// The matcher takes its word back: the newest row of a pair counts.
	w.putIn("poly", matchStream, 12, slices.Concat(twinned(12, ofNobody, "KXMADEUP-30JAN01-T3", "no"), twinned(12, ofOpen, "KXSHUT-30JAN01-T9", "no")))
	w.load()
	w.sorted(late[ofNobody], all("shut")...)
	w.sorted(late[ofOpen], all("open")...)
	w.well()
	if w.load() {
		t.Error("another start found work again")
	}

	// A file of the match list itself is sorted by the market of Kalshi.
	if open, shut := w.number("SELECT count() FROM lake.match WHERE kalshi_ticker LIKE 'KXSHUT%' AND recv_ns >= "+fmt.Sprint(atMs(8, 0)*1_000_000)), w.number("SELECT count() FROM lake_sealed.match"); open != 0 || shut != 4 {
		t.Errorf("%d rows of a shut market are in the open match list and %d in the shut one, wanted 0 and 4", open, shut)
	}
	// The list of what is kept shut moves rows of twins too.
	w.seal = []sealLine{{series: "KXMADE", begins: true, from: w.set.since}}
	w.load()
	w.sorted(early[ofOpen], all("shut")...)
	w.well()
}

// A loader that runs hears of a twin after it has loaded the day: it looks at that day again by itself.
func TestARunningLoaderSortsOldDaysAgainWhenATwinComes(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"poly"}
	w.clock = w.set.since.AddDate(0, 0, 4).Add(10 * time.Minute)
	f := w.putIn("poly", "poly-00", 10, []string{quoteOf(10, 0, ofNobody)})
	l := w.loader()
	if err := l.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	rounds := func() {
		t.Helper()
		for range 20 {
			worked, err := l.round(context.Background())
			if err != nil {
				t.Fatal(explain(err))
			}
			if !worked {
				return
			}
		}
		t.Fatal("the loader finds work again and again")
	}
	rounds()
	w.sorted(f, "shut poly_quotes")
	ns := testdataStart + uint64(4*24*time.Hour+time.Minute)
	w.putMarket(fmt.Sprintf("poly/v1/date=2030-01-05/hour=00/stream=%s/%d.tsv.zst", matchStream, ns), []string{fmt.Sprintf("%d\t%s", ns, pair(ofNobody.up, ofNobody, "KXMADEUP-30JAN01-T3", "same"))})
	w.clock = w.clock.Add(time.Minute)
	rounds()
	w.sorted(f, "open poly_quotes")
}

// Rows of one day can hang on a word of `match` that lies in another day's file, so nothing of
// Polymarket is loaded before the whole match list is, and nothing at all when a file of it fails.
func TestNoMarketOfPolymarketIsLoadedBeforeTheWholeMatchList(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"poly"}
	w.clock = w.set.since.AddDate(0, 0, 4).Add(10 * time.Minute)
	ns := testdataStart + uint64(4*24*time.Hour+time.Minute)
	today := func(stream, line string) rawFile {
		return w.putMarket(fmt.Sprintf("poly/v1/date=2030-01-05/hour=00/stream=%s/%d.tsv.zst", stream, ns), []string{line})
	}
	today(matchStream, fmt.Sprintf("%d\t%s", ns, pair(ofOpen.up, ofOpen, "KXMADEUP-30JAN01-T1", "same")))
	_, quote, _ := strings.Cut(quoteOf(4*24*60+1, 0, ofOpen), "\t")
	f := today("poly-00", fmt.Sprintf("%d\t%s", ns, quote))
	old := w.putIn("poly", matchStream, 0, twinned(0, ofOpen, "KXSHUT-30JAN01-T1", "same"))
	body, _ := w.s3.get(marketBucket + "/" + old.key)
	w.s3.put(marketBucket+"/"+old.key, []byte("this is no zstd stream"))
	l := w.loader()
	if err := l.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	if _, failures, err := l.pass(context.Background(), scope{day: l.today(), hour: -1}); err != nil || failures != 1 {
		t.Fatalf("one file of the match list cannot be read: %d failures, %v", failures, err)
	}
	if got := w.sides(f); len(got) != 0 {
		t.Errorf("rows of Polymarket are in the lake while a file of the match list is missing: %v", got)
	}
	w.s3.put(marketBucket+"/"+old.key, body)
	if _, failures, err := l.pass(context.Background(), scope{day: l.today(), hour: -1}); err != nil || failures != 0 {
		t.Fatalf("the match list can be read again: %d failures, %v", failures, err)
	}
	w.sorted(f, "shut poly_quotes")

	// The same for a file that comes while the loader runs.
	ns += uint64(5 * time.Minute)
	broken := w.putMarket(fmt.Sprintf("poly/v1/date=2030-01-05/hour=00/stream=%s/%d.tsv.zst", matchStream, ns), []string{fmt.Sprintf("%d\t%s", ns, pair(ofNobody.up, ofNobody, "KXMADEUP-30JAN01-T1", "same"))})
	body, _ = w.s3.get(marketBucket + "/" + broken.key)
	w.s3.put(marketBucket+"/"+broken.key, []byte("this is no zstd stream"))
	f = today("poly-00", fmt.Sprintf("%d\t%s", ns, quote))
	if _, failures, err := l.pass(context.Background(), scope{day: l.today(), hour: -1}); err != nil || failures != 1 {
		t.Fatalf("the newest file of the match list cannot be read: %d failures, %v", failures, err)
	}
	if got := w.sides(f); len(got) != 0 {
		t.Errorf("rows of Polymarket are in the lake before the newest word of the match list: %v", got)
	}
	w.s3.put(marketBucket+"/"+broken.key, body)
	if _, failures, err := l.pass(context.Background(), scope{day: l.today(), hour: -1}); err != nil || failures != 0 {
		t.Fatalf("the newest file can be read again: %d failures, %v", failures, err)
	}
	w.sorted(f, "shut poly_quotes")
}

// A source whose bucket refuses is a problem by name, and the sources after it are loaded.
func TestASourceThatCannotBeListedStopsNoOther(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"tape", "coins", "past"}
	w.set.tapeBucket = "no such bucket/"
	w.putTestdata("under_testdata")
	l := w.loader()
	if err := l.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	for range patience {
		if _, failures, err := l.pass(context.Background(), scope{day: w.set.since, hour: -1}); err != nil || failures != 1 {
			t.Fatalf("one source cannot be listed: %d failures, %v", failures, err)
		}
	}
	if w.number("SELECT count() FROM lake.under_book") == 0 {
		t.Error("nothing of Kraken is loaded because the tape cannot be listed")
	}
	if err := l.report(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	if said := w.ask("SELECT problems FROM lake_load.pass"); !strings.Contains(said, "the source tape failed 3 rounds in a row") {
		t.Errorf("the loader was to name the source: %s", said)
	}
}

// How far the lake is behind is said of the source that is furthest behind, not of the newest file
// of all. What fetches the past is never late.
func TestBehindIsTheSourceThatIsFurthestBehind(t *testing.T) {
	l := newLoader(settings{}, "test")
	l.newest = map[string]newest{"tape": {raw: 900, known: 900}, "coins": {raw: 800, known: 300}, "poly": {raw: 700, known: 650}}
	if raw, known := l.behind(); raw != 800 || known != 300 {
		t.Errorf("behind by %d and %d, wanted 800 and 300", raw, known)
	}
	l.newest["coins"] = newest{raw: 800, known: 800}
	l.newest["poly"] = newest{raw: 700, known: 700}
	if raw, known := l.behind(); raw != 900 || known != 900 {
		t.Errorf("nothing is behind: %d and %d, wanted 900 twice", raw, known)
	}
	for _, s := range l.sources {
		l.known(rawFile{source: s, ns: 5000})
	}
	if _, there := l.newest["past"]; there {
		t.Error("the walk through the past counts for how far the lake is")
	}
}

// The promise of ../sql, each way of breaking it: nothing of such a file is loaded.
func TestAFileWhoseLinesAndRowsDoNotFitIsNotLoaded(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"poly"}
	l := w.loader()
	if err := l.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	f := w.putIn("poly", "poly-00", 0, []string{""})
	ctx, work := context.Background(), workDB(0)
	// Two lines. The second one is a list of two events, and the second event changes two levels.
	rows := map[string]string{
		"poly_quotes":       "(1, 0), (2, 1)",
		"poly_book_changes": "(2, 2, 1), (2, 2, 2)",
	}
	for name, c := range map[string]struct {
		table, rows string
		rowCount    uint64
		want        string
	}{
		"all is well":            {"poly_trades", "", 4, ""},
		"a line without a row":   {"poly_quotes", "(2, 1)", 3, "2 lines that are not empty and 1 of them"},
		"an event without a row": {"poly_quotes", "(1, 0)", 3, "3 things on its lines became 2"},
		"an event in two tables": {"poly_trades", "(1, 0)", 5, "3 things on its lines became 4"},
		"a row twice":            {"poly_book_changes", "(2, 2, 1), (2, 2, 1)", 4, "4 rows and 3 different ones"},
	} {
		for _, table := range names(polyTables()) {
			said := rows[table]
			if table == c.table {
				said = c.rows
			}
			if err := l.db.run(ctx, fmt.Sprintf("CREATE OR REPLACE TABLE %s.%s (src_line UInt32, part UInt32, change UInt32, event_no UInt32, market_no UInt32, extra String) ENGINE = Memory", work, quoted("rows_"+table))); err != nil {
				t.Fatal(explain(err))
			}
			if said != "" {
				columns := "(src_line, part)"
				if table == "poly_book_changes" {
					columns = "(src_line, part, change)"
				}
				if err := l.db.run(ctx, fmt.Sprintf("INSERT INTO %s.%s %s VALUES %s", work, quoted("rows_"+table), columns, said)); err != nil {
					t.Fatal(explain(err))
				}
			}
		}
		f.source.things = "SELECT 3 AS n"
		err := l.count(ctx, work, f, 2, c.rowCount)
		if (c.want == "") != (err == nil) || (err != nil && !strings.Contains(err.Error(), c.want)) {
			t.Errorf("%s: %v, wanted %q", name, err, c.want)
		}
	}
}

// quoted is `name`, which the test above uses as a word of its own.
func quoted(table string) string { return name(table) }

// The check counts the sources beside the tape, on both sides, and lines where a line has several rows.
func TestCheckSeesWhatIsWrongInEverySource(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"coins", "poly", "reference", "past"}
	coins, _ := w.putTestdata("under_testdata")
	w.putIn("poly", matchStream, 0, twinned(0, ofShut, "KXSHUT-30JAN01-T1", "same"))
	poly := w.putIn("poly", "poly-00", 10, []string{quoteOf(10, 0, ofShut), quoteOf(10, 1, ofNobody)})
	markets := w.putIn("rest", "markets", 10, reference(10, "KXSHUT")["markets"])
	trades := w.putIn("rest", "past-trades", 0, []string{pastTrade("KXSHUT-30JAN01-T1", "1", 10, 0), pastTrade("KXMADEUP-30JAN01-T1", "2", 10, 0)})
	w.load()
	w.well()
	want := w.picture()
	object := func(kind, table string, f rawFile) string { return lakeBucket + "/" + f.lakeKey(kind, table) }
	differ := func(when, names string) {
		t.Helper()
		if said, err := w.check(); err == nil || !strings.Contains(said, names) {
			t.Errorf("%s: the check was to say %q: %v\n%s", when, names, err, said)
		}
	}
	gone := func(when, key, names string) {
		t.Helper()
		body, found := w.s3.get(key)
		if !found {
			t.Fatalf("no object %s in %v", key, w.s3.names(lakeBucket+"/"))
		}
		w.s3.remove(key)
		differ(when, names)
		w.s3.put(key, body)
	}
	kraken := coins[slices.IndexFunc(coins, func(f rawFile) bool { return f.stream == "kraken-BTC" })]
	gone("levels of Kraken are gone", object("v1", "under_book", kraken), "lines that are not empty and ")
	gone("a shut row of Polymarket is gone", object("v1-sealed", "poly_quotes", poly), poly.key+" has 2 lines that are not empty and 0 of them have rows")
	gone("a shut market is gone", object("v1-sealed", "ref_markets", markets), "lake_sealed.ref_markets has 0 rows of "+markets.key)
	gone("a shut trade of the past is gone", object("v1-sealed", "trades", trades), "lake_sealed.trades has 0 rows of "+trades.key)
	w.well()

	// As many rows as before and of fewer lines: a row is gone and another one is there twice.
	w.spoil("DELETE FROM lake_sealed.poly_quotes_fast WHERE src_line = 2")
	w.spoil("INSERT INTO lake_sealed.poly_quotes_fast SELECT * FROM lake_sealed.poly_quotes_fast")
	differ("a row took another one's place", "lake_sealed.poly_quotes has rows of 2 lines of "+poly.key+" in Parquet and of 1 in the fast table")
	w.rebuild()
	w.well()
	sameLake(t, "after the rebuild", w.picture(), want)

	// Rows on the wrong side, in each source that can have one.
	for _, table := range []string{"poly_quotes", "ref_markets", "trades"} {
		w.spoil(fmt.Sprintf("INSERT INTO lake.%[1]s_fast SELECT * FROM lake_sealed.%[1]s_fast", table))
		differ("shut rows are in the open "+table, fmt.Sprintf("lake.`%s_fast` holds ", table))
		if said, _ := w.check(); !strings.Contains(said, "that the list keeps shut") {
			t.Errorf("the check was to say that the list keeps rows of %s shut:\n%s", table, said)
		}
		w.rebuild()
	}
	late := w.putIn("live", "kraken-BTC", 20, []string{at(20, 0, `{"channel":"heartbeat"}`)})
	differ("a file of Kraken is not loaded", late.key+" is there")
}

// Killed before any statement and started again: the same lake. The sources beside the tape, with
// rows on both sides, several rows a line, and a second run that finds a changed match list.
// Two tests, because it takes ten minutes and a machine of CI gets whole tests
// (.github/checks/loader-part.mjs): one dies before every odd statement, one before every even one.
func TestKilledBeforeEveryOddStatementOfTheOtherSources(t *testing.T) {
	killedInTheOtherSources(t, 1)
}

func TestKilledBeforeEveryEvenStatementOfTheOtherSources(t *testing.T) {
	killedInTheOtherSources(t, 2)
}

// killedInTheOtherSources dies before statement `first` and every second one after it.
func killedInTheOtherSources(t *testing.T, first int) {
	t.Helper()
	one := func(w *world) {
		w.only = []string{"coins", "poly", "past"}
		// Of every table that these files do not feed, one statement less to die before.
		w.putIn("live", "kraken-BTC", 0, []string{at(0, 0, `{"channel":"book","type":"snapshot","data":[{"symbol":"BTC/USD","bids":[{"price":50000.0,"qty":0.5},{"price":49999.9,"qty":1.5}],"asks":[{"price":50000.1,"qty":2.5}],"checksum":1}]}`)})
		w.putIn("poly", matchStream, 0, twinned(0, ofOpen, "KXMADEUP-30JAN01-T1", "same"))
		w.putIn("poly", "poly-00", 10, []string{quoteOf(10, 0, ofOpen), quoteOf(10, 1, ofNobody)})
		w.putIn("rest", "past-trades", 0, []string{pastTrade("KXSHUT-30JAN01-T1", "1", 10, 0), pastTrade("KXMADEUP-30JAN01-T1", "2", 10, 0)})
	}
	two := func(w *world) {
		w.putIn("poly", matchStream, 11, slices.Concat(twinned(11, ofNobody, "KXMADEUP-30JAN01-T3", "same"), twinned(11, ofOpen, "KXSHUT-30JAN01-T9", "same")))
		w.putIn("rest", "past-trades", 0, []string{pastTrade("KXSHUT-30JAN01-T1", "1", 10, 0), pastTrade("KXMADEUP-30JAN01-T1", "3", 10, 0)})
	}
	made := worlds(t, servers, one)
	two(made[0])
	made[0].load()
	want := made[0].picture()
	if strings.Contains(want, "\nlake.poly_quotes_fast\t0\t") || strings.Contains(want, "\nlake_sealed.poly_quotes_fast\t0\t") || strings.Contains(want, "\nlake_sealed.trades_fast\t0\t") {
		t.Fatalf("the made-up files were to give rows on both sides:\n%s", want)
	}
	before := func(w *world) {
		w.empty()
		for _, object := range w.s3.names(marketBucket + "/") {
			w.s3.remove(object)
		}
		one(w)
		w.load()
		two(w)
	}
	before(made[0])
	start := made[0].loader()
	sent := 0
	start.db.before = func(string) error { sent++; return nil }
	if err := start.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	begin := sent
	before(made[0])
	whole, died := made[0].killedAt(1 << 30)
	if died || whole-begin < 50 {
		t.Fatalf("a whole run sent %d statements, %d of them at its start, and died: %v", whole, begin, died)
	}
	sameLake(t, "an undisturbed second run", made[0].picture(), want)
	// The start's statements are those of the tests above, over more tables.
	count := (whole - begin - first + 2) / 2
	several(t, made, count, func(w *world, nth int) {
		at := begin + first + 2*(nth-1)
		before(w)
		if _, died := w.killedAt(at); !died {
			t.Errorf("the loader was to die before statement %d of %d", at, whole)
			return
		}
		w.load()
		sameLake(t, "killed before statement "+itoa(at)+" of "+itoa(whole), w.picture(), want)
	})
	t.Logf("a loader died before %d of %d statements, from number %d on", count, whole-begin, first)
}

// The server comes up again with a wider window: the days that it did not hold are filled for every source.
func TestAWiderWindowIsFilledForEverySource(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"coins", "poly", "past"}
	w.clock = w.set.since.AddDate(0, 0, 3).Add(time.Hour)
	w.set.fastDays, w.set.fastBookDays = 2, 0
	w.putTestdata("under_testdata")
	w.putIn("poly", matchStream, 0, twinned(0, ofShut, "KXSHUT-30JAN01-T1", "same"))
	w.putTestdata("poly_testdata")
	w.putIn("poly", "poly-00", 10, []string{quoteOf(10, 0, ofShut)})
	w.putIn("rest", "past-trades", 0, []string{pastTrade("KXSHUT-30JAN01-T1", "1", 10, 0), pastTrade("KXMADEUP-30JAN01-T1", "2", 10, 0)})
	w.load()
	if n := w.number("SELECT (SELECT count() FROM lake.under_book_fast) + (SELECT count() FROM lake.under_trades_fast) + (SELECT count() FROM lake_sealed.trades_fast)"); n != 0 {
		t.Fatalf("%d rows of a day outside of the window are on the fast disk", n)
	}
	// The loader reads `match` itself: every day of it stays.
	if w.number("SELECT count() FROM lake.match_fast") == 0 {
		t.Error("the match list left the fast disk")
	}
	w.well()
	rows := "SELECT (SELECT count() FROM lake.under_book), (SELECT count() FROM lake.poly_quotes), (SELECT count() FROM lake_sealed.poly_quotes), (SELECT count() FROM lake_sealed.trades)"
	want := w.ask(rows)
	w.set.fastDays, w.set.fastBookDays = 92, 14
	w.load()
	if got := w.ask(rows); got != want {
		t.Errorf("after the window was made wider the views have %s rows, before %s", got, want)
	}
	if got := w.ask(strings.ReplaceAll(strings.ReplaceAll(rows, ")", "_fast)"), "count(_fast)", "count()")); got != want {
		t.Errorf("the fast tables have %s rows, wanted %s", got, want)
	}
	w.well()
}

// A file that a crash cut off: the half line is a row that nobody can tell the market of.
func TestACutFileOfPolymarket(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"poly"}
	w.putIn("poly", matchStream, 0, twinned(0, ofOpen, "KXMADEUP-30JAN01-T1", "same"))
	key := fmt.Sprintf("poly/v1/date=2030-01-01/hour=00/stream=poly-00/%d.cut.tsv.zst", testdataStart+uint64(10*time.Minute))
	w.s3.put(marketBucket+"/"+key, cutShort(t, quoteOf(10, 0, ofOpen)+"\n\n"+quoteOf(10, 1, ofOpen)[:150], ""))
	w.load()
	f, _ := w.loader().fileOf(key)
	got := w.sides(f)
	if got[1] != "open poly_quotes" || got[3] != "shut notes" {
		t.Errorf("the rows of the cut file lie in %v", got)
	}
	w.well()
}

// One trade, heard by the tape and given again over REST: the view has it once.
func TestATradeOfTheTapeAndOfThePastIsOneTrade(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"tape", "past"}
	heardTwice := madeUp(t, "trades", 0, 0)
	w.put("a", "trades", 0, heardTwice)
	w.load()
	row := strings.Split(w.ask("SELECT ticker, trade_id, ts_ms FROM lake.trades WHERE trade_id != '' AND ts_ms > 0 ORDER BY ts_ms LIMIT 1"), "\t")
	ms, _ := strconv.ParseInt(row[2], 10, 64)
	second := int((ms - atMs(0, 0)) / 1000)
	again := strings.Replace(pastTrade(row[0], row[1], 0, second), ".000000Z", fmt.Sprintf(".%03d000Z", ms%1000), 1)
	w.putIn("rest", "past-trades", 0, []string{again, pastTrade("KXMADEUP-30JAN01-T1", "only-in-the-past", 0, 1)})
	before := w.number("SELECT count() FROM lake.trades")
	newest, _, _ := strings.Cut(w.ask(questionsOf(t)["2"]), "\t")
	w.load()
	if got, _, _ := strings.Cut(w.ask(questionsOf(t)["2"]), "\t"); got != newest {
		t.Errorf("old trades that were fetched later make the newest row %s, and it is of %s", got, newest)
	}
	if all := w.number("SELECT count() FROM lake.trades_heard WHERE trade_id = " + text(row[1])); all < 2 {
		t.Fatalf("the trade was to be heard twice, and has %d rows", all)
	}
	if one, all := w.ask("SELECT node FROM lake.trades WHERE trade_id = "+text(row[1])), w.number("SELECT count() FROM lake.trades"); one != "a" || all != before+1 {
		t.Errorf("the trade comes from %q and the view has %d trades, wanted it once, from the tape, and %d", one, all, before+1)
	}
	if node := w.ask("SELECT DISTINCT node FROM lake.trades_heard WHERE src_key LIKE 'rest/%'"); node != "rest" {
		t.Errorf("a trade over REST has the node %q, wanted rest", node)
	}
	// What a trade over REST always carries in `extra` is no alarm.
	if n := w.number("SELECT sum(unknown_fields) FROM lake.loaded WHERE src_key LIKE 'rest/%'"); n != 0 {
		t.Errorf("%d fields of trades over REST raise the alarm", n)
	}
}

// No number above 2^53 is rounded on its way: in the tables, and in the answers that the loader reads.
func TestA64BitNumberIsNeverRounded(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"coins"}
	w.putIn("live", "bitstamp-BTC", 0, []string{at(0, 0, `{"data":{"id":9007199254740993,"id_str":"9007199254740993","order_type":0,"datetime":"1893456000","microtimestamp":"1893456000000001","amount":0.5,"amount_str":"0.5","amount_traded":"0","amount_at_create":"0.5","price":50000,"price_str":"50000"},"channel":"live_orders_btcusd","event":"order_created"}`)})
	w.load()
	if got := w.ask("SELECT order_id FROM lake.under_orders"); got != "9007199254740993" {
		t.Errorf("the order 2^53 + 1 came as %s", got)
	}
	var rows []struct {
		Key    string      `json:"src_key"`
		N      uint64      `json:"n"`
		Signed int64       `json:"signed"`
		Free   interface{} `json:"free"`
		fileRows
	}
	if err := w.boss().rows(context.Background(), "", "SELECT 'x' AS src_key, 18446744073709551615 AS n, toInt64(-9223372036854775808) AS signed, toUInt64(9007199254740993) AS free, toUInt64(9007199254740993) AS lines", &rows); err != nil {
		t.Fatal(explain(err))
	}
	if rows[0].N != 1<<64-1 || rows[0].Signed != -1<<63 || rows[0].Lines != 1<<53+1 {
		t.Errorf("read as %+v", rows[0])
	}
	if free, ok := rows[0].Free.(json.Number); !ok || free.String() != "9007199254740993" {
		t.Errorf("a number whose type nobody named was read as %T %v", rows[0].Free, rows[0].Free)
	}
}

// What the loader believes of its sources, without ClickHouse.
func TestTheSourcesFitTogether(t *testing.T) {
	all := sources(settings{tapeBucket: "raw", marketBucket: "market", documentsBucket: "documents", nodes: []string{"a", "b"}})
	// Every SELECT in ../sql is run by exactly one source, or is no table of a stream.
	used := map[string]bool{"poly_both": true}
	for _, s := range all {
		for _, file := range s.frames {
			used[file] = true
		}
		for _, table := range s.tables {
			used[table.file()] = true
		}
	}
	files, err := sqlFiles.ReadDir("sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		if !used[strings.TrimSuffix(file.Name(), ".sql")] {
			t.Errorf("no source runs sql/%s", file.Name())
		}
		delete(used, strings.TrimSuffix(file.Name(), ".sql"))
	}
	if len(used) != 0 {
		t.Errorf("the sources name files that are not in sql/: %v", used)
	}
	// What belongs to the lake's table is the same wherever it is filled from.
	tables := map[string]table{}
	for _, s := range all {
		for _, one := range s.tables {
			if other, there := tables[one.name]; there && (other.order != one.order || other.book != one.book || other.whole != one.whole || other.same != one.same) {
				t.Errorf("%s has another order, window or view in the source %s", one.name, s.name)
			}
			tables[one.name] = one
		}
	}
	// A key belongs to one source, and its Parquet to no other file.
	objects := map[string]string{}
	for key, want := range map[string]string{
		"tape/v1/node=a/date=2030-01-01/hour=00/stream=x/1.tsv.zst":      "tape",
		"live/v1/date=2030-01-01/hour=00/stream=x/1.tsv.zst":             "coins",
		"poly/v1/date=2030-01-01/hour=00/stream=x/1.tsv.zst":             "poly",
		"rest/v1/date=2030-01-01/hour=00/stream=x/1.tsv.zst":             "reference",
		"rest/v1/date=2030-01-01/hour=00/stream=past-x/1.tsv.zst":        "past",
		"lake/v1/date=2030-01-01/hour=00/stream=x/1.tsv.zst":             "bots",
		"live/v1/node=a/date=2030-01-01/hour=00/stream=x/1.tsv.zst":      "coins",
		"live/v1/node=b/date=2030-01-01/hour=00/stream=x/1.tsv.zst":      "coins",
		"rest/v1/_lists/past-markets/date=2030-01-01.txt":                "",
		"rest/v1/_state/date=2030-01-01/hour=00/stream=series/1.tsv.zst": "",
		"other/v1/date=2030-01-01/hour=00/stream=x/1.tsv.zst":            "",
	} {
		var found []string
		for _, s := range all {
			if f, ok := s.parse(key); ok {
				found = append(found, s.name)
				if other, taken := objects[f.lakeKey("v1", "notes")]; taken {
					t.Errorf("%s and %s have the same Parquet object", key, other)
				}
				objects[f.lakeKey("v1", "notes")] = key
			}
		}
		if strings.Join(found, " ") != want {
			t.Errorf("%s belongs to %v, wanted %q", key, found, want)
		}
	}
}

// What our own bots wrote down: every record comes back byte for byte, and its columns say the same.
// KXSHUT is kept shut from 00:07:30 on, also in a fill, whose record names no market.
func TestWhatTheBotsWroteDown(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"bots"}
	files, _ := w.putTestdata("bots_testdata")
	w.load()
	w.sorted(files[0], "open bot_log", "open bot_log", "open bot_log", "open bot_log", "open bot_log", "open bot_log", "open bot_log", "open bot_log", "open bot_log",
		// A damaged line: nobody can tell its market.
		"shut bot_log",
		"open bot_log", "shut bot_log", "shut bot_log", "shut bot_log", "shut bot_log",
		// A stop names a series in a note and says nothing of it. A line of no known kind could.
		"open bot_log", "shut notes", "shut notes", "open notes")
	raw, _ := os.ReadFile("sql/bots_testdata/" + files[0].key[:len(files[0].key)-len(".zst")])
	var want []string
	for _, line := range strings.Split(string(raw), "\n") {
		if _, msg, found := strings.Cut(line, `,"msg":`); found && !strings.Contains(line, `"type":"made_up"`) {
			want = append(want, base64.StdEncoding.EncodeToString([]byte(strings.TrimSuffix(msg, "}"))))
		}
	}
	got := w.ask("SELECT base64Encode(body) FROM (SELECT src_line, body FROM lake.bot_log UNION ALL SELECT src_line, body FROM lake_sealed.bot_log) ORDER BY src_line")
	if got != strings.Join(want, "\n") {
		t.Errorf("the records came back as\n%s\nwanted\n%s", got, strings.Join(want, "\n"))
	}
	columns := "kind, seq, signal, client_id, side, book_side, price, qty, fee, maker, status, problem, model, blended, bid, ask, bid_size, ask_size, ts_ms, close_ms"
	const none = `\N`
	for line, want := range map[int][]string{
		2: {"signal", "2", none, "run-1-2", "yes", "bid", "0.22", "1.5", none, none, none, none, "0.1", "0.30000000000000004", "0.22", "0.56", "345", "146.5", "0", "1893456900000"},
		3: {"fill", "3", "2", "run-1-2", none, none, "0.22", "1", "0.015001", "true", none, none, none, none, none, none, none, none, "1893456007990", none},
		4: {"order", "4", "2", "run-1-2", none, none, none, "1", none, none, "cancelled", none, none, none, none, none, none, none, "0", none},
		6: {"signal", "6", none, none, "no", none, none, none, none, none, none, "Too large", "0.1", "0.30000000000000004", "0.22", "0.56", "345", "146.5", "0", "1893456900000"},
		7: {"turn", none, none, none, none, none, none, none, none, none, "no_edge", none, none, none, none, none, none, none, "0", none},
	} {
		if got := w.ask(fmt.Sprintf("SELECT %s FROM lake.bot_log WHERE src_line = %d", columns, line)); got != strings.Join(want, "\t") {
			t.Errorf("line %d came as\n%s\nwanted\n%s", line, got, strings.Join(want, "\t"))
		}
	}
	// The line of a kind that nobody knows.
	if n := w.number("SELECT unknown_fields FROM lake.loaded"); n != 1 {
		t.Errorf("%d things raise the alarm, wanted 1", n)
	}
	w.well()

	// The job writes an hour again when a late record came, or when a run was deleted: its rows follow.
	w.putMarket(files[0].key, strings.Split(string(raw), "\n")[:2])
	w.load()
	if n := w.number("SELECT count() FROM lake.bot_log"); n != 2 {
		t.Errorf("%d rows of an hour that was written again with two records", n)
	}
	w.well()

	// A machine whose settings name no such bucket loads everything else.
	w.set.documentsBucket = ""
	for _, s := range sources(w.set) {
		if s.name == "bots" {
			t.Error("the source is there without a bucket")
		}
	}
}

// A row of the match list gives every field back, and one that is none goes to `notes`, seen.
func TestARowOfTheMatchListComesBackWhole(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"poly"}
	whole := fmt.Sprintf(`{"condition_id":%q,"asset_id":%q,"kalshi_ticker":"KXMADEUP-30JAN01-T1","kind":"near","differs":"A \"word\".","why":"made up","checked_by":"rule:made-up","from_ts":1893456000000,"to_ts":1893456900000,"kalshi_side":"no","family":"updown","outcome":"Down"}`, ofOpen.condition, ofOpen.down)
	f := w.putIn("poly", matchStream, 10, []string{at(10, 0, whole), at(10, 0, strings.Replace(pair(ofShut.up, ofShut, "KXSHUT-30JAN01-T1", "same"), `"from_ts":0`, `"from_ts":"soon"`, 1)),
		at(10, 0, strings.Replace(whole, `"outcome"`, `"new_in_row":1,"outcome"`, 1))})
	w.load()
	w.sorted(f, "open match", "shut notes", "open match")
	got := w.ask("SELECT condition_id, asset_id, kalshi_ticker, kind, differs, why, checked_by, from_ts, to_ts, extra FROM lake.match WHERE src_line = 1")
	want := strings.Join([]string{ofOpen.condition, ofOpen.down, "KXMADEUP-30JAN01-T1", "near", `A "word".`, "made up", "rule:made-up", "1893456000000", "1893456900000",
		`{"kalshi_side":"no","family":"updown","outcome":"Down"}`}, "\t")
	if got != want {
		t.Errorf("the row came as\n%s\nwanted\n%s", got, want)
	}
	// The row that is none, and the field that nobody expected.
	if n := w.number("SELECT unknown_fields FROM lake.loaded"); n != 2 {
		t.Errorf("%d things raise the alarm, wanted 2", n)
	}
}

// Two sources fill one table. When their SQL gives other columns no file is loaded: ClickHouse
// would put the values of one into the columns of the other by their places.
func TestTwoSourcesOfOneTableGiveTheSameColumns(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"tape", "past"}
	l := w.loader()
	for _, s := range l.sources {
		for i := range s.tables {
			if s.tables[i].sql == "past_trades" {
				s.tables[i].sql = "past_candles"
			}
		}
	}
	if err := l.start(context.Background()); err == nil || !strings.Contains(err.Error(), "sql/trades.sql and sql/past_candles.sql fill the table trades") {
		t.Errorf("the start was to name both files: %v", err)
	}
}

// A lost disk takes the notes of which markets a file names with it. The next start converts such a
// file again, so a twin that comes after that still moves its rows.
func TestATwinThatComesAfterARebuildStillMovesRows(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"poly"}
	w.putIn("poly", matchStream, 0, twinned(0, ofOpen, "KXMADEUP-30JAN01-T1", "same"))
	f := w.putIn("poly", "poly-00", 10, []string{quoteOf(10, 0, ofOpen), quoteOf(10, 1, ofNobody)})
	w.load()
	want := w.picture()
	w.loseTheDisk()
	w.rebuild()
	sameLake(t, "after the rebuild", w.picture(), want)
	w.load()
	w.sorted(f, "open poly_quotes", "shut poly_quotes")
	w.putIn("poly", matchStream, 11, twinned(11, ofNobody, "KXMADEUP-30JAN01-T3", "same"))
	w.load()
	w.sorted(f, "open poly_quotes", "open poly_quotes")
	w.well()
}

// The past goes back for years, and most of its days have no file: the loader goes only to those that
// have. Thousands of empty rounds without a pause kept ClickHouse's log, and so the door, waiting.
func TestOnlyDaysWithFilesOfThePastAreLookedAt(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"tape", "past"}
	w.set.pastSince = w.set.since.AddDate(-8, 0, 0)
	w.clock = w.set.since.AddDate(0, 0, 3).Add(time.Hour)
	day := time.Date(2025, 3, 4, 0, 0, 0, 0, time.UTC)
	put := func(day time.Time, id string) rawFile {
		trade := strings.Replace(pastTrade("KXMADEUP-25MAR04-T1", id, 0, 0), "2030-01-01T", day.Format("2006-01-02T"), 1)
		return w.putMarket(fmt.Sprintf("rest/v1/date=%s/hour=00/stream=past-trades/%d.tsv.zst", day.Format(time.DateOnly), day.UnixNano()), []string{trade})
	}
	old := put(day, "1")
	l := w.loader()
	if err := l.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	rounds := func() {
		t.Helper()
		for range 10 {
			worked, err := l.round(context.Background())
			if err != nil {
				t.Fatal(explain(err))
			}
			if !worked {
				return
			}
		}
		t.Fatal("the loader goes through days without a file")
	}
	// Too old for the fast disk: in the bucket.
	stored := func(f rawFile) {
		t.Helper()
		if n := w.number("SELECT count() FROM lake.trades_older WHERE src_key = " + text(f.key)); n != 1 {
			t.Errorf("%s has %d rows in the lake, wanted 1", f.key, n)
		}
	}
	rounds()
	stored(old)
	// A day that gets its first file while the loader runs.
	later := put(day.AddDate(0, 0, -30), "2")
	w.clock = w.clock.Add(pastEvery)
	rounds()
	stored(later)
}
