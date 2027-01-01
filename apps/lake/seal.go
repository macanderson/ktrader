// Kept shut: which rows go to `v1-sealed/` and the database `lake_sealed`, so that tests which
// run stay fair. Only the login `loader` reads there.
//
// The rule is the contract's ("Kept shut" in notes/platform/all-data/SPEC.md of
// macanderson/ktrader-data). A line opens by a pull request that names the result of its test,
// never by a date. A new or changed line moves what is loaded already: `sealVersion` is part of
// a file's version, and the loader converts a file again whose version is another one.
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
	"time"
)

type sealLine struct {
	series string
	// Rows received from here on are shut.
	from time.Time
	// What it is, in words.
	what string
}

func utc(year int, month time.Month, day, hour int) time.Time {
	return time.Date(year, month, day, hour, 0, 0, 0, time.UTC)
}

// The one place in the loader that names a Kalshi series, as `apps/tape/match/sealed.go` is for
// the tape. The package S4 of the spec writes the list that the whole lake goes by.
var sealLines = []sealLine{
	{"KXBTC15M", utc(2026, 12, 6, 0), "Bitcoin's 15-minute and 5-minute windows"},
	{"KXBTC5M", utc(2026, 12, 6, 0), "Bitcoin's 15-minute and 5-minute windows"},
	{"KXEURUSD15M", utc(2026, 12, 31, 21), "the five currencies' 15-minute windows"},
	{"KXUSDJPY15M", utc(2026, 12, 31, 21), "the five currencies' 15-minute windows"},
	{"KXGBPUSD15M", utc(2026, 12, 31, 21), "the five currencies' 15-minute windows"},
	{"KXUSDCAD15M", utc(2026, 12, 31, 21), "the five currencies' 15-minute windows"},
	{"KXAUDUSD15M", utc(2026, 12, 31, 21), "the five currencies' 15-minute windows"},
}

// A file can hold lines of the hour before its own by a few milliseconds, and never of a later
// hour than its folder's. So a line of the list counts for a file from one hour before.
func (l sealLine) touches(f rawFile) bool {
	return f.ns+uint64(time.Hour) >= uint64(l.from.UnixNano())
}

// sealVersion names the lines that can shut a row of this file. Another list gives another name.
func sealVersion(lines []sealLine, f rawFile) string {
	var said []string
	for _, line := range lines {
		if line.touches(f) {
			said = append(said, fmt.Sprintf("%s %d", line.series, line.from.UnixNano()))
		}
	}
	if len(said) == 0 {
		return "open"
	}
	sum := sha256.Sum256([]byte(strings.Join(said, "\n")))
	return hex.EncodeToString(sum[:4])
}

// shut is SQL over the columns `series` (a text) and `recv_ns`: 1 for a row that is kept shut.
func shut(lines []sealLine, series string) string {
	var list []string
	for _, line := range lines {
		list = append(list, fmt.Sprintf("(%s, toUInt64(%d))", text(line.series), line.from.UnixNano()))
	}
	if len(list) == 0 {
		return "0"
	}
	return fmt.Sprintf("arrayExists(line -> line.1 = (%s) AND recv_ns >= line.2, [%s])", series, strings.Join(list, ", "))
}

// sealedRow is SQL over the columns of a table: 1 for a row that goes to `v1-sealed/`.
//
// A table with a market in its columns: by the series of that market and the time of receipt.
// `notes`: by the market that the line names, when it names one. A line that nobody could read
// (`lake: unreadable`, `lake: unknown type`, `lake: inexact number`) and that names none is shut
// when its stream carries markets and a line of the list touches its file: such a line can be
// the half of a frame with a price. The recorder's own notes and Kalshi's answers to commands
// hold no price and stay open: a reader of books needs every `gap` and `connected`.
func sealedRow(lines []sealLine, t table, f rawFile) string {
	if t.name == "notes" {
		touched := false
		for _, line := range lines {
			touched = touched || line.touches(f)
		}
		market := "splitByChar('-', JSONExtractString(body, 'msg', 'market_ticker'))[1]"
		unread := "0"
		if touched && carriesMarkets(f.stream) {
			unread = "event IN ('lake: unreadable', 'lake: unknown type', 'lake: inexact number')"
		}
		return fmt.Sprintf("if(%s != '', %s, %s)", market, shut(lines, market), unread)
	}
	if len(t.series) == 0 {
		return "0"
	}
	var any []string
	for _, series := range t.series {
		any = append(any, shut(lines, series))
	}
	return strings.Join(any, " OR ")
}
