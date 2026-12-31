package match

import (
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
