package match

import "strings"

// Kept shut: Kalshi series whose numbers a plan keeps unseen until its test has run. Recording them is right,
// and so is a row for their twin: a row holds names and times. But Kalshi writes the level that a short window
// has to beat into the event's title, so the words of such a market are numbers too. They go to nobody: not
// into the sample for the second agent, not to a judge, not into `waiting.jsonl`, and their volume is in no sum.
//
// This is the one place in `match` that names a Kalshi series. A line is taken out by the pull request that
// names the result of its test, never by a date.
var sealedSeries = map[string]bool{
	// Bitcoin's 15-minute and 5-minute windows.
	"KXBTC15M": true, "KXBTC5M": true,
	// The five currencies' 15-minute windows.
	"KXEURUSD15M": true, "KXUSDJPY15M": true, "KXGBPUSD15M": true, "KXUSDCAD15M": true, "KXAUDUSD15M": true,
}

// Sealed reports whether a Kalshi market belongs to a series that is kept shut. The series is the ticker up to
// its first hyphen.
func Sealed(ticker string) bool {
	series, _, _ := strings.Cut(ticker, "-")
	return sealedSeries[series]
}

// SealedSeries counts the series that are kept shut, for a summary that says what it left out.
func SealedSeries() int { return len(sealedSeries) }
