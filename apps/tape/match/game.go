package match

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"sync"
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

// teams are the names of every team that each venue lists in a league, on whatever day, each once.
type teams struct {
	poly, kalshi map[string][]string
}

// teamsOf reads the teams of every game that the game rule knows as its own.
func teamsOf(polys []Poly, kalshis []Kalshi) teams {
	all := teams{poly: map[string][]string{}, kalshi: map[string][]string{}}
	seen := map[string]bool{}
	add := func(venue string, into map[string][]string, f fixture) {
		for _, name := range f.names {
			key := venue + "|" + f.league + "|" + strings.Join(words(name), " ")
			if !seen[key] {
				seen[key] = true
				into[f.league] = append(into[f.league], name)
			}
		}
	}
	for _, p := range polys {
		if bet, ok := readPolyBet(p); ok {
			add("poly", all.poly, bet.fixture)
		}
	}
	for _, k := range kalshis {
		if bet, ok := readKalshiBet(k); ok {
			add("kalshi", all.kalshi, bet.fixture)
		}
	}
	return all
}

// gameRule is the rule for games among these teams.
func gameRule(all teams) rule {
	game := gameFamily
	game.pair = func(p Poly, k Kalshi) ([]side, string) { return pairGame(p, k, all) }
	return game
}

// gameFamily is the game rule without its `pair`, which gameRule adds.
var gameFamily = rule{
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
	differs: func(Poly, Kalshi) string {
		return "A game that is postponed, called off or ends level where no draw is offered is settled by each venue's own rule."
	},
}

// pairGame says which tokens of a Polymarket market equal which side of a Kalshi market about the same game.
func pairGame(p Poly, k Kalshi, all teams) ([]side, string) {
	theirs, _ := readPolyBet(p)
	ours, _ := readKalshiBet(k)
	// onKalshi[i] is Kalshi's number of Polymarket's team i.
	onKalshi, ok := sameFixture(theirs.fixture, ours.fixture, all.poly[theirs.league], all.kalshi[ours.league])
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
}

// sameFixture says which of b's teams each of a's teams is. Both teams have to fit, in exactly one order.
// A team fits by the same short name, or by a name that has no rival: aTeams and bTeams are all the teams that
// a's and b's venue list in the league.
func sameFixture(a, b fixture, aTeams, bTeams []string) (bOf [2]int, ok bool) {
	if a.league != b.league || a.date != b.date {
		return bOf, false
	}
	same := func(i, j int) bool {
		if strings.EqualFold(a.shorts[i], b.shorts[j]) {
			return true
		}
		return sameName(a.names[i], b.names[j]) && noRival(a.names[i], b.names[j], bTeams, aTeams) && noRival(b.names[j], a.names[i], aTeams, bTeams)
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

// otherSchool are words that make another team of a team's name: "Northfield State" is not "Northfield".
// A nickname has none of them, so a longer name that adds one is another team. "City" and "United" are not in
// it, nor is "College": one venue writes "Easton" for the other's "Easton City FC" and "Easton College Owls".
// No list knows every such word: what this one misses is noRival's to find. What it costs: a team that one
// venue writes without its "State" ("McNeese" for "McNeese State Cowboys") is paired only by the same short name.
var otherSchool = map[string]bool{
	"state": true, "st": true, "tech": true, "am": true,
	"north": true, "south": true, "east": true, "west": true, "northeast": true, "southeast": true, "southwest": true,
	"northeastern": true, "southeastern": true, "southwestern": true,
	"central": true, "northern": true, "southern": true, "eastern": true, "western": true, "international": true,
	"atlantic": true, "pacific": true, "coast": true, "valley": true, "poly": true, "christian": true, "baptist": true,
	"methodist": true, "wesleyan": true, "upstate": true,
}

// sameName holds when every word of the shorter name is in the longer one, and the longer one adds no word of
// otherSchool: "Harbour Town" and "Harbour Town FC", "Northfield" and "Northfield Owls", not "Northfield State Bears".
// A single short word like "LA" is not enough.
func sameName(a, b string) bool {
	short, long := teamWords(a), teamWords(b)
	if len(short) > len(long) {
		short, long = long, short
	}
	if len(strings.Join(short, "")) < 4 {
		return false
	}
	missing := map[string]bool{}
	for _, w := range short {
		missing[w] = true
	}
	shared := map[string]bool{}
	for _, w := range long {
		switch {
		case missing[w]:
			delete(missing, w)
			shared[w] = true
		case otherSchool[w] && !shared[w]:
			return false
		}
	}
	return len(missing) == 0
}

// teamWords are the words of a team's name. "A&M" is one word, so that otherSchool can name it.
// Each name is split once: a run compares the few thousand names of a list with each other millions of times, and
// splitting took half of its time. Nobody may change the slice.
func teamWords(name string) []string {
	if known, ok := splitNames.Load(name); ok {
		return known.([]string)
	}
	split := words(strings.NewReplacer("A&M", "AM", "a&m", "am").Replace(name))
	splitNames.Store(name, split)
	return split
}

var splitNames sync.Map

// fit says how well two names fit: 0 for not at all (sameName). More shared words fit better, and of two fits
// with as many words the one in which the shorter name leads the longer: a school and then its nickname.
// So "Northfield" fits "Northfield Owls" better than "Port Northfield Gulls".
func fit(a, b string) int {
	if !sameName(a, b) {
		return 0
	}
	short, long := teamWords(a), teamWords(b)
	if len(short) > len(long) {
		short, long = long, short
	}
	n := 2 * len(short)
	if slices.Equal(short, long[:len(short)]) {
		n++
	}
	return n
}

// noRival reports that `name` of one venue is `to` of the other and nobody else there. A rival is a team among
// `others`, the teams of `to`'s venue, that fits `name` at least as well as `to` does and has no better fit of
// its own among `mine`, the teams of `name`'s venue. With a rival, which of the two `name` is would be a guess,
// and a guess is worse than no row.
//
// Not a rival: the same team written twice ("Northfield Owls" and "Northfield Owls (W)"), and a team that
// `mine` names more exactly: "Northfield-Marlow Hawks" is no rival for "Northfield" when `mine` has "Northfield-Marlow".
func noRival(name, to string, others, mine []string) bool {
	have := fit(name, to)
	for _, other := range others {
		f := fit(name, other)
		if f == 0 || f < have || (f == have && sameName(other, to)) {
			continue
		}
		best := 0
		for _, m := range mine {
			best = max(best, fit(m, other))
		}
		if f >= best {
			return false
		}
	}
	return true
}
