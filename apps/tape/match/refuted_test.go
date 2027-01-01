package match

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
)

// refutedOf runs on the lists with `before` as the last list and gives "asset ticker" of the `no` rows.
func refutedOf(t *testing.T, in Input) (Result, []string) {
	t.Helper()
	in.Sealed = madeUpSealed(t)
	result, err := Run(context.Background(), in)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, r := range result.Refuted {
		if r.Kind != No || r.Differs != "" || r.Why == "" {
			t.Fatalf("a row that takes back: %+v", r)
		}
		out = append(out, r.AssetID+" "+r.KalshiTicker)
	}
	return result, out
}

// listed is what an earlier, wrong list said about the pair of ipoPair.
func listed(family string) []Row {
	row := Row{ConditionID: "0xi", AssetID: "0xi-yes", KalshiTicker: "KXQ-27JUL", Kind: Same, Why: "old words", CheckedBy: "rule:" + family, KalshiSide: "yes", Family: family, Outcome: "Yes"}
	other := row
	other.AssetID, other.KalshiSide, other.Outcome = "0xi-no", "no", "No"
	return []Row{row, other}
}

var bothTokens = []string{"0xi-no KXQ-27JUL", "0xi-yes KXQ-27JUL"}

// answered are stored answers that hold one verdict on the pair of ipoPair.
func answered(t *testing.T, polys []Poly, kalshis []Kalshi, v Verdict) *Answers {
	t.Helper()
	answers, err := OpenAnswers(filepath.Join(t.TempDir(), "answers.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if err := answers.Put(Pair{Poly: polys[0], Kalshi: kalshis[0]}, v); err != nil {
		t.Fatal(err)
	}
	return answers
}

func TestAPairThatProvesWrongGetsARowOfKindNo(t *testing.T) {
	polys, kalshis := ipoPair()
	no := answered(t, polys, kalshis, Verdict{Kind: "no", YesOutcome: -1, By: "model:stand-in"})
	if _, got := refutedOf(t, Input{Polys: polys, Kalshis: kalshis, Answers: no, Before: listed("model")}); !equal(got, bothTokens) {
		t.Errorf("the stored answer says no now: %v", got)
	}
	// The market is no game, so the rule that once paired it does not pair it any more, and nobody waits for it.
	if _, got := refutedOf(t, Input{Polys: polys, Kalshis: kalshis, Answers: no, Before: listed("game")}); !equal(got, bothTokens) {
		t.Errorf("the rule no longer pairs the two: %v", got)
	}
	// A pair of the model that a rule claims now and does not pair.
	coin := yesNoPoly("0xi", "made-up", "Will the price of Bitcoin be above $21,000 on January 2?", "2027-01-02T17:00:00Z")
	if _, got := refutedOf(t, Input{Polys: []Poly{coin}, Kalshis: kalshis, Before: listed("model")}); !equal(got, bothTokens) {
		t.Errorf("a rule claims the market and pairs it with nothing: %v", got)
	}
}

func TestWhatTheNeverListBlocksLaterGetsARowOfKindNoWithoutItsWords(t *testing.T) {
	polys, kalshis := ipoPair()
	polys[0].Question = "Will the hostages be freed before July 2027?"
	// Kalshi's side can be closed already: the topic is kept out all the same.
	for name, k := range map[string][]Kalshi{"both listed": kalshis, "Kalshi closed": nil} {
		result, got := refutedOf(t, Input{Polys: polys, Kalshis: k, Before: listed("model")})
		if !equal(got, bothTokens) {
			t.Fatalf("%s: %v", name, got)
		}
		if why := result.Refuted[0].Why; strings.Contains(why, "old words") || !strings.Contains(why, "never list") {
			t.Errorf("%s: why is %q", name, why)
		}
	}
	polys, kalshis = ipoPair()
	kalshis[0].Title = "Will the hostages be freed before July 2027?"
	if _, got := refutedOf(t, Input{Polys: polys, Kalshis: kalshis, Before: listed("model")}); !equal(got, bothTokens) {
		t.Errorf("blocked by Kalshi's words: %v", got)
	}
}

// A recording that ends by mistake is lost for good, so a silence takes nothing back.
func TestAPairThatOnlyLeavesTheListGetsNoRow(t *testing.T) {
	polys, kalshis := ipoPair()
	same := answered(t, polys, kalshis, Verdict{Kind: "same", YesOutcome: 0, By: "model:stand-in"})
	late := []Kalshi{kalshis[0]}
	late[0].Close = at("2027-07-20T00:00:00Z")
	otherWords := []Kalshi{kalshis[0]}
	otherWords[0].Title, otherWords[0].EventTitle = "Something else", "Something else"
	for name, in := range map[string]Input{
		"Kalshi closed":                     {Polys: polys, Before: listed("game")},
		"Polymarket closed":                 {Kalshis: kalshis, Before: listed("game")},
		"the answer is missing":             {Polys: polys, Kalshis: kalshis, Before: listed("model")},
		"no answer and no candidate":        {Polys: polys, Kalshis: otherWords, Before: listed("model")},
		"the answer stands, no candidate":   {Polys: polys, Kalshis: late, Answers: same, Before: listed("model")},
		"the pair is still there":           {Polys: polys, Kalshis: kalshis, Answers: same, Before: listed("model")},
		"nothing was listed before":         {Polys: polys, Kalshis: kalshis},
		"waiting, and a rule had it before": {Polys: polys, Kalshis: kalshis, Before: listed("game")},
	} {
		if _, got := refutedOf(t, in); len(got) != 0 {
			t.Errorf("%s: %v", name, got)
		}
	}
}

// Two twins of one token are a guess (oneTwin), so the one that was listed is taken back.
func TestATokenThatGetsASecondTwinIsTakenBack(t *testing.T) {
	polys, kalshis := ipoPair()
	second := kalshis[0]
	second.Ticker = "KXQ-B"
	answers := answered(t, polys, kalshis, Verdict{Kind: "same", YesOutcome: 0, By: "model:stand-in"})
	if err := answers.Put(Pair{Poly: polys[0], Kalshi: second}, Verdict{Kind: "same", YesOutcome: 0, By: "model:stand-in"}); err != nil {
		t.Fatal(err)
	}
	if _, got := refutedOf(t, Input{Polys: polys, Kalshis: []Kalshi{kalshis[0], second}, Answers: answers, Before: listed("model")}); !equal(got, bothTokens) {
		t.Errorf("%v", got)
	}
}

func TestARowOfKindNoStaysWhilePolymarketListsTheMarketAndGoesWhenThePairIsBack(t *testing.T) {
	polys, kalshis := ipoPair()
	before := listed("model")
	for i := range before {
		before[i].Kind, before[i].Why = No, "said before"
	}
	if result, got := refutedOf(t, Input{Polys: polys, Before: before}); !equal(got, bothTokens) || result.Refuted[0].Why != "said before" {
		t.Errorf("Kalshi has closed: %v", got)
	}
	if _, got := refutedOf(t, Input{Kalshis: kalshis, Before: before}); len(got) != 0 {
		t.Errorf("Polymarket has closed: %v", got)
	}
	same := answered(t, polys, kalshis, Verdict{Kind: "same", YesOutcome: 0, By: "model:stand-in"})
	if result, got := refutedOf(t, Input{Polys: polys, Kalshis: kalshis, Answers: same, Before: before}); len(got) != 0 || len(result.Rows) != 2 {
		t.Errorf("the pair is back: %v, %d rows", got, len(result.Rows))
	}
}

func TestRowsOfKindNoAreNoTwins(t *testing.T) {
	rows := listed("model")
	rows[1].Kind = No
	if got := AssetIDs(rows); !equal(got, []string{"0xi-yes"}) {
		t.Errorf("tokens to record: %v", got)
	}
	if got := Twins(rows); len(got) != 1 || got[0].AssetID != "0xi-yes" {
		t.Errorf("twins: %v", got)
	}
}

func TestLateCountsNewTokensFromTheOpeningOfBothMarkets(t *testing.T) {
	row := func(asset string, from int64) Row { return Row{AssetID: asset, FromTS: from} }
	before := []Row{row("old", 0)}
	rows := []Row{row("old", 0), row("at-the-limit", 70_000), row("one-ms-over", 69_999), row("before-it-opens", 500_000)}
	if fresh, late, longest := Late(before, rows, 100_000, 30_000); fresh != 3 || late != 1 || longest != 30_001 {
		t.Errorf("%d new, %d late, longest %d ms", fresh, late, longest)
	}
}
