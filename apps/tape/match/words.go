package match

import (
	"strconv"
	"strings"
	"time"
	"unicode"
)

// words splits a text into its lower-case words. Letters and digits make a word, an apostrophe is dropped.
func words(text string) []string {
	var out []string
	var b strings.Builder
	flush := func() {
		if b.Len() > 0 {
			out = append(out, b.String())
			b.Reset()
		}
	}
	for _, r := range strings.ToLower(text) {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			b.WriteRune(r)
		case r == '\'' || r == '’':
		default:
			flush()
		}
	}
	flush()
	return out
}

// hundredths reads a decimal like "20,999.99" or "-4.5" as a count of hundredths. Prices of strikes and
// lines are compared exactly, never as floating point.
func hundredths(text string) (int64, bool) {
	text = strings.ReplaceAll(strings.TrimSpace(text), ",", "")
	if text == "" {
		return 0, false
	}
	negative := strings.HasPrefix(text, "-")
	text = strings.TrimPrefix(strings.TrimPrefix(text, "-"), "+")
	whole, part, _ := strings.Cut(text, ".")
	if whole == "" && part == "" {
		return 0, false
	}
	if len(part) > 2 {
		if strings.Trim(part[2:], "0") != "" {
			return 0, false
		}
		part = part[:2]
	}
	part += strings.Repeat("0", 2-len(part))
	if whole == "" {
		whole = "0"
	}
	w, err := strconv.ParseInt(whole, 10, 64)
	if err != nil || w > 1<<50 {
		return 0, false
	}
	f, err := strconv.ParseInt(part, 10, 64)
	if err != nil {
		return 0, false
	}
	n := w*100 + f
	if negative {
		n = -n
	}
	return n, true
}

// assets maps the names both venues use for a coin to one word.
var assets = map[string]string{
	"bitcoin": "btc", "btc": "btc",
	"ethereum": "eth", "eth": "eth", "ether": "eth",
	"solana": "sol", "sol": "sol",
	"xrp": "xrp", "ripple": "xrp",
	"dogecoin": "doge", "doge": "doge",
	"hyperliquid": "hype", "hype": "hype",
	"bnb":   "bnb",
	"zcash": "zec", "zec": "zec",
	"near": "near",
}

// asset is the one word for a coin, or the name in lower case when the table has none.
func asset(name string) string {
	name = strings.ToLower(strings.TrimSpace(name))
	if short, ok := assets[name]; ok {
		return short
	}
	return name
}

var months = map[string]time.Month{
	"jan": time.January, "feb": time.February, "mar": time.March, "apr": time.April,
	"may": time.May, "jun": time.June, "jul": time.July, "aug": time.August,
	"sep": time.September, "oct": time.October, "nov": time.November, "dec": time.December,
}

// day reads a day from a month's name or its first three letters, a day of the month and a year, as "2027-01-04".
func day(month, dayOfMonth, year string) (string, bool) {
	month = strings.ToLower(month)
	if len(month) < 3 {
		return "", false
	}
	m, ok := months[month[:3]]
	if !ok {
		return "", false
	}
	d, err := strconv.Atoi(dayOfMonth)
	if err != nil || d < 1 || d > 31 {
		return "", false
	}
	y, err := strconv.Atoi(year)
	if err != nil {
		return "", false
	}
	if y < 100 {
		y += 2000
	}
	date := time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
	if date.Day() != d {
		return "", false
	}
	return date.Format("2006-01-02"), true
}
