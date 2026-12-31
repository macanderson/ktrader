package match

import (
	"fmt"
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
	sample := Sample(allFamilies(), SampleSize, 7)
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
	again := Sample(allFamilies(), SampleSize, 7)
	for i := range sample {
		if sample[i] != again[i] {
			t.Fatal("the same seed has to draw the same pairs")
		}
	}
	if other := Sample(allFamilies(), SampleSize, 8); other[0] == sample[0] && other[4] == sample[4] && other[9] == sample[9] {
		t.Fatal("another seed has to draw other pairs")
	}
}

func checksOf(sample []Row, holds func(i int, r Row) bool) []Checked {
	var checks []Checked
	for i, r := range sample {
		checks = append(checks, Checked{ConditionID: r.ConditionID, KalshiTicker: r.KalshiTicker, Holds: holds(i, r), By: "second agent"})
	}
	return checks
}

func TestTheProofNeedsNinetyEightPercentOfSameAndNoBlockedTopic(t *testing.T) {
	sample := Sample(allFamilies(), SampleSize, 7)
	all := checksOf(sample, func(int, Row) bool { return true })
	if problems := Score(sample, all).Problems(SampleSize, Families); len(problems) != 0 {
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
	if tally := Score(sample, wrong(2)); tally.Same != 107 || len(tally.Problems(SampleSize, Families)) != 0 {
		t.Fatalf("2 wrong of %d `same`: %v", tally.Same, tally.Problems(SampleSize, Families))
	}
	if problems := Score(sample, wrong(3)).Problems(SampleSize, Families); len(problems) != 1 || !strings.Contains(problems[0], "104 of 107") {
		t.Fatalf("3 wrong of 107 `same` is under 98%%: %v", problems)
	}
	// A `near` that does not hold is not what the 98% count.
	nearWrong := checksOf(sample, func(_ int, r Row) bool { return r.Kind == Same })
	if problems := Score(sample, nearWrong).Problems(SampleSize, Families); len(problems) != 0 {
		t.Fatalf("near pairs: %v", problems)
	}

	blocked := checksOf(sample, func(int, Row) bool { return true })
	blocked[17].Blocked = true
	if problems := Score(sample, blocked).Problems(SampleSize, Families); len(problems) != 1 || !strings.Contains(problems[0], "blocked topic") {
		t.Fatalf("one blocked topic: %v", problems)
	}
	if problems := Score(sample, all[:290]).Problems(SampleSize, Families); len(problems) != 1 || !strings.Contains(problems[0], "10 pairs have no answer") {
		t.Fatalf("ten unchecked: %v", problems)
	}
	small := Sample(madeRows("game", Same, 120), SampleSize, 7)
	problems := Score(small, checksOf(small, func(int, Row) bool { return true })).Problems(SampleSize, Families)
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
		{Ticker: "KXC-1", Volume24h: ""},
	}
	rows := []Row{{KalshiTicker: "KXA-1"}, {KalshiTicker: "KXA-1"}, {KalshiTicker: "KXB-1"}, {KalshiTicker: "KXSHUT-1"}}
	share := VolumeShare(kalshis, rows, func(k Kalshi) string { return k.Volume24h }, func(k Kalshi) bool { return strings.HasPrefix(k.Ticker, "KXSHUT-") })
	if share.Markets != 4 || share.TwinMarkets != 2 || share.All != 1000000 || share.Twin != 700050 || share.BasisPoints() != 7000 {
		t.Fatalf("%+v, %d basis points", share, share.BasisPoints())
	}
	if (Share{}).BasisPoints() != 0 {
		t.Fatal("no volume is no share")
	}
}

func TestDescribeGivesTheWordsOfBothMarketsAndNoPrice(t *testing.T) {
	polys, kalshis := ipoPair()
	kalshis[0].Rules = "If Quillco lists before July 2027, then the market resolves to Yes."
	drawn := Describe([]Row{{ConditionID: "0xi", KalshiTicker: "KXQ-27JUL", Family: "model"}}, polys, kalshis)
	if len(drawn) != 1 || drawn[0].PolyQuestion != polys[0].Question || drawn[0].KalshiRules != kalshis[0].Rules || len(drawn[0].PolyOutcomes) != 2 {
		t.Fatalf("%+v", drawn)
	}
}
