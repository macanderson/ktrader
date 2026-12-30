// How long to wait before Kalshi is asked again. The time and the random part are
// arguments, so tests drive it directly.
package main

import "time"

// The longest wait between two tries, before its random part.
const longestWait = 30 * time.Second

// waitAfter is the wait after `failures` in a row: `first`, doubled with each one, up to
// longestWait. `part`, from 0 to 1, adds up to as much again, so that lines that failed
// together do not come back together.
func waitAfter(failures int, first time.Duration, part float64) time.Duration {
	wait := first
	for i := 1; i < failures && wait < longestWait; i++ {
		wait = min(2*wait, longestWait)
	}
	return wait + time.Duration(part*float64(wait))
}

// patience is the wait that Kalshi's refusals ask of every command of one connection.
type patience struct {
	// In a row.
	refusals int
	until    time.Time
}

// refused makes the wait longer and says how long it is. A refusal that comes during the
// wait is about a command from before it, and changes nothing.
func (p *patience) refused(now time.Time, first time.Duration, part float64) time.Duration {
	if !now.Before(p.until) {
		p.refusals++
		p.until = now.Add(waitAfter(p.refusals, first, part))
	}
	return p.left(now)
}

// accepted ends the row of refusals. A wait that has begun is still waited out.
func (p *patience) accepted() { p.refusals = 0 }

// left is zero or less when the next command may go out.
func (p *patience) left(now time.Time) time.Duration { return p.until.Sub(now) }
