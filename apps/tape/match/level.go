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
// above a strike like 20999.99, so at least 21000.00. Polymarket asks whether the close of Binance's candle at the
// moment, of one minute for a day and of one hour for an hour, is higher than 21000. Ranges ("between") have other widths on the two venues and are left
// to the candidates.

// kalshiLevel reads "Bitcoin price on Dec 31, 2026?" and "Ethereum price at Dec 31, 2026 at 5pm EST?".
var kalshiLevel = regexp.MustCompile(`^(.+?) price (?:on|at) .+\?$`)

// polyLevel reads "Will the price of Bitcoin be above $21,000 on January 2?".
var polyLevel = regexp.MustCompile(`^Will the price of (.+?) be above \$([0-9][0-9,.]*) on .+\?$`)

// polyHourLevel reads "Ethereum above 1,234 on January 2, 5PM ET?". Stocks are asked about in like words, so the
// description has to name Binance's candle too.
var polyHourLevel = regexp.MustCompile(`^(.+?) above \$?([0-9][0-9,.]*) on .+ ET\?$`)

// hourCandle is how Polymarket's description of such a market names the candle.
const hourCandle = "1 hour candle"

// readPolyLevel reads the coin and the price, in hundredths, of a Polymarket level.
func readPolyLevel(p Poly) (coin string, price int64, ok bool) {
	m := polyLevel.FindStringSubmatch(p.Question)
	if m == nil && strings.Contains(p.Description, hourCandle) && strings.Contains(p.Description, "Binance") {
		m = polyHourLevel.FindStringSubmatch(p.Question)
	}
	if m == nil || !binary(p) {
		return "", 0, false
	}
	price, ok = hundredths(m[2])
	return asset(m[1]), price, ok
}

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
		coin, _, ok := readPolyLevel(p)
		return momentOf(coin, p.End), ok
	},
	pair: func(p Poly, k Kalshi) ([]side, string) {
		coin, want, _ := readPolyLevel(p)
		have, _ := kalshiAbove(k)
		if want != have {
			return nil, ""
		}
		return yesNo, fmt.Sprintf("%s above %s at %s", strings.ToUpper(coin), strings.TrimSuffix(contracts(want), ".00"), k.Close.UTC().Format(time.RFC3339))
	},
	differs: func(p Poly, _ Kalshi) string {
		candle := "one-minute"
		if strings.Contains(p.Description, hourCandle) {
			candle = "one-hour"
		}
		return "Polymarket reads the close of Binance's " + candle + " candle against USDT, which has to be higher than the price. Kalshi reads the 60-second average of CF Benchmarks' real-time index, which has to reach it."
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
