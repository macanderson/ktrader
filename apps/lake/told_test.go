// Rows that name a market in an unusual place or not at all: each of them lies on the side that the list says.
package main

import (
	"fmt"
	"slices"
	"strings"
	"testing"
)

// frame is a message of Kalshi's socket about a market, as the tape writes it, with `more` among its fields.
func frame(minute int, kind, ticker, more string) string {
	msg := map[string]string{
		"trade":              `"trade_id":"made-up","yes_price_dollars":"0.4800","no_price_dollars":"0.5200","count_fp":"3.00","taker_side":"yes"`,
		"ticker":             `"price_dollars":"0.4800","yes_bid_dollars":"0.4700","yes_ask_dollars":"0.4900"`,
		"orderbook_delta":    `"price_dollars":"0.4800","delta_fp":"3.00","side":"yes"`,
		"orderbook_snapshot": `"yes_dollars_fp":[["0.4800","3.00"]],"no_dollars_fp":[]`,
	}[kind]
	if ticker != "" {
		msg += fmt.Sprintf(`,"market_ticker":%q`, ticker)
	}
	return at(minute, 0, fmt.Sprintf(`{"type":%q,"sid":1,"seq":1,"msg":{%s,"ts_ms":%d%s}}`, kind, msg, atMs(minute, 0), more))
}

const openMarket = "KXMADEUP-30JAN01-T1"

func TestARowOfTheTapeIsSortedByEveryMarketThatItNames(t *testing.T) {
	w := newWorld(t)
	for stream, kinds := range map[string][][2]string{
		"trades": {{"trade", "trades"}}, "ticker": {{"ticker", "quotes"}},
		"books-00": {{"orderbook_delta", "book_changes"}, {"orderbook_snapshot", "book_full"}},
	} {
		var lines, before, want, wantBefore []string
		for _, kind := range kinds {
			for _, c := range []struct{ ticker, more, side string }{
				{openMarket, "", "open"},
				// The field has another name tomorrow: nobody can tell whose price it is.
				{"", fmt.Sprintf(`,"ticker_of_tomorrow":%q`, openMarket), "shut"},
				// A new field of an open market names one that is kept shut, in any form.
				{openMarket, `,"about":"KXSHUT-30JAN01-T1"`, "shut"},
				{openMarket, `,"about":"first\nKXSHUT-30JAN01-T1"`, "shut"},
				{openMarket, `,"about":"kxshut-30jan01-t1"`, "shut"},
				{openMarket, `,"about":{"x_KXSHUT_x":1}`, "shut"},
				{openMarket, `,"about":"KXSHUTTER-30JAN01-T1"`, "open"},
			} {
				lines, want = append(lines, frame(10, kind[0], c.ticker, c.more)), append(want, c.side+" "+kind[1])
				before, wantBefore = append(before, frame(1, kind[0], c.ticker, c.more)), append(wantBefore, "open "+kind[1])
			}
		}
		late, early := w.put("a", stream, 10, lines), w.put("a", stream, 1, before)
		w.load()
		w.sorted(late, want...)
		// Before the moment of the list a market that is named is open. One that nobody can tell is shut in every
		// file that the line touches, and it touches one from an hour before.
		for i := range wantBefore {
			if i%7 == 1 {
				wantBefore[i] = strings.Replace(wantBefore[i], "open", "shut", 1)
			}
		}
		w.sorted(early, wantBefore...)
	}
	w.well()
}

func TestAnUnknownFieldOfAMilestoneIsShut(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"reference", "past"}
	whole := reference(10, "KXMADEUP")
	tomorrow := func(line string) string {
		return strings.Replace(line, `"msg":{`, `"msg":{"field_of_tomorrow":"made up",`, 1)
	}
	for _, stream := range []string{"milestones", "live"} {
		line, table := whole[stream][0], map[string]string{"milestones": "ref_milestones", "live": "ref_live"}[stream]
		f := w.putIn("rest", stream, 10, []string{line, tomorrow(line)})
		w.load()
		w.sorted(f, "open "+table, "shut "+table)
	}
	// A list whose lines touch no file of the day shuts neither.
	w.seal = []sealLine{{series: "KXSHUT", from: w.set.since.AddDate(0, 0, 2)}}
	w.load()
	if n := w.number("SELECT (SELECT count() FROM lake_sealed.ref_milestones) + (SELECT count() FROM lake_sealed.ref_live)"); n != 0 {
		t.Errorf("%d rows of a day before the list's first moment are shut", n)
	}
	w.well()
}

// Live data names its milestone and no market: the recorder writes the milestone's events beside it.
func TestLiveDataIsSortedByTheEventsOfItsMilestone(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"reference", "past"}
	live := func(events string) string {
		return at(10, 0, fmt.Sprintf(`{"type":"live_data","from":"/live_data/batch","sent_ms":%d%s,"msg":{"milestone_id":"made-up","type":"made_up","details":{"home_points":1}}}`, atMs(10, 0), events))
	}
	f := w.putIn("rest", "live", 10, []string{
		live(`,"event_tickers":["KXMADEUP-30JAN01"]`),
		live(`,"event_tickers":["KXMADEUP-30JAN01","KXSHUT-30JAN01"]`),
		live(`,"event_tickers":[]`), live(""), live(`,"event_tickers":"KXMADEUP-30JAN01"`),
	})
	w.load()
	w.sorted(f, "open ref_live", "shut ref_live", "shut ref_live", "shut ref_live", "shut ref_live")
	if got := w.ask("SELECT JSONExtract(extra, 'event_tickers', 'Array(String)') FROM lake.ref_live"); got != "['KXMADEUP-30JAN01']" {
		t.Errorf("the row names the events %s", got)
	}
	// What the recorder writes itself is no news.
	if n := w.number("SELECT unknown_fields FROM lake.loaded"); n > 1 {
		t.Errorf("%d fields raise the alarm, wanted at most the text in place of a list", n)
	}
	w.well()
}

func TestTheTextsOfPolymarketAndOfTheMatchListAreRead(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"poly"}
	said := func(field, text string) string {
		return at(10, 0, strings.Replace(pair(ofOpen.up, ofOpen, openMarket, "same"), fmt.Sprintf("%q:%q", field, map[string]string{"why": "made up"}[field]), fmt.Sprintf("%q:%q", field, text), 1))
	}
	list := w.putIn("poly", matchStream, 10, slices.Concat(twinned(10, ofOpen, openMarket, "same"), twinned(1, ofShut, "KXSHUT-30JAN01-T1", "same"),
		[]string{said("why", "as KXSHUT-30JAN01-T1 does"), said("differs", "kxshut closes later")}))
	with := func(more string) string {
		return strings.Replace(quoteOf(10, 0, ofOpen), `"spread"`, more+`,"spread"`, 1)
	}
	f := w.putIn("poly", "poly-00", 10, []string{with(`"new":1`), with(fmt.Sprintf(`"new":%q`, "of "+ofShut.up)), with(fmt.Sprintf(`"new":[%q]`, strings.ToUpper(ofShut.condition[2:])+" "+ofShut.condition)),
		with(`"new":"KXSHUT"`),
		// An id of an open market in a new field does not tell whose row it is.
		strings.Replace(strings.Replace(quoteOf(10, 0, ofNobody), `"spread"`, fmt.Sprintf(`"new":%q,"spread"`, ofOpen.up), 1), ofNobody.condition, ofNobody.condition, 1)})
	w.load()
	w.sorted(list, "open match", "open match", "open match", "open match", "shut match", "shut match")
	w.sorted(f, "open poly_quotes", "shut poly_quotes", "shut poly_quotes", "shut poly_quotes", "shut poly_quotes")
	w.well()
}

// A record of our own bots is sorted by every text that it holds, the fields around it too.
func TestARecordOfOurBotsIsSortedByEveryMarketThatItNames(t *testing.T) {
	w := newWorld(t)
	w.only = []string{"bots"}
	line := func(minute int, kind, ticker, around, more string) string {
		return at(minute, 0, fmt.Sprintf(`{"type":"signal_log","bot":"made-up","run":"run-1","ticker":%q,"seq":1%s,"msg":{"seq":1,"line":{"kind":%q,"ts":1%s}}}`, ticker, around, kind, more))
	}
	var late, early, want, wantEarly []string
	for _, c := range []struct{ kind, ticker, around, more, side string }{
		{"signal", openMarket, "", "", "open"},
		{"signal", "KXSHUT-30JAN01-T1", "", "", "shut"},
		{"signal", openMarket, "", `,"reason":"as KXSHUT-30JAN01-T1 does"`, "shut"},
		{"signal", openMarket, "", `,"reason":"first\nKXSHUT-30JAN01-T1"`, "shut"},
		{"fill", openMarket, "", `,"why":"kxshut-30jan01-t1"`, "shut"},
		{"order", openMarket, "", `,"of":{"x_KXSHUT_x":1}`, "shut"},
		{"signal", openMarket, `,"twin":"KXSHUT-30JAN01-T1"`, "", "shut"},
		{"signal", openMarket, "", `,"reason":"KXSHUTTER-30JAN01-T1"`, "open"},
		// The settings of a run name the series that it trades and say nothing of them. A field that nobody knows can.
		{"run", "", "", `,"rule":{"markets":["KXSHUT"]}`, "open"},
		{"run", "", `,"twin":"KXSHUT-30JAN01-T1"`, "", "shut"},
	} {
		late, want = append(late, line(10, c.kind, c.ticker, c.around, c.more)), append(want, c.side+" bot_log")
		early, wantEarly = append(early, line(1, c.kind, c.ticker, c.around, c.more)), append(wantEarly, "open bot_log")
	}
	after, before := w.putIn("lake", "bots", 10, late), w.putIn("lake", "bots", 1, early)
	w.load()
	w.sorted(after, want...)
	w.sorted(before, wantEarly...)
	w.well()
}
