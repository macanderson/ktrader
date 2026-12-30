// What a connected recorder can still fail at. report.go adds it to the health page, and
// terraform/live/platform/tape-heartbeat.sh tells CloudWatch what the page says.
package main

import (
	"fmt"
	"strings"
	"time"
)

const (
	// A new process gets this long to connect, list the markets and subscribe.
	settling = 5 * time.Minute
	// These streams never rest this long while Kalshi trades.
	longestQuiet = 3 * time.Minute
	// The share of the listed markets that must have a book, in percent.
	leastBooks = 90
	// Kalshi takes this many markets on one connection. It turns down every one after that.
	mostBooks = 500_000
)

// stalls is what stops a recording although every line is connected. It passes by itself or
// by a repair, so it takes the sign of life away.
func stalls(now, started time.Time, h health) (problems []string) {
	if now.Sub(started) < settling {
		return nil
	}
	for _, l := range h.Lines {
		if onPerps(l.Name) {
			continue
		}
		busy := l.Name == "trades" || l.Name == "ticker" || strings.HasPrefix(l.Name, "books-")
		// A refused stream is silent for good. `refusals` names it.
		if quiet := time.Duration(l.QuietMs) * time.Millisecond; busy && !l.ChannelRefused && quiet > longestQuiet {
			problems = append(problems, fmt.Sprintf("%s has had nothing for %s", l.Name, quiet.Round(time.Second)))
		}
	}
	switch {
	case h.Wanted == 0:
		problems = append(problems, "no market is listed")
	case (h.Markets+h.Refused)*100 < h.Wanted*leastBooks:
		problems = append(problems, fmt.Sprintf("only %d of %d markets have a book", h.Markets, h.Wanted))
	}
	return problems
}

// onPerps is true for the lines to the perpetual futures. Kalshi lets members in one by one and
// closes that exchange by itself, so their trouble goes to `refusals`: it must not look as if
// the whole recorder had stopped.
func onPerps(name string) bool { return strings.HasPrefix(name, "perps") }

// refusals is what Kalshi does not give this key. Waiting does not help, so it has an alarm
// of its own: it must not hide a later stop. A connection that is nearly full comes before that.
func refusals(h health) (missing []string) {
	for _, l := range h.Lines {
		if quiet := time.Duration(l.QuietMs) * time.Millisecond; onPerps(l.Name) && quiet > longestQuiet {
			missing = append(missing, fmt.Sprintf("%s has had nothing for %s", l.Name, quiet.Round(time.Second)))
		}
		if l.ChannelRefused {
			missing = append(missing, l.Name+" was refused by Kalshi")
		}
	}
	for _, l := range h.Lines {
		if l.Want*10 > mostBooks*9 {
			missing = append(missing, fmt.Sprintf("%s is nearly full with %d markets: raise TAPE_BOOK_CONNECTIONS", l.Name, l.Want))
		}
	}
	// A market that just ended is refused now and then. Many at once are not that.
	if h.Refused*100 > h.Wanted*(100-leastBooks) {
		missing = append(missing, fmt.Sprintf("Kalshi refuses %d of %d markets", h.Refused, h.Wanted))
	}
	return missing
}
