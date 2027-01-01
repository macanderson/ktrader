package match

import (
	"context"
	"strconv"
	"testing"
	"time"
)

// Every market in these tests is made up. Names of leagues and coins are real, games, strikes and ids are not.

func at(text string) time.Time {
	t, err := time.Parse(time.RFC3339, text)
	if err != nil {
		panic(err)
	}
	return t
}

func yesNoPoly(id, slug, question string, end string) Poly {
	return Poly{ConditionID: id, Slug: slug, Question: question, EventTitle: question, Outcomes: []string{"Yes", "No"}, Assets: []string{id + "-yes", id + "-no"}, End: at(end)}
}

// run matches without a judge and without stored answers.
func run(t *testing.T, polys []Poly, kalshis []Kalshi) Result {
	t.Helper()
	result, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t)})
	if err != nil {
		t.Fatal(err)
	}
	return result
}

// sides lists "asset ticker side" of the rows.
func sides(rows []Row) []string {
	var out []string
	for _, r := range rows {
		out = append(out, r.AssetID+" "+r.KalshiTicker+" "+r.KalshiSide)
	}
	return out
}

func equal(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func itoa(n int64) string { return strconv.FormatInt(n, 10) }

func unix(seconds int64) time.Time { return time.Unix(seconds, 0).UTC() }
