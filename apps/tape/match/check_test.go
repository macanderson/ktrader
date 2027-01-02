package match

import (
	"fmt"
	"slices"
	"strings"
	"testing"
)

// madeRows makes n pairs of a family, each with a row for YES and one for NO.
func madeRows(family string, kind Kind, n int) []Row {
	var rows []Row
	for i := range n {
		id := fmt.Sprintf("0x%s%03d", family, i)
		ticker := fmt.Sprintf("KX%s-%03d", strings.ToUpper(family), i)
		rows = append(rows,
			Row{ConditionID: id, AssetID: id + "-no", KalshiTicker: ticker, Kind: kind, Family: family, KalshiSide: "no"},
			Row{ConditionID: id, AssetID: id + "-yes", KalshiTicker: ticker, Kind: kind, Family: family, KalshiSide: "yes"})
	}
	return rows
}

func allFamilies() []Row {
	rows := madeRows("updown", Near, 5000)
	rows = append(rows, madeRows("level", Near, 40)...)
	rows = append(rows, madeRows("game", Same, 900)...)
	rows = append(rows, madeRows("temp", Near, 70)...)
	return append(rows, madeRows("model", Same, 25)...)
}

func TestTheSampleDrawsThreeHundredPairsOverAllFamilies(t *testing.T) {
	sample := Sample(allFamilies(), SampleSize, 7, madeUpSealed(t))
	if len(sample) != SampleSize {
		t.Fatalf("%d pairs, want %d", len(sample), SampleSize)
	}
	count := map[string]int{}
	seen := map[string]bool{}
	for _, r := range sample {
		count[r.Family]++
		key := r.ConditionID + "|" + r.KalshiTicker
		if seen[key] || r.KalshiSide != "yes" {
			t.Fatalf("%s is drawn twice or by its NO row", key)
		}
		seen[key] = true
	}
	// Small families are drawn whole, and the large ones share the rest evenly: 5,000 windows crowd nobody out.
	want := map[string]int{"model": 25, "level": 40, "temp": 70, "game": 82, "updown": 83}
	for family, n := range want {
		if count[family] != n {
			t.Fatalf("drawn %v, want %v", count, want)
		}
	}
	again := Sample(allFamilies(), SampleSize, 7, madeUpSealed(t))
	for i := range sample {
		if sample[i] != again[i] {
			t.Fatal("the same seed has to draw the same pairs")
		}
	}
	if other := Sample(allFamilies(), SampleSize, 8, madeUpSealed(t)); other[0] == sample[0] && other[4] == sample[4] && other[9] == sample[9] {
		t.Fatal("another seed has to draw other pairs")
	}
}

func checksOf(sample []Row, holds func(i int, r Row) bool) []Checked {
	var checks []Checked
	for i, r := range sample {
		checks = append(checks, Checked{ConditionID: r.ConditionID, KalshiTicker: r.KalshiTicker, Holds: holds(i, r), By: "second agent", List: "the list"})
	}
	return checks
}

func TestTheProofNeedsNinetyEightPercentOfSameAndNoBlockedTopic(t *testing.T) {
	sample := Sample(allFamilies(), SampleSize, 7, madeUpSealed(t))
	all := checksOf(sample, func(int, Row) bool { return true })
	if problems := Score(sample, "the list", all).Problems(SampleSize, Families); len(problems) != 0 {
		t.Fatalf("a sample where everything holds: %v", problems)
	}

	// 107 pairs are `same` here: 82 games and 25 of the model. Two wrong ones are 98.1%, three are 97.2%.
	wrong := func(n int) []Checked {
		left := n
		return checksOf(sample, func(_ int, r Row) bool {
			if r.Kind == Same && left > 0 {
				left--
				return false
			}
			return true
		})
	}
	if tally := Score(sample, "the list", wrong(2)); tally.Same != 107 || len(tally.Problems(SampleSize, Families)) != 0 {
		t.Fatalf("2 wrong of %d `same`: %v", tally.Same, tally.Problems(SampleSize, Families))
	}
	if problems := Score(sample, "the list", wrong(3)).Problems(SampleSize, Families); len(problems) != 1 || !strings.Contains(problems[0], "104 of 107") {
		t.Fatalf("3 wrong of 107 `same` is under 98%%: %v", problems)
	}
	// The spec's 98% names `same`. A `near` row with the sides the wrong way round is as wrong, so the `near`
	// pairs are held to the same share, counted apart: 193 pairs are `near` here.
	nearWrong := func(n int) []Checked {
		left := n
		return checksOf(sample, func(_ int, r Row) bool {
			if r.Kind == Near && left > 0 {
				left--
				return false
			}
			return true
		})
	}
	if tally := Score(sample, "the list", nearWrong(3)); tally.Near != 193 || len(tally.Problems(SampleSize, Families)) != 0 {
		t.Fatalf("3 wrong of %d `near`: %v", tally.Near, tally.Problems(SampleSize, Families))
	}
	if problems := Score(sample, "the list", nearWrong(4)).Problems(SampleSize, Families); len(problems) != 1 || !strings.Contains(problems[0], "189 of 193 `near`") {
		t.Fatalf("4 wrong of 193 `near` is under 98%%: %v", problems)
	}

	blocked := checksOf(sample, func(int, Row) bool { return true })
	blocked[17].Blocked = true
	if problems := Score(sample, "the list", blocked).Problems(SampleSize, Families); len(problems) != 1 || !strings.Contains(problems[0], "blocked topic") {
		t.Fatalf("one blocked topic: %v", problems)
	}
	if problems := Score(sample, "the list", all[:290]).Problems(SampleSize, Families); len(problems) != 1 || !strings.Contains(problems[0], "10 pairs have no answer") {
		t.Fatalf("ten unchecked: %v", problems)
	}
	small := Sample(madeRows("game", Same, 120), SampleSize, 7, madeUpSealed(t))
	problems := Score(small, "the list", checksOf(small, func(int, Row) bool { return true })).Problems(SampleSize, Families)
	if len(problems) != 2 || !strings.Contains(problems[0], "120 pairs, not 300") || !strings.Contains(problems[1], "level, model, temp, updown") {
		t.Fatalf("a sample of one family: %v", problems)
	}
}

func TestTheVolumeShareCountsContractsExactlyAndLeavesOutWhatIsKeptShut(t *testing.T) {
	kalshis := []Kalshi{
		{Ticker: "KXA-1", Volume24h: "1000.50"},
		{Ticker: "KXA-2", Volume24h: "2999.50"},
		{Ticker: "KXB-1", Volume24h: "6000.00"},
		{Ticker: "KXSHUT-1", Volume24h: "90000.00"},
		{Ticker: "KXSHUT-2", Volume24h: "90000.00"},
		{Ticker: "KXSHUTD-1", Volume24h: "90000.00"},
		{Ticker: "KXOUT-1", Volume24h: "90000.00"},
		{Ticker: "KXC-1", Volume24h: ""},
	}
	rows := []Row{{KalshiTicker: "KXA-1"}, {KalshiTicker: "KXA-1"}, {KalshiTicker: "KXB-1"}, {KalshiTicker: "KXSHUT-1"}}
	share := VolumeShare(kalshis, rows, func(k Kalshi) string { return k.Volume24h }, madeUpSealed(t), map[string]bool{"KXOUT": true, "KXSHUT": true, "KXNONE": true})
	// 70.005% is 70.01% to the nearest hundredth, not 70.00%.
	if share.Markets != 4 || share.TwinMarkets != 2 || share.All != 1000000 || share.Twin != 700050 || share.BasisPoints() != 7001 || share.Unread != 0 {
		t.Fatalf("%+v, %d basis points", share, share.BasisPoints())
	}
	if got, want := share.String(), "70.01% (7000.50 of 10000.00 contracts, 2 of 4 markets)"; got != want {
		t.Fatalf("printed %q, want %q: nothing is cut off", got, want)
	}
	// KXSHUT, KXSHUTD and KXOUT. A series that the list and the flag both name counts once, and one without a market not at all.
	if share.LeftOut != 3 {
		t.Fatalf("%d series are left out, want 3", share.LeftOut)
	}
	if (Share{}).BasisPoints() != 0 {
		t.Fatal("no volume is no share")
	}
}

func TestDescribeGivesTheWordsOfBothMarketsAndNoPrice(t *testing.T) {
	polys, kalshis := ipoPair()
	kalshis[0].Rules = "If Quillco lists before July 2027, then the market resolves to Yes."
	drawn := Describe([]Row{{ConditionID: "0xi", KalshiTicker: "KXQ-27JUL", Family: "model"}}, polys, kalshis, madeUpSealed(t))
	if len(drawn) != 1 || drawn[0].PolyQuestion != polys[0].Question || drawn[0].KalshiRules != kalshis[0].Rules || len(drawn[0].PolyOutcomes) != 2 {
		t.Fatalf("%+v", drawn)
	}
}

// A sample in which no `near` pair holds proves nothing, also when it has no `same` pair at all. And an answer
// that nobody signed is no answer of a second agent.
func TestTheProofCountsNearPairsAndWhoChecked(t *testing.T) {
	rows := madeRows("updown", Near, 150)
	rows = append(rows, madeRows("temp", Near, 100)...)
	rows = append(rows, madeRows("level", Near, 50)...)
	sample := Sample(rows, SampleSize, 7, madeUpSealed(t))
	families := []string{"updown", "temp", "level"}

	noneHolds := checksOf(sample, func(int, Row) bool { return false })
	problems := Score(sample, "the list", noneHolds).Problems(SampleSize, families)
	if len(problems) != 1 || !strings.Contains(problems[0], "0 of 300 `near`") {
		t.Fatalf("no `near` pair holds: %v", problems)
	}

	unsigned := checksOf(sample, func(int, Row) bool { return true })
	unsigned[3].By, unsigned[9].By = "", "  "
	problems = Score(sample, "the list", unsigned).Problems(SampleSize, families)
	if len(problems) != 1 || !strings.Contains(problems[0], "2 answers name nobody") {
		t.Fatalf("two answers without a checker: %v", problems)
	}
}

// A volume that is no number of hundredths is said, not counted as nothing in silence.
func TestTheVolumeShareSaysWhatItCouldNotRead(t *testing.T) {
	kalshis := []Kalshi{
		{Ticker: "KXA-1", Volume24h: "100.005"},
		{Ticker: "KXA-2", Volume24h: "1e3"},
		{Ticker: "KXA-3", Volume24h: "199.99"},
		{Ticker: "KXA-4", Volume24h: "0.01"},
		{Ticker: "KXA-5", Volume24h: ""},
		// Nobody trades less than nothing.
		{Ticker: "KXA-6", Volume24h: "-5.00"},
	}
	share := VolumeShare(kalshis, []Row{{KalshiTicker: "KXA-3"}}, func(k Kalshi) string { return k.Volume24h }, madeUpSealed(t), nil)
	if share.Markets != 6 || share.Unread != 3 || share.All != 20000 || share.Twin != 19999 || share.BasisPoints() != 10000 {
		t.Fatalf("%+v, %d basis points", share, share.BasisPoints())
	}
	// 199.99 of 200.00 is 99.995%: 100.00% to the nearest hundredth, with the contracts as they are.
	want := "100.00% (199.99 of 200.00 contracts, 1 of 6 markets). The volume of 3 markets could not be read and is in neither sum"
	if got := share.String(); got != want {
		t.Fatalf("printed %q, want %q", got, want)
	}
}

// Kalshi writes the level that a short window has to beat into the event's title. For a series that is kept
// shut, that title is a number nobody may see: the pair is not drawn, a row of it is described without a word,
// and its volume is in no sum, with or without the flag.
func TestNothingOfAMarketThatIsKeptShutLeavesTheList(t *testing.T) {
	const start = 1798752600
	shut := upDownKalshi("BTC", "KXMADEUP15M-27JAN021530-30", start, 15)
	shut.EventTitle, shut.YesSubTitle, shut.Rules, shut.Volume24h = "BTC 15 min: the level is 12,345.67", "Above 12,345.67", "Above 12,345.67 at the end.", "5000.00"
	five := upDownKalshi("BTC", "KXSHUT5M-27JAN021530-30", start, 5)
	five.EventTitle, five.Volume24h = "BTC 5 min: the level is 12,345.67", "3000.00"
	open := upDownKalshi("ETH", "KXETH15M-27JAN021530-30", start, 15)
	open.EventTitle, open.Volume24h = "ETH 15 min: the level is 765.43", "1000.00"
	other := Kalshi{Ticker: "KXO-1", Volume24h: "1000.00"}
	kalshis := []Kalshi{shut, five, open, other}
	polys := []Poly{upDownPoly("btc", "0xb", start, 15), upDownPoly("btc", "0xf", start, 5), upDownPoly("eth", "0xe", start, 15)}
	for i := range polys {
		polys[i].Description = "Made-up words of Polymarket's market, with the level 12,345.67."
	}

	rows := run(t, polys, kalshis).Rows
	// The rows stay: a row holds names and times, and the recorder needs the tokens.
	if len(rows) != 6 {
		t.Fatalf("rows %v", sides(rows))
	}
	for _, row := range rows {
		if strings.Contains(row.Why+row.Differs, "12,345") {
			t.Fatalf("a row holds the level: %+v", row)
		}
	}
	drawn := Sample(rows, SampleSize, 7, madeUpSealed(t))
	if len(drawn) != 1 || drawn[0].KalshiTicker != open.Ticker {
		t.Fatalf("drawn %v: only the pair of the open series", sides(drawn))
	}
	for _, d := range Describe(rows, polys, kalshis, madeUpSealed(t)) {
		words := d.PolyEvent + d.PolyQuestion + d.PolyDescription + d.KalshiEvent + d.KalshiTitle + d.KalshiYesSubTitle + d.KalshiRules
		if (d.Row.KalshiTicker != open.Ticker) != (words == "") {
			t.Fatalf("%s is described with %q", d.Row.KalshiTicker, words)
		}
	}
	share := VolumeShare(kalshis, rows, func(k Kalshi) string { return k.Volume24h }, madeUpSealed(t), nil)
	if share.Markets != 2 || share.All != 200000 || share.Twin != 100000 {
		t.Fatalf("%+v: the volume of a series that is kept shut is counted", share)
	}
}

// A sample proves the list that it was drawn from, and no other.
func TestASampleIsTiedToItsList(t *testing.T) {
	sealed := madeUpSealed(t)
	all := allFamilies()
	sample, err := Draw(all, SampleSize, 7, nil, nil, sealed)
	if err != nil {
		t.Fatal(err)
	}
	rows, list, err := Tied(sample, all, sealed)
	if err != nil || len(rows) != SampleSize || list == "" {
		t.Fatalf("its own list: %d rows, error %v", len(rows), err)
	}

	// One row more, and one row that says something else: both are other lists, also where no drawn pair changed.
	drawn := map[string]bool{}
	for _, r := range rows {
		drawn[r.ConditionID] = true
	}
	turned := slices.Clone(all)
	for i := range turned {
		if !drawn[turned[i].ConditionID] {
			turned[i].Kind = Near
			turned[i].Differs = "Made up."
			break
		}
	}
	for name, other := range map[string][]Row{
		"a row more": append(slices.Clone(all), madeRows("game", Same, 901)[1800:]...), "a row that changed": turned, "an empty list": nil,
	} {
		if _, _, err := Tied(sample, other, sealed); err == nil || !strings.Contains(err.Error(), "not drawn from this match.jsonl") {
			t.Errorf("%s: %v", name, err)
		}
	}
	// Rows that were chosen and not drawn.
	chosen := slices.Clone(sample)
	chosen[0], chosen[1] = chosen[1], chosen[0]
	if _, _, err := Tied(chosen, all, sealed); err == nil || !strings.Contains(err.Error(), "seed 7") {
		t.Errorf("a sample that the seed does not draw: %v", err)
	}

	// An answer to the same pair in another list is no answer here.
	checks := checksOf(rows, func(int, Row) bool { return true })
	for i := range checks {
		checks[i].List = list
	}
	checks[4].List = "another list"
	tally := Score(rows, list, checks)
	if tally.Unchecked != 1 || tally.Stale != 1 || tally.Signed["second agent"] != SampleSize-1 {
		t.Fatalf("%d unchecked, %d stale, signed %v", tally.Unchecked, tally.Stale, tally.Signed)
	}
	if problems := tally.Problems(SampleSize, Families); len(problems) != 2 || !strings.Contains(problems[1], "`list`") {
		t.Fatalf("an answer to another list: %v", problems)
	}
}
