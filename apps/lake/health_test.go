package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

// healthOf runs `lake health` as the server's sign of life does, and reads what it prints.
func healthOf(t *testing.T) (code int, report map[string]any) {
	t.Helper()
	var out bytes.Buffer
	code, _ = exit(context.Background(), command(context.Background(), []string{"health"}, &out))
	if strings.Count(out.String(), "\n") != 1 {
		t.Fatalf("`lake health` prints one line, and printed %q", out.String())
	}
	if err := json.Unmarshal(out.Bytes(), &report); err != nil {
		t.Fatalf("`lake health` prints one JSON object, and printed %q", out.String())
	}
	for _, name := range []string{"behindMinutes", "unknownFields"} {
		if _, isNumber := report[name].(float64); !isNumber {
			t.Fatalf("`lake health` gives %s as a number, and printed %q", name, out.String())
		}
	}
	return code, report
}

func TestHealth(t *testing.T) {
	w := newWorld(t)
	w.settingsOf(t)
	// A server without any table, and a program that never asked a bucket for anything.
	if code, report := healthOf(t); code != 0 || report["ok"] != true || report["behindMinutes"] != 0.0 || report["unknownFields"] != 0.0 {
		t.Errorf("on a disk without any table `lake health` ended with %d and said %v", code, report)
	}
	if asked := w.s3.requests(); asked != 0 {
		t.Errorf("`lake health` asked S3 %d times", asked)
	}

	w.first()
	w.load()
	var report healthReport
	report.read(context.Background(), w.boss(), w.clock.Add(3*time.Minute))
	unknown := w.number("SELECT sum(unknown_fields) FROM lake.loaded")
	if len(report.Problems) != 0 || report.BehindMinutes != 3 || report.UnknownFields != unknown || unknown == 0 {
		t.Errorf("three minutes after a round that loaded all: %+v, wanted 3 minutes behind and %d unknown fields", report, unknown)
	}

	// A file that cannot be read: the loader goes on with the rest and says so after three rounds.
	bad := w.putAs("a", "trades", 30, ".tsv.zst", []byte("this is no zstd stream"))
	good := w.put("a", "ticker", 30, madeUp(t, "ticker", 30, 0))
	l := w.loader()
	if err := l.start(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	for round := 1; round <= patience; round++ {
		_, failures, err := l.pass(context.Background(), scope{day: w.set.since, hour: -1})
		if err != nil || failures != 1 {
			t.Fatalf("round %d: %d streams and hours failed, wanted 1: %v", round, failures, err)
		}
		if err := l.report(context.Background()); err != nil {
			t.Fatal(explain(err))
		}
		report = healthReport{}
		report.read(context.Background(), w.boss(), w.clock)
		if (len(report.Problems) > 0) != (round == patience) {
			t.Errorf("after round %d of a file that fails: problems %q", round, report.Problems)
		}
	}
	if len(report.Problems) != 1 || !strings.Contains(report.Problems[0], "2030-01-01 00 trades failed 3 rounds in a row") {
		t.Errorf("the problem was to name the stream and hour: %q", report.Problems)
	}
	if n := w.rowsOf("")[good.key]; n == 0 {
		t.Error("a file of another stream was not loaded beside the one that fails")
	}
	if _, loaded := w.rowsOf("")[bad.key]; loaded {
		t.Error("the file that cannot be read has rows")
	}
	if code, said := healthOf(t); code != 1 || said["ok"] != false {
		t.Errorf("`lake health` ended with %d and said %v, wanted 1 and not ok", code, said)
	}

	// The file is put right: the problem goes.
	w.put("a", "trades", 30, madeUp(t, "trades", 30, 0))
	if _, failures, err := l.pass(context.Background(), scope{day: w.set.since, hour: -1}); err != nil || failures != 0 {
		t.Fatalf("%d streams and hours failed after the file was put right: %v", failures, err)
	}
	if err := l.report(context.Background()); err != nil {
		t.Fatal(explain(err))
	}
	if code, said := healthOf(t); code != 0 || said["ok"] != true {
		t.Errorf("`lake health` ended with %d and said %v, wanted 0 and ok", code, said)
	}

	// A loader that stands still falls behind by the clock.
	report = healthReport{}
	report.read(context.Background(), w.boss(), w.clock.Add(2*time.Hour))
	if report.BehindMinutes != 120 {
		t.Errorf("two hours after the last round: %v minutes behind, wanted 120", report.BehindMinutes)
	}

	// A setting that is missing is named, and ClickHouse that is away too.
	t.Setenv("CLICKHOUSE_URL", "http://127.0.0.1:1")
	if code, said := healthOf(t); code != 1 || !strings.Contains(said["problems"].([]any)[0].(string), "ClickHouse does not answer") {
		t.Errorf("without ClickHouse `lake health` ended with %d and said %v", code, said)
	}
	t.Setenv("LAKE_BUCKET", "")
	if code, said := healthOf(t); code != 1 || !strings.Contains(said["problems"].([]any)[0].(string), "LAKE_BUCKET") {
		t.Errorf("without a setting `lake health` ended with %d and said %v", code, said)
	}
}

// What ClickHouse says when it stops at a row can hold the row. The program never passes it on.
func TestARefusalNamesNoRow(t *testing.T) {
	w := newWorld(t)
	err := w.boss().run(context.Background(), "SELECT throwIf(1, 'a price of a market that is kept shut: 0.4200')")
	var no *refused
	if !errors.As(err, &no) || !strings.Contains(no.text, "0.4200") {
		t.Fatalf("ClickHouse was to refuse and to say the text: %v", err)
	}
	if strings.Contains(err.Error(), "0.4200") || !strings.Contains(err.Error(), "FUNCTION_THROW_IF_VALUE_IS_NON_ZERO") || !strings.Contains(err.Error(), "query id test-") {
		t.Errorf("the error that the program prints: %q", err.Error())
	}
}
