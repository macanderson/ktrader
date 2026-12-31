package match

import (
	"fmt"
	"regexp"
	"strings"
)

// Sports games: a league, a day, both teams and the kind of bet (who wins, a draw, a spread).
//
// Same: both venues settle on the official result. Totals are not paired: on the day this was written Kalshi
// listed none under a scope of their own, so their wording is unknown.
//
// The league is the only thing that needs a table: Kalshi names it in the event's `product_metadata.competition`,
// Polymarket in the first part of the slug. Without it, two teams with the same short names that play on the
// same day in two leagues (men's and women's college basketball do) would be mixed up. A league that is not
// in the table is left to the candidates. Cups are left out on purpose: their extra time is ruled differently.

// leagues maps Kalshi's competition to Polymarket's slug prefix. Each line was seen with at least two games that
// had the same day and the same short names on both venues, on 31 December 2026.
var leagues = map[string]string{
	"Pro Basketball (M)":        "nba",
	"Pro Football":              "nfl",
	"Pro Hockey":                "nhl",
	"NCAA Basketball (M)":       "cbb",
	"NCAA Basketball (W)":       "cwbb",
	"NCAA Football":             "cfb",
	"AHL":                       "ahl",
	"EPL":                       "epl",
	"EFL Championship":          "elc",
	"EFL League One":            "el1",
	"EFL League Two":            "el2",
	"English National League":   "enl",
	"Scottish Premiership":      "scop",
	"Serie A":                   "sea",
	"Serie C":                   "serc",
	"La Liga":                   "lal",
	"La Liga 2":                 "es2",
	"Israeli Premier League":    "isr",
	"UAE Pro League":            "uae1",
	"Saudi Pro League":          "spl",
	"United Rugby Championship": "ruurc",
	"Gallagher PREM Rugby":      "ruprem",
	"China CBA":                 "bkcba",
	"South Korea KBL":           "bkkbl",
	"Australia NBL":             "bknbl",
	"Finland Liiga":             "liiga",
	"SHL":                       "shl",
	"Germany DEL":               "dehl",
}

var polyLeagues = func() map[string]bool {
	set := map[string]bool{}
	for _, prefix := range leagues {
		set[prefix] = true
	}
	return set
}()

var (
	// kalshiShort reads the event's sub title "LEE vs EVE (Jan 1)".
	kalshiShort = regexp.MustCompile(`^(\S+) vs (\S+) \(`)
	// kalshiDay reads the day from the event ticker: "…-27JAN04NOREAS" and, with a time, "…-27JAN041600NOREAS".
	kalshiDay = regexp.MustCompile(`-(\d{2})([A-Z]{3})(\d{2})`)
	// kalshiSpread reads "Easton wins by over 4.5 points" and "Easton wins by more than 2.5 goals?".
	kalshiSpread = regexp.MustCompile(`^(?:Will the )?(.+?) wins? by (?:more than|over) [0-9.]+ \w+\??$`)
	// polyGame reads the market's slug "nba-nor-eas-2027-01-04" with what follows the day.
	polyGame = regexp.MustCompile(`^([a-z0-9]+)-([a-z0-9]+)-([a-z0-9]+)-(\d{4}-\d{2}-\d{2})(?:-(.+))?$`)
)

// fixture is a game as one venue names it.
type fixture struct {
	league string
	date   string
	names  [2]string
	shorts [2]string
}

// kalshiBet is what YES on a Kalshi market says about a fixture.
type kalshiBet struct {
	fixture
	spread bool
	// team is 0 or 1, or -1 for the draw.
	team int
	// line is the spread in hundredths: the team wins by more than this.
	line int64
}

func readKalshiBet(k Kalshi) (kalshiBet, bool) {
	var bet kalshiBet
	league, known := leagues[k.Competition]
	short := kalshiShort.FindStringSubmatch(k.EventSubTitle)
	when := kalshiDay.FindStringSubmatch(k.EventTicker)
	if !known || short == nil || when == nil || (k.Scope != "Game" && k.Scope != "Spread") {
		return bet, false
	}
	date, ok := day(when[2], when[3], when[1])
	title, _, _ := strings.Cut(k.EventTitle, ":")
	first, second, split := strings.Cut(title, " vs ")
	if !ok || !split {
		return bet, false
	}
	bet.fixture = fixture{league: league, date: date, names: [2]string{strings.TrimSpace(first), strings.TrimSpace(second)}, shorts: [2]string{short[1], short[2]}}
	bet.spread = k.Scope == "Spread"

	name := k.YesSubTitle
	if bet.spread {
		m := kalshiSpread.FindStringSubmatch(k.Title)
		line, hasLine := hundredths(k.Floor)
		if m == nil || !hasLine || k.StrikeType != "greater" {
			return bet, false
		}
		name, bet.line = m[1], line
	} else if name == "Tie" {
		bet.team = -1
		return bet, true
	}
	switch name {
	case bet.names[0]:
		bet.team = 0
	case bet.names[1]:
		bet.team = 1
	default:
		return bet, false
	}
	return bet, true
}

// polyBet is a Polymarket market about a fixture. rest is what the slug says after the day.
type polyBet struct {
	fixture
	rest string
}

func readPolyBet(p Poly) (polyBet, bool) {
	var bet polyBet
	m := polyGame.FindStringSubmatch(p.Slug)
	if m == nil || !polyLeagues[m[1]] || (p.SportsType != "moneyline" && p.SportsType != "spreads") || len(p.Outcomes) != 2 || len(p.Assets) != 2 {
		return bet, false
	}
	title, _, _ := strings.Cut(p.EventTitle, " - ")
	first, second, split := strings.Cut(title, " vs. ")
	if !split {
		return bet, false
	}
	bet.fixture = fixture{league: m[1], date: m[4], names: [2]string{strings.TrimSpace(first), strings.TrimSpace(second)}, shorts: [2]string{m[2], m[3]}}
	bet.rest = m[5]
	return bet, true
}

var game = rule{
	family: "game",
	kind:   Same,
	kalshi: func(k Kalshi) (string, bool) {
		bet, ok := readKalshiBet(k)
		return bet.league + "|" + bet.date, ok
	},
	poly: func(p Poly) (string, bool) {
		bet, ok := readPolyBet(p)
		return bet.league + "|" + bet.date, ok
	},
	pair: func(p Poly, k Kalshi) ([]side, string) {
		theirs, _ := readPolyBet(p)
		ours, _ := readKalshiBet(k)
		// onKalshi[i] is Kalshi's number of Polymarket's team i.
		onKalshi, ok := sameFixture(theirs.fixture, ours.fixture)
		if !ok {
			return nil, ""
		}
		game := fmt.Sprintf("%s %s, %s vs %s", ours.league, ours.date, ours.names[0], ours.names[1])
		teamOf := func(outcome string) int {
			for i, name := range theirs.names {
				if name == outcome {
					return onKalshi[i]
				}
			}
			return -2
		}

		if p.SportsType == "spreads" {
			line, hasLine := hundredths(p.Line)
			// Only a half point leaves no push, so only then is the other team's token the same as NO.
			if !ours.spread || !hasLine || line >= 0 || line%100 == 0 || -line != ours.line || teamOf(p.Outcomes[0]) != ours.team {
				return nil, ""
			}
			return []side{{outcome: 0, yes: true}, {outcome: 1, yes: false}}, fmt.Sprintf("%s: %s wins by more than %s", game, ours.names[ours.team], strings.TrimPrefix(p.Line, "-"))
		}
		if ours.spread {
			return nil, ""
		}
		switch {
		case theirs.rest == "draw":
			if ours.team == -1 && binary(p) {
				return yesNo, game + ": a draw"
			}
		case theirs.rest == "":
			// One market with a token for each team. The other team's token is not NO: a game can end level.
			for i, outcome := range p.Outcomes {
				if ours.team >= 0 && teamOf(outcome) == ours.team {
					return []side{{outcome: i, yes: true}}, fmt.Sprintf("%s: %s wins", game, ours.names[ours.team])
				}
			}
		default:
			for i, short := range theirs.shorts {
				if theirs.rest == short && ours.team == onKalshi[i] && binary(p) {
					return yesNo, fmt.Sprintf("%s: %s wins", game, ours.names[ours.team])
				}
			}
		}
		return nil, ""
	},
	differs: func(Poly, Kalshi) string {
		return "A game that is postponed, called off or ends level where no draw is offered is settled by each venue's own rule."
	},
}

// sameFixture says which of b's teams each of a's teams is. Both teams have to fit, in exactly one order.
func sameFixture(a, b fixture) (bOf [2]int, ok bool) {
	if a.league != b.league || a.date != b.date {
		return bOf, false
	}
	same := func(i, j int) bool {
		return strings.EqualFold(a.shorts[i], b.shorts[j]) || sameName(a.names[i], b.names[j])
	}
	straight := same(0, 0) && same(1, 1)
	crossed := same(0, 1) && same(1, 0)
	if straight == crossed {
		return bOf, false
	}
	if crossed {
		return [2]int{1, 0}, true
	}
	return [2]int{0, 1}, true
}

// sameName holds when every word of the shorter name is in the longer one: "Harbour Town" and "Harbour Town FC".
// A single short word like "LA" is not enough.
func sameName(a, b string) bool {
	short, long := words(a), words(b)
	if len(short) > len(long) {
		short, long = long, short
	}
	if len(strings.Join(short, "")) < 4 {
		return false
	}
	in := map[string]bool{}
	for _, w := range long {
		in[w] = true
	}
	for _, w := range short {
		if !in[w] {
			return false
		}
	}
	return true
}
