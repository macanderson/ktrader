package match

import (
	"fmt"
	"regexp"
	"strings"
	"time"
)

// Price levels: a coin, a moment and a price that it is above.
//
// Near, not same. Kalshi asks whether the 60-second average of CF Benchmarks' real-time index before the moment is
// above a strike like 37999.99, so at least 38000.00. Polymarket asks whether the close of Binance's one-minute
// candle at the moment is higher than 38000. Ranges ("between") have other widths on the two venues and are left
// to the candidates.

// kalshiLevel reads "Bitcoin price on Dec 31, 2026?" and "Ethereum price at Dec 31, 2026 at 5pm EST?".
var kalshiLevel = regexp.MustCompile(`^(.+?) price (?:on|at) .+\?$`)

// polyLevel reads "Will the price of Bitcoin be above $40,000 on January 1?".
var polyLevel = regexp.MustCompile(`^Will the price of (.+?) be above \$([0-9][0-9,.]*) on .+\?$`)

var level = rule{
	family: "level",
	kind:   Near,
	kalshi: func(k Kalshi) (string, bool) {
		m := kalshiLevel.FindStringSubmatch(k.Title)
		if m == nil || !strings.Contains(k.Rules, "CF Benchmarks") {
			return "", false
		}
		if _, ok := kalshiAbove(k); !ok {
			return "", false
		}
		return momentOf(asset(m[1]), k.Close), true
	},
	poly: func(p Poly) (string, bool) {
		m := polyLevel.FindStringSubmatch(p.Question)
		if m == nil || !binary(p) {
			return "", false
		}
		if _, ok := hundredths(m[2]); !ok {
			return "", false
		}
		return momentOf(asset(m[1]), p.End), true
	},
	pair: func(p Poly, k Kalshi) ([]side, string) {
		m := polyLevel.FindStringSubmatch(p.Question)
		want, _ := hundredths(m[2])
		have, _ := kalshiAbove(k)
		if want != have {
			return nil, ""
		}
		return yesNo, fmt.Sprintf("%s above %s at %s", strings.ToUpper(asset(m[1])), strings.ReplaceAll(m[2], ",", ""), k.Close.UTC().Format(time.RFC3339))
	},
	differs: func(Poly, Kalshi) string {
		return "Polymarket reads the close of Binance's one-minute candle against USDT, which has to be higher than the price. Kalshi reads the 60-second average of CF Benchmarks' real-time index, which has to reach it."
	},
}

// kalshiAbove is the lowest price, in hundredths, at which YES wins.
func kalshiAbove(k Kalshi) (int64, bool) {
	floor, ok := hundredths(k.Floor)
	if !ok {
		return 0, false
	}
	switch k.StrikeType {
	case "greater":
		return floor + 1, true
	case "greater_or_equal":
		return floor, true
	}
	return 0, false
}

func momentOf(coin string, at time.Time) string {
	return fmt.Sprintf("%s|%d", coin, at.Unix())
}
