package match

import (
	"fmt"
	"regexp"
	"strings"
)

// Daily temperature: a city, a day, the highest or the lowest, and a range of whole degrees Fahrenheit.
//
// Near, not same. Polymarket reads an airport's hourly reports (LaGuardia for New York), Kalshi the climate
// report of the city's own station (Central Park), so the two can end a degree apart.

// kalshiTemp reads "Will the maximum temperature be >49° on Jan 1, 2027?".
var kalshiTemp = regexp.MustCompile(`^Will the (maximum|minimum) temperature be .+ on ([A-Za-z]{3})[a-z]* (\d{1,2}), (\d{4})\?$`)

// polyTemp reads "Will the highest temperature in New York City be between 48°F and 49°F on January 1?",
// "... be 35°F or below on ..." and "... be 51°F or higher on ...".
var polyTemp = regexp.MustCompile(`^Will the (highest|lowest) temperature in (.+?) be (?:between (-?\d+)°F and (-?\d+)°F|(-?\d+)°F or below|(-?\d+)°F or higher) on [A-Za-z]+ \d{1,2}\?$`)

// polyTempDay reads the day from the slug "highest-temperature-in-nyc-on-december-31-2026-35forbelow".
var polyTempDay = regexp.MustCompile(`-on-([a-z]+)-(\d{1,2})-(\d{4})(?:-|$)`)

// cities maps a venue's short name for a city to the long one.
var cities = map[string]string{"nyc": "new york city", "new york": "new york city", "la": "los angeles", "dc": "washington dc", "washington d c": "washington dc"}

// degrees is a range of whole degrees, both ends counted. An open end is nil.
type degrees struct{ low, high *int64 }

func (d degrees) String() string {
	switch {
	case d.low == nil && d.high != nil:
		return fmt.Sprintf("%d or below", *d.high)
	case d.low != nil && d.high == nil:
		return fmt.Sprintf("%d or above", *d.low)
	case d.low != nil && d.high != nil:
		return fmt.Sprintf("%d to %d", *d.low, *d.high)
	}
	return "any"
}

var temp = rule{
	family: "temp",
	kind:   Near,
	kalshi: func(k Kalshi) (string, bool) {
		m := kalshiTemp.FindStringSubmatch(k.Title)
		if m == nil || k.City == "" {
			return "", false
		}
		date, ok := day(m[2], m[3], m[4])
		if _, known := kalshiDegrees(k); !ok || !known {
			return "", false
		}
		which := "highest"
		if m[1] == "minimum" {
			which = "lowest"
		}
		return which + "|" + city(k.City) + "|" + date, true
	},
	poly: func(p Poly) (string, bool) {
		m := polyTemp.FindStringSubmatch(p.Question)
		d := polyTempDay.FindStringSubmatch(p.Slug)
		if m == nil || d == nil || !binary(p) {
			return "", false
		}
		date, ok := day(d[1], d[2], d[3])
		if !ok {
			return "", false
		}
		return m[1] + "|" + city(m[2]) + "|" + date, true
	},
	pair: func(p Poly, k Kalshi) ([]side, string) {
		m := polyTemp.FindStringSubmatch(p.Question)
		want := degrees{}
		switch {
		case m[3] != "":
			want.low, want.high = whole(m[3]), whole(m[4])
		case m[5] != "":
			want.high = whole(m[5])
		default:
			want.low = whole(m[6])
		}
		have, _ := kalshiDegrees(k)
		if !sameEnd(want.low, have.low) || !sameEnd(want.high, have.high) {
			return nil, ""
		}
		return yesNo, fmt.Sprintf("%s temperature in %s, %s°F", m[1], city(m[2]), want)
	},
	differs: func(Poly, Kalshi) string {
		return "Polymarket reads the hourly reports of an airport's station, Kalshi the city's climate report of the day, often of another station, so the two can end a degree apart."
	},
}

// kalshiDegrees is the range in which YES wins. Kalshi's `greater 49` is 50 or above, `less 54` is 53 or below,
// and `between 54 and 55` counts both ends.
func kalshiDegrees(k Kalshi) (degrees, bool) {
	floor, ceiling := whole(k.Floor), whole(k.Cap)
	switch k.StrikeType {
	case "greater":
		if floor != nil {
			low := *floor + 1
			return degrees{low: &low}, true
		}
	case "less":
		if ceiling != nil {
			high := *ceiling - 1
			return degrees{high: &high}, true
		}
	case "between":
		if floor != nil && ceiling != nil {
			return degrees{low: floor, high: ceiling}, true
		}
	}
	return degrees{}, false
}

// whole reads a whole number, or nil.
func whole(text string) *int64 {
	n, ok := hundredths(text)
	if !ok || n%100 != 0 {
		return nil
	}
	n /= 100
	return &n
}

func sameEnd(a, b *int64) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func city(name string) string {
	name = strings.Join(words(name), " ")
	if long, ok := cities[name]; ok {
		return long
	}
	return name
}
