package match

import (
	"context"
	"strings"
	"testing"
)

func upDownPoly(coin, id string, start int64, minutes int64) Poly {
	return Poly{
		ConditionID: id, Slug: coin + "-updown-" + itoa(minutes) + "m-" + itoa(start), Question: "Up or Down", EventTitle: "Up or Down",
		Outcomes: []string{"Up", "Down"}, Assets: []string{id + "-up", id + "-down"},
		Start: unix(start), End: unix(start + minutes*60),
	}
}

func upDownKalshi(coin, ticker string, start int64, minutes int64) Kalshi {
	return Kalshi{Ticker: ticker, Title: coin + " price up in next " + itoa(minutes) + " mins?", Open: unix(start), Close: unix(start + minutes*60)}
}

func TestUpOrDownPairsCoinStartAndLength(t *testing.T) {
	const start = 1798752600
	kalshis := []Kalshi{
		upDownKalshi("ETH", "KXA-1", start, 15),
		upDownKalshi("ETH", "KXA-2", start+900, 15),
		upDownKalshi("SOL", "KXB-1", start, 15),
		upDownKalshi("ETH", "KXC-1", start, 5),
	}
	result := run(t, []Poly{upDownPoly("eth", "0xe", start, 15)}, kalshis)
	want := []string{"0xe-up KXA-1 yes", "0xe-down KXA-1 no"}
	if got := sides(result.Rows); !equal(got, []string{want[1], want[0]}) && !equal(got, want) {
		t.Fatalf("rows %v, want %v", got, want)
	}
	row := result.Rows[0]
	if row.Kind != Near || !strings.Contains(row.Differs, "Chainlink") || row.CheckedBy != "rule:updown" || row.Family != "updown" {
		t.Fatalf("an up or down pair settles on another index, so it is near and says how: %+v", row)
	}
	if row.FromTS != start*1000 || row.ToTS != (start+900)*1000 {
		t.Fatalf("from %d to %d, want the window in milliseconds", row.FromTS, row.ToTS)
	}
}

func TestUpOrDownNeedsTheSameWindow(t *testing.T) {
	const start = 1798752600
	// Polymarket's hourly and four-hour windows have no twin among Kalshi's 15 minutes.
	result := run(t, []Poly{upDownPoly("eth", "0xe", start, 240), upDownPoly("eth", "0xf", start+300, 15)}, []Kalshi{upDownKalshi("ETH", "KXA-1", start, 15)})
	if len(result.Rows) != 0 || len(result.Waiting) != 0 {
		t.Fatalf("rows %v, waiting %d: another window is no twin and no question for a judge", sides(result.Rows), len(result.Waiting))
	}
	// A title that says another length than the market's times is not trusted.
	odd := upDownKalshi("ETH", "KXA-1", start, 15)
	odd.Close = odd.Close.Add(60e9)
	if rows := run(t, []Poly{upDownPoly("eth", "0xe", start, 15)}, []Kalshi{odd}).Rows; len(rows) != 0 {
		t.Fatalf("rows %v", sides(rows))
	}
}

func levelKalshi(ticker, strikeType, floor, closes string) Kalshi {
	return Kalshi{
		Ticker: ticker, Title: "Bitcoin price on Jan 2, 2027?", StrikeType: strikeType, Floor: floor,
		Rules: "If the simple average of the sixty seconds of CF Benchmarks' Bitcoin Real-Time Index (BRTI) before 12 PM EST is above " + floor + ", then the market resolves to Yes.",
		Open:  at("2027-01-01T17:00:00Z"), Close: at(closes),
	}
}

func TestLevelPairsCoinMomentAndPrice(t *testing.T) {
	kalshis := []Kalshi{
		levelKalshi("KXL-T20999.99", "greater", "20999.99", "2027-01-02T17:00:00Z"),
		levelKalshi("KXL-T21499.99", "greater", "21499.99", "2027-01-02T17:00:00Z"),
		levelKalshi("KXL-LATER", "greater", "20999.99", "2027-01-02T22:00:00Z"),
		{Ticker: "KXL-RANGE", Title: "Bitcoin price on Jan 2, 2027?", StrikeType: "between", Floor: "21000", Cap: "21249.99", Rules: "CF Benchmarks", Close: at("2027-01-02T17:00:00Z")},
	}
	polys := []Poly{
		yesNoPoly("0xa", "bitcoin-above-21k", "Will the price of Bitcoin be above $21,000 on January 2?", "2027-01-02T17:00:00Z"),
		yesNoPoly("0xb", "bitcoin-above-22k", "Will the price of Bitcoin be above $22,000 on January 2?", "2027-01-02T17:00:00Z"),
	}
	result := run(t, polys, kalshis)
	if got, want := sides(result.Rows), []string{"0xa-no KXL-T20999.99 no", "0xa-yes KXL-T20999.99 yes"}; !equal(got, want) {
		t.Fatalf("rows %v, want %v", got, want)
	}
	if row := result.Rows[0]; row.Kind != Near || !strings.Contains(row.Differs, "Binance") {
		t.Fatalf("a level settles on another price there: %+v", row)
	}
	if len(result.Waiting) != 0 {
		t.Fatalf("a level without a twin is no question for a judge, %d wait", len(result.Waiting))
	}
}

// Polymarket asks about an hour in other words than about a day, and Kalshi lists every hour.
func TestLevelPairsAnHourToo(t *testing.T) {
	kalshi := Kalshi{
		Ticker: "KXL-T1549.99", Title: "Ethereum price at Jan 2, 2027 at 5pm EST?", StrikeType: "greater", Floor: "1549.99",
		Rules: "The average of CF Benchmarks' index.", Open: at("2027-01-01T21:00:00Z"), Close: at("2027-01-02T22:00:00Z"),
	}
	hour := yesNoPoly("0xh", "ethereum-above", "Ethereum above 1,550 on January 2, 5PM ET?", "2027-01-02T22:00:00Z")
	hour.Description = `"Yes" if the "Close" price for the ETH/USDT 1 hour candle is higher. The source is Binance.`
	other, later, stock := hour, hour, hour
	other.ConditionID, other.Question = "0xo", "Ethereum above 1,560 on January 2, 5PM ET?"
	later.ConditionID, later.End = "0xl", at("2027-01-02T23:00:00Z")
	stock.ConditionID, stock.Question, stock.Description = "0xs", "Quillco above 1,550 on January 2, 4PM ET?", "The 1 hour candle of an exchange for stocks."
	result := run(t, []Poly{hour, other, later, stock}, []Kalshi{kalshi})
	if got, want := sides(result.Rows), []string{"0xh-no KXL-T1549.99 no", "0xh-yes KXL-T1549.99 yes"}; !equal(got, want) {
		t.Fatalf("rows %v, want %v", got, want)
	}
	if row := result.Rows[0]; row.Kind != Near || row.Why != "ETH above 1550 at 2027-01-02T22:00:00Z" || !strings.Contains(row.Differs, "one-hour candle") {
		t.Fatalf("%+v", row)
	}
	if _, _, ok := readPolyLevel(stock); ok {
		t.Error("a stock is no coin's level: it goes to the candidates")
	}
}

func tempKalshi(ticker, title, strikeType, floor, ceiling string) Kalshi {
	return Kalshi{Ticker: ticker, Title: title, StrikeType: strikeType, Floor: floor, Cap: ceiling, City: "New York City", Close: at("2027-01-03T04:59:00Z")}
}

func TestTemperaturePairsCityDayAndRange(t *testing.T) {
	kalshis := []Kalshi{
		tempKalshi("KXT-T49", "Will the maximum temperature be >49° on Jan 2, 2027?", "greater", "49", ""),
		tempKalshi("KXT-B48.5", "Will the maximum temperature be 48-49° on Jan 2, 2027?", "between", "48", "49"),
		tempKalshi("KXT-T42", "Will the maximum temperature be <42° on Jan 2, 2027?", "less", "", "42"),
		tempKalshi("KXT-LOW", "Will the minimum temperature be >49° on Jan 2, 2027?", "greater", "49", ""),
		tempKalshi("KXT-NEXT", "Will the maximum temperature be >49° on Jan 3, 2027?", "greater", "49", ""),
	}
	slug := "highest-temperature-in-nyc-on-january-2-2027-"
	polys := []Poly{
		yesNoPoly("0xh", slug+"50forhigher", "Will the highest temperature in New York City be 50°F or higher on January 2?", "2027-01-02T12:00:00Z"),
		yesNoPoly("0xr", slug+"48-49f", "Will the highest temperature in New York City be between 48°F and 49°F on January 2?", "2027-01-02T12:00:00Z"),
		yesNoPoly("0xl", slug+"41forbelow", "Will the highest temperature in New York City be 41°F or below on January 2?", "2027-01-02T12:00:00Z"),
		yesNoPoly("0xo", slug+"46-47f", "Will the highest temperature in New York City be between 46°F and 47°F on January 2?", "2027-01-02T12:00:00Z"),
	}
	want := []string{
		"0xr-no KXT-B48.5 no", "0xr-yes KXT-B48.5 yes",
		"0xl-no KXT-T42 no", "0xl-yes KXT-T42 yes",
		"0xh-no KXT-T49 no", "0xh-yes KXT-T49 yes",
	}
	result := run(t, polys, kalshis)
	if got := sides(result.Rows); !equal(got, want) {
		t.Fatalf("rows %v, want %v", got, want)
	}
	if row := result.Rows[0]; row.Kind != Near || !strings.Contains(row.Differs, "station") {
		t.Fatalf("the two read another station: %+v", row)
	}
}

func gameKalshi(scope, suffix, yes, title, strikeType, floor string) Kalshi {
	eventTitle := "Northfield vs Easton"
	if scope == "Spread" {
		eventTitle += ": Spread"
	}
	return Kalshi{
		Ticker: "KXG-27JAN04NOREAS-" + suffix, EventTicker: "KXG-27JAN04NOREAS", Category: "Sports",
		EventTitle: eventTitle, EventSubTitle: "NOR vs EAS (Jan 4)", Competition: "Pro Basketball (M)", Scope: scope,
		Title: title, YesSubTitle: yes, StrikeType: strikeType, Floor: floor, Open: at("2027-01-03T00:00:00Z"), Close: at("2027-01-07T00:00:00Z"),
	}
}

func TestGamePairsLeagueDayTeamsAndBet(t *testing.T) {
	kalshis := []Kalshi{
		gameKalshi("Game", "NOR", "Northfield", "Northfield wins", "structured", ""),
		gameKalshi("Game", "EAS", "Easton", "Easton wins", "structured", ""),
		gameKalshi("Spread", "EAS5", "Easton wins by over 4.5 points", "Easton wins by over 4.5 points", "greater", "4.5"),
		gameKalshi("Spread", "EAS7", "Easton wins by over 6.5 points", "Easton wins by over 6.5 points", "greater", "6.5"),
	}
	// Polymarket names the clubs by their nicknames, so only the short names in the slug tie the teams together.
	event := "Owls vs. Tigers"
	polys := []Poly{
		{ConditionID: "0xm", Slug: "nba-nor-eas-2027-01-04", EventTitle: event, Question: event, Tags: []string{"sports"}, SportsType: "moneyline",
			Outcomes: []string{"Owls", "Tigers"}, Assets: []string{"0xm-owls", "0xm-tigers"}, End: at("2027-01-05T01:00:00Z")},
		{ConditionID: "0xs", Slug: "nba-nor-eas-2027-01-04-spread-home-4pt5", EventTitle: event, Question: "Spread: Tigers (-4.5)", Tags: []string{"sports"}, SportsType: "spreads", Line: "-4.5",
			Outcomes: []string{"Tigers", "Owls"}, Assets: []string{"0xs-tigers", "0xs-owls"}, End: at("2027-01-05T01:00:00Z")},
		{ConditionID: "0xw", Slug: "cwbb-nor-eas-2027-01-04", EventTitle: event, Question: event, Tags: []string{"sports"}, SportsType: "moneyline",
			Outcomes: []string{"Owls", "Tigers"}, Assets: []string{"0xw-owls", "0xw-tigers"}, End: at("2027-01-05T01:00:00Z")},
		{ConditionID: "0xd", Slug: "nba-nor-eas-2027-01-05", EventTitle: event, Question: event, Tags: []string{"sports"}, SportsType: "moneyline",
			Outcomes: []string{"Owls", "Tigers"}, Assets: []string{"0xd-owls", "0xd-tigers"}, End: at("2027-01-06T01:00:00Z")},
	}
	want := []string{
		"0xm-tigers KXG-27JAN04NOREAS-EAS yes",
		"0xs-owls KXG-27JAN04NOREAS-EAS5 no", "0xs-tigers KXG-27JAN04NOREAS-EAS5 yes",
		"0xm-owls KXG-27JAN04NOREAS-NOR yes",
	}
	result := run(t, polys, kalshis)
	if got := sides(result.Rows); !equal(got, want) {
		t.Fatalf("rows %v, want %v: the same short names in another league or on another day are another game", got, want)
	}
	if row := result.Rows[0]; row.Kind != Same || row.CheckedBy != "rule:game" {
		t.Fatalf("a game is settled by its result on both venues: %+v", row)
	}
}

func TestTwoGamesOfTheSameTeamsOnOneDayAreNotGuessed(t *testing.T) {
	early := gameKalshi("Game", "EAS", "Easton", "Easton wins", "structured", "")
	late := early
	late.EventTicker, late.Ticker = "KXG-27JAN041900NOREAS", "KXG-27JAN041900NOREAS-EAS"
	poly := Poly{ConditionID: "0xm", Slug: "nba-nor-eas-2027-01-04", EventTitle: "Owls vs. Tigers", Question: "Owls vs. Tigers", Tags: []string{"sports"}, SportsType: "moneyline",
		Outcomes: []string{"Owls", "Tigers"}, Assets: []string{"0xm-owls", "0xm-tigers"}, End: at("2027-01-05T01:00:00Z")}
	if rows := run(t, []Poly{poly}, []Kalshi{early}).Rows; len(rows) != 1 {
		t.Fatalf("one game: rows %v", sides(rows))
	}
	result := run(t, []Poly{poly}, []Kalshi{early, late})
	if len(result.Rows) != 0 || len(result.Waiting) != 0 {
		t.Fatalf("rows %v: which of the two games the token means is not known", sides(result.Rows))
	}
}

func TestGameWithADrawPairsEachYesAndNo(t *testing.T) {
	soccer := func(suffix, yes string) Kalshi {
		return Kalshi{
			Ticker: "KXS-27JAN02HARWEL-" + suffix, EventTicker: "KXS-27JAN02HARWEL", Category: "Sports", EventTitle: "Harbour Town vs Wellgate",
			EventSubTitle: "HAR vs WEL (Jan 2)", Competition: "EPL", Scope: "Game", Title: yes + " wins", YesSubTitle: yes, StrikeType: "structured",
			Open: at("2026-12-20T00:00:00Z"), Close: at("2027-01-04T15:00:00Z"),
		}
	}
	event := "Harbour Town FC vs. Wellgate FC"
	market := func(id, rest, question string) Poly {
		p := yesNoPoly(id, "epl-hbt-wel-2027-01-02-"+rest, question, "2027-01-02T15:00:00Z")
		p.EventTitle, p.SportsType, p.Tags = event, "moneyline", []string{"sports"}
		return p
	}
	// The home team's short name differs between the venues: the names tie it together.
	polys := []Poly{market("0xh", "hbt", "Will Harbour Town FC win on 2027-01-02?"), market("0xw", "wel", "Will Wellgate FC win on 2027-01-02?"), market("0xd", "draw", "Will it end in a draw?")}
	want := []string{
		"0xh-no KXS-27JAN02HARWEL-HAR no", "0xh-yes KXS-27JAN02HARWEL-HAR yes",
		"0xd-no KXS-27JAN02HARWEL-TIE no", "0xd-yes KXS-27JAN02HARWEL-TIE yes",
		"0xw-no KXS-27JAN02HARWEL-WEL no", "0xw-yes KXS-27JAN02HARWEL-WEL yes",
	}
	if got := sides(run(t, polys, []Kalshi{soccer("HAR", "Harbour Town"), soccer("WEL", "Wellgate"), soccer("TIE", "Tie")}).Rows); !equal(got, want) {
		t.Fatalf("rows %v, want %v", got, want)
	}
}

func TestHundredthsAreExact(t *testing.T) {
	for text, want := range map[string]int64{"37,999.99": 3799999, "-4.5": -450, "49": 4900, "0.07": 7, "219.50": 21950} {
		if got, ok := hundredths(text); !ok || got != want {
			t.Errorf("%q is %d, want %d", text, got, want)
		}
	}
	for _, text := range []string{"", "abc", "1.005", "."} {
		if _, ok := hundredths(text); ok {
			t.Errorf("%q is no count of hundredths", text)
		}
	}
}

// Polymarket's `endDate` of a game is the game's planned start, and both venues trade through the game. A row
// that ended there would cut the game itself out of every join.
func TestAGamesRowLastsUntilKalshisCloseNotUntilTheGamesStart(t *testing.T) {
	winner := gameKalshi("Game", "EAS", "Easton", "Easton wins", "structured", "")
	// A spread that Kalshi opens while the game runs, after Polymarket's `endDate`.
	inPlay := gameKalshi("Spread", "EAS5", "Easton wins by over 4.5 points", "Easton wins by over 4.5 points", "greater", "4.5")
	inPlay.Open = at("2027-01-05T01:01:45Z")
	event := "Owls vs. Tigers"
	gameStarts := at("2027-01-05T01:00:00Z")
	polys := []Poly{
		{ConditionID: "0xm", Slug: "nba-nor-eas-2027-01-04", EventTitle: event, Question: event, Tags: []string{"sports"}, SportsType: "moneyline",
			Outcomes: []string{"Owls", "Tigers"}, Assets: []string{"0xm-owls", "0xm-tigers"}, End: gameStarts},
		{ConditionID: "0xs", Slug: "nba-nor-eas-2027-01-04-spread-home-4pt5", EventTitle: event, Question: "Spread: Tigers (-4.5)", Tags: []string{"sports"}, SportsType: "spreads", Line: "-4.5",
			Outcomes: []string{"Tigers", "Owls"}, Assets: []string{"0xs-tigers", "0xs-owls"}, End: gameStarts},
	}
	rows := run(t, polys, []Kalshi{winner, inPlay}).Rows
	if len(rows) != 3 {
		t.Fatalf("rows %v", sides(rows))
	}
	// Polymarket opened both long before Kalshi did: the later open counts.
	for i := range polys {
		polys[i].Opened = at("2026-12-20T05:09:00Z")
	}
	rows = run(t, polys, []Kalshi{winner, inPlay}).Rows
	for _, row := range rows {
		open := winner.Open
		if row.ConditionID == "0xs" {
			open = inPlay.Open
		}
		if row.FromTS != open.UnixMilli() || row.ToTS != winner.Close.UnixMilli() {
			t.Errorf("%s: from %s to %s, want from Kalshi's open %s to Kalshi's close %s", row.AssetID,
				unix(row.FromTS/1000).Format("2006-01-02T15:04:05Z"), unix(row.ToTS/1000).Format("2006-01-02T15:04:05Z"),
				open.Format("2006-01-02T15:04:05Z"), winner.Close.Format("2006-01-02T15:04:05Z"))
		}
		if row.FromTS > row.ToTS {
			t.Errorf("%s: the row starts after it ends", row.AssetID)
		}
	}
}

// The row starts when the later of the two markets opens, and a pair that is never open on both venues has none.
func TestARowStartsAtTheLaterOpenAndNeverAfterItsEnd(t *testing.T) {
	const start = 1798752600
	kalshi := upDownKalshi("ETH", "KXA-1", start, 15)
	early := upDownPoly("eth", "0xe", start, 15)
	early.Opened = unix(start - 86400)
	for _, row := range run(t, []Poly{early}, []Kalshi{kalshi}).Rows {
		if row.FromTS != start*1000 || row.ToTS != (start+900)*1000 {
			t.Fatalf("from %d to %d: Polymarket takes orders a day before the window, Kalshi from its start", row.FromTS, row.ToTS)
		}
	}
	late := upDownPoly("eth", "0xe", start, 15)
	late.Opened = unix(start + 120)
	for _, row := range run(t, []Poly{late}, []Kalshi{kalshi}).Rows {
		if row.FromTS != (start+120)*1000 {
			t.Fatalf("from %d: Polymarket opened two minutes into the window", row.FromTS)
		}
	}
	never := upDownPoly("eth", "0xe", start, 15)
	never.Opened = unix(start + 901)
	if rows := run(t, []Poly{never}, []Kalshi{kalshi}).Rows; len(rows) != 0 {
		t.Fatalf("rows %v: Polymarket opened after Kalshi closed", sides(rows))
	}

	// A pair of the judge: Polymarket's planned end lies before Kalshi's open. No row may start after it ends.
	poly := yesNoPoly("0xi", "quillco-ipo", "Will Quillco IPO before July 2027?", "2027-01-05T00:00:00Z")
	poly.Opened = at("2027-01-01T00:00:00Z")
	judged := Kalshi{Ticker: "KXQ-27", EventTitle: "Quillco IPO", Title: "Will Quillco IPO before July 2027?", Open: at("2027-01-06T00:00:00Z"), Close: at("2027-01-07T00:00:00Z")}
	result, err := Run(context.Background(), Input{Polys: []Poly{poly}, Kalshis: []Kalshi{judged}, Sealed: madeUpSealed(t), Judge: &fixedJudge{verdict: Verdict{Kind: "same", YesOutcome: 0, By: "model:stand-in"}}})
	if err != nil || len(result.Rows) != 2 {
		t.Fatalf("%d rows, error %v", len(result.Rows), err)
	}
	for _, row := range result.Rows {
		if row.FromTS != judged.Open.UnixMilli() || row.ToTS != judged.Close.UnixMilli() {
			t.Fatalf("from %d to %d, want Kalshi's open and close", row.FromTS, row.ToTS)
		}
	}
}

// A spread at a whole point can end in a push, which is no NO. The rule knows such a market as its own and
// gives no row, and it is no question for a judge either.
func TestASpreadAtAWholePointIsLeftOut(t *testing.T) {
	kalshi := gameKalshi("Spread", "EAS5", "Easton wins by over 5 points", "Easton wins by over 5 points", "greater", "5")
	spread := func(line string) Poly {
		return Poly{ConditionID: "0xs", Slug: "nba-nor-eas-2027-01-04-spread-home", EventTitle: "Owls vs. Tigers", Question: "Spread: Tigers (" + line + ")", Tags: []string{"sports"}, SportsType: "spreads", Line: line,
			Outcomes: []string{"Tigers", "Owls"}, Assets: []string{"0xs-tigers", "0xs-owls"}, End: at("2027-01-05T01:00:00Z")}
	}
	for _, line := range []string{"-5", "-5.0"} {
		if result := run(t, []Poly{spread(line)}, []Kalshi{kalshi}); len(result.Rows) != 0 || len(result.Waiting) != 0 {
			t.Fatalf("line %s: rows %v, %d wait", line, sides(result.Rows), len(result.Waiting))
		}
	}
	// The same pair at a half point is a twin, so only the whole point keeps the first one out.
	kalshi.Title, kalshi.YesSubTitle, kalshi.Floor = "Easton wins by over 5.5 points", "Easton wins by over 5.5 points", "5.5"
	if rows := run(t, []Poly{spread("-5.5")}, []Kalshi{kalshi}).Rows; len(rows) != 2 {
		t.Fatalf("a half point: rows %v", sides(rows))
	}
}

// The slug names the window. A market whose own times say another window is not trusted.
func TestUpOrDownNeedsPolymarketsTimesToAgreeWithItsSlug(t *testing.T) {
	const start = 1798752600
	kalshi := upDownKalshi("ETH", "KXA-1", start, 15)
	if rows := run(t, []Poly{upDownPoly("eth", "0xe", start, 15)}, []Kalshi{kalshi}).Rows; len(rows) != 2 {
		t.Fatalf("times that agree: rows %v", sides(rows))
	}
	otherEnd := upDownPoly("eth", "0xe", start, 15)
	otherEnd.End = unix(start + 300)
	otherStart := upDownPoly("eth", "0xe", start, 15)
	otherStart.Start = unix(start - 900)
	for name, poly := range map[string]Poly{"another end": otherEnd, "another start": otherStart} {
		if rows := run(t, []Poly{poly}, []Kalshi{kalshi}).Rows; len(rows) != 0 {
			t.Fatalf("%s than the slug says: rows %v", name, sides(rows))
		}
	}
}

// When the short names say one order and the names the other, which team is which is not known.
func TestAGameWhoseTeamsFitBothWaysRoundIsNotGuessed(t *testing.T) {
	kalshi := Kalshi{
		Ticker: "KXS-27JAN02HARWEL-HAR", EventTicker: "KXS-27JAN02HARWEL", Category: "Sports", EventTitle: "Harbour Town vs Wellgate",
		EventSubTitle: "HAR vs WEL (Jan 2)", Competition: "EPL", Scope: "Game", Title: "Harbour Town wins", YesSubTitle: "Harbour Town", StrikeType: "structured",
		Open: at("2026-12-20T00:00:00Z"), Close: at("2027-01-04T15:00:00Z"),
	}
	game := func(event string, outcomes ...string) Poly {
		return Poly{ConditionID: "0xg", Slug: "epl-har-wel-2027-01-02", EventTitle: event, Question: event, Tags: []string{"sports"}, SportsType: "moneyline",
			Outcomes: outcomes, Assets: []string{"0xg-first", "0xg-second"}, End: at("2027-01-02T15:00:00Z")}
	}
	// The slug says Harbour Town first, the title says Wellgate first.
	crossed := game("Wellgate FC vs. Harbour Town FC", "Wellgate FC", "Harbour Town FC")
	if result := run(t, []Poly{crossed}, []Kalshi{kalshi}); len(result.Rows) != 0 || len(result.Waiting) != 0 {
		t.Fatalf("rows %v, %d wait", sides(result.Rows), len(result.Waiting))
	}
	// With a title in the slug's order the same market is a twin.
	straight := game("Harbour Town FC vs. Wellgate FC", "Harbour Town FC", "Wellgate FC")
	if got, want := sides(run(t, []Poly{straight}, []Kalshi{kalshi}).Rows), []string{"0xg-first KXS-27JAN02HARWEL-HAR yes"}; !equal(got, want) {
		t.Fatalf("rows %v, want %v", got, want)
	}
}

func collegeGame(event, shorts, eventTicker string, teams ...string) []Kalshi {
	var out []Kalshi
	for i, team := range teams {
		out = append(out, Kalshi{
			Ticker: eventTicker + "-" + itoa(int64(i)), EventTicker: eventTicker, Category: "Sports", EventTitle: event, EventSubTitle: shorts,
			Competition: "NCAA Basketball (M)", Scope: "Game", Title: team + " wins", YesSubTitle: team, StrikeType: "structured",
			Open: at("2027-01-03T00:00:00Z"), Close: at("2027-01-18T00:00:00Z"),
		})
	}
	return out
}

func collegePoly(id, slug, home, away string) Poly {
	event := home + " vs. " + away
	return Poly{ConditionID: id, Slug: slug, EventTitle: event, Question: event, Tags: []string{"sports"}, SportsType: "moneyline",
		Outcomes: []string{home, away}, Assets: []string{id + "-home", id + "-away"}, End: at("2027-01-04T23:00:00Z")}
}

// Polymarket writes a college team with its nickname, so a team fits when Kalshi's name is part of Polymarket's.
// "Northfield" is part of "Northfield State Bears" too, and that is another school.
func TestATeamWhoseNameIsPartOfAnotherTeamsNameIsNotThatTeam(t *testing.T) {
	kalshis := collegeGame("Northfield vs Easton", "NOF vs EAS (Jan 4)", "KXC-27JAN04NOFEAS", "Northfield", "Easton")
	// The short names differ between the venues, so only the names can tie the teams together.
	right := collegePoly("0xr", "cbb-nfld-eatn-2027-01-04", "Northfield Owls", "Easton Tigers")
	wrong := collegePoly("0xw", "cbb-nfst-eatc-2027-01-04", "Northfield State Bears", "Easton Tech Hawks")
	want := []string{"0xr-home KXC-27JAN04NOFEAS-0 yes", "0xr-away KXC-27JAN04NOFEAS-1 yes"}
	if got := sides(run(t, []Poly{right}, kalshis).Rows); !equal(got, want) {
		t.Fatalf("the game itself: rows %v, want %v", got, want)
	}
	if got := sides(run(t, []Poly{wrong}, kalshis).Rows); len(got) != 0 {
		t.Fatalf("the game of two other schools: rows %v", got)
	}
	if got := sides(run(t, []Poly{wrong, right}, kalshis).Rows); !equal(got, want) {
		t.Fatalf("both games: rows %v, want %v", got, want)
	}
}

// No list of words knows every school. So a name also ties nothing when it fits two teams that the other venue
// lists in that league, on whatever day: which of them it is, is then a guess.
func TestATeamNameThatFitsTwoTeamsOfTheOtherVenueTiesNothing(t *testing.T) {
	kalshis := collegeGame("Northfield vs Easton", "NOF vs EAS (Jan 4)", "KXC-27JAN04NOFEAS", "Northfield", "Easton")
	game := collegePoly("0xg", "cbb-nfup-eatn-2027-01-04", "Northfield Upland Bears", "Easton Tigers")
	if rows := run(t, []Poly{game}, kalshis).Rows; len(rows) != 2 {
		t.Fatalf("one team of that name: rows %v", sides(rows))
	}
	// Three days later Polymarket lists another Northfield. Now Kalshi's "Northfield" can be either.
	other := collegePoly("0xo", "cbb-nfld-marl-2027-01-07", "Northfield Owls", "Marlow Lions")
	if result := run(t, []Poly{game, other}, kalshis); len(result.Rows) != 0 || len(result.Waiting) != 0 {
		t.Fatalf("two teams of that name: rows %v, %d wait", sides(result.Rows), len(result.Waiting))
	}
	// The same short names still tie the game, whatever the names say.
	short := game
	short.Slug = "cbb-nof-eas-2027-01-04"
	if rows := run(t, []Poly{short, other}, kalshis).Rows; len(rows) != 2 {
		t.Fatalf("the same short names: rows %v", sides(rows))
	}

	// Not every other team with the name in it is a rival.
	// A school comes before its nickname, so "Port Northfield Gulls" fits "Northfield" worse than "Northfield Upland Bears" does.
	port := collegePoly("0xp", "cbb-ptnf-marl-2027-01-07", "Port Northfield Gulls", "Marlow Lions")
	// The same team written twice is one team.
	twice := collegePoly("0xt", "cbb-nfup-marl-2027-01-09", "Northfield Upland Bears (W)", "Marlow Lions")
	if rows := run(t, []Poly{game, port, twice}, kalshis).Rows; len(rows) != 2 {
		t.Fatalf("a worse fit and the same team twice: rows %v", sides(rows))
	}
	// A team that Kalshi names more exactly is that team, and no rival for "Northfield".
	exact := collegeGame("Northfield-Marlow vs Quill", "NFM vs QUI (Jan 7)", "KXC-27JAN07NFMQUI", "Northfield-Marlow", "Quill")
	hawks := collegePoly("0xh", "cbb-nfma-qll-2027-01-07", "Northfield-Marlow Hawks", "Quill Herons")
	hawks.End = at("2027-01-07T23:00:00Z")
	want := []string{
		"0xg-home KXC-27JAN04NOFEAS-0 yes", "0xg-away KXC-27JAN04NOFEAS-1 yes",
		"0xh-home KXC-27JAN07NFMQUI-0 yes", "0xh-away KXC-27JAN07NFMQUI-1 yes",
	}
	if got := sides(run(t, []Poly{game, hawks}, append(kalshis, exact...)).Rows); !equal(got, want) {
		t.Fatalf("a team that Kalshi names more exactly: rows %v, want %v", got, want)
	}
	// Without Kalshi's own name for it, the Hawks could be Kalshi's "Northfield", and nothing is guessed.
	if rows := run(t, []Poly{game, hawks}, kalshis).Rows; len(rows) != 0 {
		t.Fatalf("two teams that lead with the name: rows %v", sides(rows))
	}
}

// The other way round: Polymarket's short name fits two teams that Kalshi lists.
func TestAShortNameOfPolymarketThatFitsTwoTeamsOfKalshiTiesNothing(t *testing.T) {
	kalshis := collegeGame("Northfield Upland vs Easton", "NUP vs EAS (Jan 4)", "KXC-27JAN04NUPEAS", "Northfield Upland", "Easton")
	game := collegePoly("0xg", "cbb-nfld-eatn-2027-01-04", "Northfield", "Easton Tigers")
	if rows := run(t, []Poly{game}, kalshis).Rows; len(rows) != 2 {
		t.Fatalf("one team of that name: rows %v", sides(rows))
	}
	other := collegeGame("Northfield Harbour vs Marlow", "NHA vs MAR (Jan 7)", "KXC-27JAN07NHAMAR", "Northfield Harbour", "Marlow")
	if rows := run(t, []Poly{game}, append(kalshis, other...)).Rows; len(rows) != 0 {
		t.Fatalf("two teams of that name: rows %v", sides(rows))
	}
}

// A word of otherSchool that both names have makes no other school, also when one venue writes it twice.
func TestAWordThatBothNamesHaveMakesNoOtherSchool(t *testing.T) {
	if !sameName("West Easton", "West Easton West Wolves") {
		t.Error("both are West Easton")
	}
	if sameName("Easton", "Easton West Wolves") {
		t.Error("Easton West is another school")
	}
}
