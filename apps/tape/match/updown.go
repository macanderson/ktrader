package match

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Up or down: a coin, a start and a length. Both venues open one market for each window.
//
// Near, not same. Kalshi compares the 60-second averages of CF Benchmarks' real-time index before both ends
// (its `rules_primary`). Polymarket compares Chainlink's 60-second averages (its `description`). Both give a
// tie to Up, so only the index differs.

// kalshiUpDown reads "ETH price up in next 15 mins?".
var kalshiUpDown = regexp.MustCompile(`^([A-Za-z0-9]+) price up in next (\d+) mins?\?$`)

// polyUpDown reads the slug "eth-updown-15m-1798752600": coin, length, start in seconds since 1970.
var polyUpDown = regexp.MustCompile(`^([a-z0-9]+)-updown-(\d+)(m|h)-(\d{9,11})$`)

var updown = rule{
	family: "updown",
	kind:   Near,
	kalshi: func(k Kalshi) (string, bool) {
		m := kalshiUpDown.FindStringSubmatch(k.Title)
		if m == nil {
			return "", false
		}
		minutes, err := strconv.Atoi(m[2])
		// The window is the market's own life. A title that says another length than the times is not trusted.
		if err != nil || k.Close.Sub(k.Open) != time.Duration(minutes)*time.Minute {
			return "", false
		}
		return windowOf(asset(m[1]), k.Open.Unix(), int64(minutes)*60), true
	},
	poly: func(p Poly) (string, bool) {
		m := polyUpDown.FindStringSubmatch(p.Slug)
		if m == nil || len(p.Outcomes) != 2 || len(p.Assets) != 2 || p.Outcomes[0] != "Up" || p.Outcomes[1] != "Down" {
			return "", false
		}
		length, _ := strconv.ParseInt(m[2], 10, 64)
		length *= 60
		if m[3] == "h" {
			length *= 60
		}
		start, _ := strconv.ParseInt(m[4], 10, 64)
		if p.End.Unix() != start+length || (!p.Start.IsZero() && p.Start.Unix() != start) {
			return "", false
		}
		return windowOf(asset(m[1]), start, length), true
	},
	pair: func(p Poly, k Kalshi) ([]side, string) {
		why := fmt.Sprintf("%s up or down from %s for %s", strings.ToUpper(coinOf(p)), k.Open.UTC().Format(time.RFC3339), k.Close.Sub(k.Open))
		return []side{{outcome: 0, yes: true}, {outcome: 1, yes: false}}, why
	},
	differs: func(p Poly, _ Kalshi) string {
		return fmt.Sprintf("Polymarket compares Chainlink's 60-second averages of %s/USD at both ends of the window, Kalshi the 60-second averages of CF Benchmarks' real-time index.", strings.ToUpper(coinOf(p)))
	},
}

func windowOf(coin string, start, seconds int64) string {
	return fmt.Sprintf("%s|%d|%d", coin, start, seconds)
}

func coinOf(p Poly) string {
	if m := polyUpDown.FindStringSubmatch(p.Slug); m != nil {
		return asset(m[1])
	}
	return ""
}
