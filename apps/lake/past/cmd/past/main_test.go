package main

import (
	"strings"
	"testing"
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
