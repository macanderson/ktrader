package main

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestAWalkForCandlesAloneNeedsItsDays(t *testing.T) {
	good := map[string]string{
		"PAST_FOLDER": "/made-up", "PAST_DIR": "/made-up", "PAST_ONLY_CANDLES": "yes",
		"PAST_FROM": "2026-11-01", "PAST_TO": "2026-12-01",
	}
	read := func(change map[string]string) (settings, error) {
		return readSettings(func(name string) string {
			if value, changed := change[name]; changed {
				return value
			}
			return good[name]
		})
	}
	if s, err := read(nil); err != nil || !s.onlyCandles {
		t.Errorf("%+v, %v", s, err)
	}
	if s, err := read(map[string]string{"PAST_ONLY_CANDLES": ""}); err != nil || s.onlyCandles {
		t.Errorf("without the setting: %+v, %v", s, err)
	}
	for _, change := range []map[string]string{
		{"PAST_TO": ""}, {"PAST_FROM": "", "PAST_TO": ""}, {"PAST_CANDLE_DAYS": "0"}, {"PAST_ONLY_CANDLES": "true"},
	} {
		if _, err := read(change); err == nil || !strings.Contains(err.Error(), "PAST_ONLY_CANDLES") {
			t.Errorf("%v: %v", change, err)
		}
	}
}

func TestTheMarketsToLeaveOutAreAList(t *testing.T) {
	for given, want := range map[string][]string{"": nil, "KXMADEUP": {"KXMADEUP"}, " KXMADEUP-, ,KXOTHER": {"KXMADEUP-", "KXOTHER"}} {
		s, err := readSettings(func(name string) string {
			return map[string]string{"PAST_FOLDER": "/made-up", "PAST_DIR": "/made-up", "PAST_CANDLE_LEAVE_OUT": given}[name]
		})
		if err != nil || !slices.Equal(s.leaveOut, want) {
			t.Errorf("%q: %q, %v", given, s.leaveOut, err)
		}
	}
}

func TestAnAnswerRenewsTheTimeOfTheFileOnceAMinute(t *testing.T) {
	path := filepath.Join(t.TempDir(), "walk", "answered")
	answered := touchEachMinute(path)
	answered()
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	answered()
	if info, err := os.Stat(path); err != nil || !info.ModTime().Equal(old) {
		t.Errorf("the second answer of a minute wrote again: %v", err)
	}
	// A new start of the program.
	touchEachMinute(path)()
	if info, err := os.Stat(path); err != nil || time.Since(info.ModTime()) > time.Minute {
		t.Errorf("the file is still old: %v", err)
	}
}
