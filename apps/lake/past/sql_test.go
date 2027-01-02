// The files `past_*.sql` of ../sql and the questions of `sql/`, run by a real ClickHouse on made-up lines. It needs the `clickhouse`
// program: in PATH, or named by CLICKHOUSE, as the tests of apps/lake/reference do. CI installs it.
package past

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

type row map[string]any

func clickhouse(t *testing.T) string {
	t.Helper()
	path := os.Getenv("CLICKHOUSE")
	if path == "" {
		path, _ = exec.LookPath("clickhouse")
	}
	if path == "" && os.Getenv("CI") != "" {
		t.Fatal("ClickHouse is missing. Install it and put it in PATH, or name the program in CLICKHOUSE: the SQL of this folder is only proven by running it")
	}
	if path == "" {
		t.Skip("no clickhouse in PATH and none named in CLICKHOUSE: the SQL was not run. CI runs it")
	}
	return path
}

// ask runs statements and gives the rows of the last one. Each call has a storage of its own:
// without `--path` all runs of `clickhouse local` on a machine share one.
func ask(t *testing.T, statements ...string) []row {
	t.Helper()
	script := strings.Join(statements, ";\n") + "\nFORMAT JSONEachRow SETTINGS output_format_json_quote_64bit_integers = 0, output_format_json_quote_decimals = 1"
	command := exec.Command(clickhouse(t), "local", "--path", t.TempDir(), "--multiquery", "--query", script)
	// Nothing of the caller's environment is needed, and it may hold keys.
	command.Env = []string{"HOME=" + t.TempDir(), "TZ=UTC"}
	var problems bytes.Buffer
	command.Stderr = &problems
	out, err := command.Output()
	if err != nil {
		t.Fatalf("clickhouse: %v\n%s", err, problems.String())
	}
	var rows []row
	decoder := json.NewDecoder(bytes.NewReader(out))
	decoder.UseNumber()
	for decoder.More() {
		var one row
		if err := decoder.Decode(&one); err != nil {
			t.Fatalf("clickhouse answered no JSON: %v\n%s", err, out)
		}
		rows = append(rows, one)
	}
	return rows
}

func sqlOf(t *testing.T, name string) string {
	t.Helper()
	// The tables lie beside those of the tape, where the loader takes them from. A question is this folder's.
	data, err := os.ReadFile(filepath.Join("..", "sql", name+".sql"))
	if os.IsNotExist(err) {
		data, err = os.ReadFile(filepath.Join("sql", name+".sql"))
	}
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// frames are the statements that every other file `past_*.sql` needs first: `raw_lines` over one
// file of lines, with the key that it would have in the bucket, and the view `past_frames`.
func frames(t *testing.T, path, stream string) (string, []string) {
	t.Helper()
	whole, err := filepath.Abs(path)
	if err != nil {
		t.Fatal(err)
	}
	key := "rest/v1/date=2026-11-03/hour=10/stream=" + stream + "/1793700000000000000.tsv.zst"
	return key, []string{
		fmt.Sprintf("CREATE VIEW raw_lines AS SELECT '%s' AS src_key, toUInt32(rowNumberInAllBlocks() + 1) AS src_line, 'rest' AS node, line"+
			" FROM file('%s', 'LineAsString') SETTINGS max_threads = 1", key, whole),
		sqlOf(t, "frames"),
		sqlOf(t, "past_frames"),
	}
}

type sentFrame struct {
	recv   string
	Type   string                     `json:"type"`
	From   string                     `json:"from"`
	SentMs int64                      `json:"sent_ms"`
	Ticker string                     `json:"ticker"`
	Msg    map[string]json.RawMessage `json:"msg"`
}

// linesOf reads the made-up lines: line number to frame. A line that is not JSON has no frame.
func linesOf(t *testing.T, path string) (map[int]sentFrame, []string) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
	sent := map[int]sentFrame{}
	for i, line := range lines {
		recv, text, _ := strings.Cut(line, "\t")
		var one sentFrame
		if json.Unmarshal([]byte(text), &one) == nil {
			one.recv = recv
			sent[i+1] = one
		}
	}
	return sent, lines
}

func number(t *testing.T, value any) int64 {
	t.Helper()
	text, isNumber := value.(json.Number)
	if !isNumber {
		t.Fatalf("%v is no number", value)
	}
	n, err := text.Int64()
	if err != nil {
		t.Fatal(err)
	}
	return n
}

// sameJSON compares two values of JSON by what they mean. A number that is not text is compared
// as a 64-bit float, because that is what it is after ClickHouse's JSON functions: 2.50 comes
// back as 2.5. Kalshi sends prices and counts as text, and the raw file keeps every letter.
func sameJSON(a, b []byte) bool {
	decode := func(data []byte) any {
		var value any
		if json.Unmarshal(data, &value) != nil {
			return "not JSON: " + string(data)
		}
		return value
	}
	return reflect.DeepEqual(decode(a), decode(b))
}

// decimals is true for a text with exactly that many decimals, which is what a column holds.
func decimals(raw json.RawMessage, places int) bool {
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return false
	}
	whole, part, _ := strings.Cut(value, ".")
	return whole != "" && len(part) == places && strings.Trim(whole+part, "0123456789") == ""
}

func sameNumber(column any, value string) bool {
	a, okA := new(big.Rat).SetString(fmt.Sprint(column))
	b, okB := new(big.Rat).SetString(value)
	return okA && okB && a.Cmp(b) == 0
}

func text(raw json.RawMessage) string {
	var value string
	json.Unmarshal(raw, &value)
	return value
}

// extraOf checks what every row has in common and returns its `extra`, without `_frame`.
func extraOf(t *testing.T, r row, sent sentFrame, key string) map[string]json.RawMessage {
	t.Helper()
	var extra map[string]json.RawMessage
	if err := json.Unmarshal([]byte(r["extra"].(string)), &extra); err != nil {
		t.Fatalf("extra is not JSON: %v in %s", err, r["extra"])
	}
	if !sameJSON(extra["_frame"], []byte(fmt.Sprintf(`{"from":%q}`, sent.From))) {
		t.Errorf("line %v: extra._frame is %s, the line came from %s", r["src_line"], extra["_frame"], sent.From)
	}
	delete(extra, "_frame")
	if fmt.Sprint(r["recv_ns"]) != sent.recv || r["node"] != "rest" || r["src_key"] != key || number(t, r["sent_ms"]) != sent.SentMs {
		t.Errorf("line %v: the common columns are %v", r["src_line"], r)
	}
	return extra
}

func TestEveryFieldOfATradeComesBackFromItsRow(t *testing.T) {
	const path = "testdata/past-trades.tsv"
	key, first := frames(t, path, TradeStream)
	rows := ask(t, append(first, "SELECT * FROM ("+sqlOf(t, "past_trades")+") ORDER BY src_line")...)
	sent, _ := linesOf(t, path)
	if len(rows) != 4 {
		t.Fatalf("%d rows, want the 4 trades", len(rows))
	}
	texts := map[string]string{"trade_id": "trade_id", "ticker": "ticker", "taker_side": "taker_side", "taker_outcome_side": "taker_outcome_side", "taker_book_side": "taker_book_side"}
	numbers := map[string]string{"count_fp": "qty", "yes_price_dollars": "yes_price", "no_price_dollars": "no_price"}
	for _, r := range rows {
		line := int(number(t, r["src_line"]))
		extra := extraOf(t, r, sent[line], key)
		if r["sid"] != nil || r["seq"] != nil {
			t.Errorf("line %d: REST has no sid and no seq, the row has %v and %v", line, r["sid"], r["seq"])
		}
		wantMs := int64(0)
		if at, err := time.Parse(time.RFC3339Nano, text(sent[line].Msg["created_time"])); err == nil {
			wantMs = at.UnixMilli()
		}
		if got := number(t, r["ts_ms"]); got != wantMs {
			t.Errorf("line %d: ts_ms %d, want %d", line, got, wantMs)
		}
		inExtra := 0
		for name, value := range sent[line].Msg {
			held := false
			if column, ok := texts[name]; ok {
				held = r[column] == text(value)
			} else if column, ok := numbers[name]; ok {
				places := 4
				if name == "count_fp" {
					places = 2
				}
				if held = decimals(value, places); held && !sameNumber(r[column], text(value)) {
					t.Errorf("line %d: %s is %v, sent %s", line, column, r[column], value)
				}
				if !held && r[column] != nil {
					t.Errorf("line %d: %s is %v for %s, which it cannot hold exactly", line, column, r[column], value)
				}
			} else if name == "is_block_trade" {
				held = fmt.Sprint(r["is_block"]) == string(value)
			}
			if held {
				if _, twice := extra[name]; twice {
					t.Errorf("line %d: %s is in its column and in extra", line, name)
				}
				continue
			}
			inExtra++
			if kept, there := extra[name]; !there || !sameJSON(kept, value) {
				t.Errorf("line %d: %s was sent as %s, no column holds it and extra holds %s", line, name, value, kept)
			}
		}
		if len(extra) != inExtra {
			t.Errorf("line %d: extra holds %d fields, want %d: %s", line, len(extra), inExtra, r["extra"])
		}
		for _, column := range []string{"taker_side", "taker_outcome_side", "taker_book_side"} {
			if _, was := sent[line].Msg[column]; !was && r[column] != nil {
				t.Errorf("line %d: %s was not sent and is %v", line, column, r[column])
			}
		}
	}
	// The made-up lines have to hold what this test is about.
	for name, line := range map[string]int{"field_of_tomorrow": 1, "another": 1, "yes_price_dollars": 2, "no_price_dollars": 2, "count_fp": 2, "is_block_trade": 2, "created_time": 0} {
		if !strings.Contains(rows[line]["extra"].(string), `"`+name+`":`) {
			t.Errorf("trade %d should have %s in extra: %s", line+1, name, rows[line]["extra"])
		}
	}
	if rows[1]["taker_side"] != nil || rows[3]["ts_ms"].(json.Number) != "0" {
		t.Error("the second trade should have no taker_side and the fourth no time")
	}
}

func TestEveryFieldOfACandleComesBackFromItsRow(t *testing.T) {
	const path = "testdata/past-candles.tsv"
	key, first := frames(t, path, CandleStream)
	rows := ask(t, append(first, "SELECT * FROM ("+sqlOf(t, "past_candles")+") ORDER BY src_line")...)
	sent, _ := linesOf(t, path)
	if len(rows) != 4 {
		t.Fatalf("%d rows, want the 4 candles", len(rows))
	}
	parts := map[string]string{"yes_bid": "bid_", "yes_ask": "ask_", "price": "price_"}
	for _, r := range rows {
		line := int(number(t, r["src_line"]))
		extra := extraOf(t, r, sent[line], key)
		end := number(t, r["end_ts"])
		if string(sent[line].Msg["end_period_ts"]) != fmt.Sprint(end) || number(t, r["ts_ms"]) != (end-60)*1000 || r["ticker"] != sent[line].Ticker {
			t.Errorf("line %d: %v", line, r)
		}
		inExtra := 0
		for name, value := range sent[line].Msg {
			prefix, isPart := parts[name]
			held := name == "end_period_ts"
			switch {
			case strings.HasPrefix(name, "volume") || strings.HasPrefix(name, "open_interest"):
				column := strings.TrimSuffix(name, "_fp")
				if held = decimals(value, 2); held && !sameNumber(r[column], text(value)) {
					t.Errorf("line %d: %s is %v, sent %s", line, column, r[column], value)
				}
				if !held && r[column] != nil {
					t.Errorf("line %d: %s is %v for %s, which it cannot hold exactly", line, column, r[column], value)
				}
			case isPart:
				var fields map[string]json.RawMessage
				if err := json.Unmarshal(value, &fields); err != nil {
					t.Fatal(err)
				}
				held = true
				for field, sentPrice := range fields {
					column := prefix + strings.TrimSuffix(field, "_dollars")
					got, known := r[column]
					switch {
					case !known:
						held = false
					case string(sentPrice) == "null":
						if got != nil {
							t.Errorf("line %d: %s is %v, sent null", line, column, got)
						}
					case !decimals(sentPrice, 4):
						held = false
						if got != nil {
							t.Errorf("line %d: %s is %v for %s, which it cannot hold exactly", line, column, got, sentPrice)
						}
					case !sameNumber(got, text(sentPrice)):
						t.Errorf("line %d: %s is %v, sent %s", line, column, got, sentPrice)
					}
				}
			}
			if held {
				if _, twice := extra[name]; twice {
					t.Errorf("line %d: %s is in its columns and in extra", line, name)
				}
				continue
			}
			inExtra++
			if kept, there := extra[name]; !there || !sameJSON(kept, value) {
				t.Errorf("line %d: %s was sent as %s, no column holds it whole and extra holds %s", line, name, value, kept)
			}
		}
		if len(extra) != inExtra {
			t.Errorf("line %d: extra holds %d fields, want %d: %s", line, len(extra), inExtra, r["extra"])
		}
	}
	for _, name := range []string{"field_of_tomorrow", "yes_bid", "price", "volume"} {
		if !strings.Contains(rows[3]["extra"].(string), `"`+name+`":`) {
			t.Errorf("the last candle should have %s in extra: %s", name, rows[3]["extra"])
		}
	}
	if rows[0]["extra"] != `{"_frame":{"from":"/markets/candlesticks"}}` {
		t.Errorf("a candle that the columns hold whole has %s in extra", rows[0]["extra"])
	}
	if rows[1]["price_open"] != nil || rows[0]["price_open"] == nil || rows[2]["price_previous"] != nil {
		t.Error("a minute without a trade has a traded price, or one with a trade has none")
	}
}

func TestEveryLineGivesExactlyOneRowAndWhatIsNoTradeOrCandleIsANoteWithItsText(t *testing.T) {
	for stream, path := range map[string]string{TradeStream: "testdata/past-trades.tsv", CandleStream: "testdata/past-candles.tsv"} {
		_, first := frames(t, path, stream)
		rows := ask(t, append(first,
			"SELECT * FROM (SELECT src_line, 'trades' AS goes_to, '' AS event, '' AS stream, '' AS body, 0 AS sent_ms FROM ("+sqlOf(t, "past_trades")+")"+
				" UNION ALL SELECT src_line, 'candles_1m', '', '', '', 0 FROM ("+sqlOf(t, "past_candles")+")"+
				" UNION ALL SELECT src_line, 'notes', event, stream, body, sent_ms FROM ("+sqlOf(t, "past_notes")+")) ORDER BY src_line")...)
		_, lines := linesOf(t, path)
		if len(rows) != len(lines) {
			t.Fatalf("%s: %d rows for %d lines", path, len(rows), len(lines))
		}
		var goes []string
		for i, r := range rows {
			if int(number(t, r["src_line"])) != i+1 {
				t.Fatalf("%s: row %d is of line %v", path, i+1, r["src_line"])
			}
			goes = append(goes, r["goes_to"].(string))
		}
		frameOf := func(line int) string {
			_, frame, _ := strings.Cut(lines[line-1], "\t")
			return frame
		}
		note := func(line int, event, body string, sent int64) {
			r := rows[line-1]
			if r["event"] != event || r["stream"] != stream || r["body"] != body || number(t, r["sent_ms"]) != sent {
				t.Errorf("%s line %d gave %v, want the event %q with the body %q", path, line, r, event, body)
			}
		}
		if stream == CandleStream {
			if want := "candles_1m candles_1m candles_1m candles_1m notes notes"; strings.Join(goes, " ") != want {
				t.Errorf("%s: lines went to %v, want %s", path, goes, want)
			}
			// A trade in the stream of the candles: the stream decides first.
			note(5, "lake: unknown type", frameOf(5), 1793700002000)
			note(6, "window", frameOf(6), 0)
			continue
		}
		if want := "trades trades trades trades notes notes notes notes notes notes"; strings.Join(goes, " ") != want {
			t.Errorf("%s: lines went to %v, want %s", path, goes, want)
		}
		note(5, "lake: unknown type", frameOf(5), 1793700002000)
		note(6, "lake: unreadable", lines[5], 0)
		note(7, "lake: unreadable", lines[6], 0)
		note(8, "lake: unknown type", frameOf(8), 1793700002000)
		// A trade whose `msg` is no object.
		note(9, "lake: unknown type", frameOf(9), 1793700002000)
		note(10, "window", frameOf(10), 0)
	}
}

// dayTables are the statements that make `trades`, `candles_1m` and `notes` of a day's files, as
// the loader does: each line with the key of its file and its number in it. The files of trades
// of the hours beside the day are loaded too when they are there, as they are in the lake.
func dayTables(t *testing.T, folder Folder, from time.Time) []string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "lines.jsonl")
	var all bytes.Buffer
	for _, stream := range []string{TradeStream, CandleStream} {
		for hour := -1; hour <= 24; hour++ {
			if stream == CandleStream && (hour < 0 || hour == 24) {
				continue
			}
			key := Key(stream, from.Add(time.Duration(hour)*time.Hour))
			n := 0
			err := eachLine(context.Background(), folder, key, func(ns int64, data []byte) error {
				n++
				return json.NewEncoder(&all).Encode(map[string]any{"src_key": key, "src_line": n, "line": fmt.Sprintf("%d\t%s", ns, data)})
			})
			if err != nil && !errors.Is(err, ErrNoFile) {
				t.Fatal(err)
			}
		}
	}
	if err := os.WriteFile(path, all.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	return []string{
		"CREATE TABLE raw_lines ENGINE = Memory AS SELECT src_key, src_line, 'rest' AS node, line FROM file('" + path + "', 'JSONEachRow', 'src_key String, src_line UInt32, line String')",
		sqlOf(t, "frames"),
		sqlOf(t, "past_frames"),
		"CREATE TABLE trades ENGINE = Memory AS SELECT * FROM (" + sqlOf(t, "past_trades") + ")",
		"CREATE TABLE candles_1m ENGINE = Memory AS SELECT * FROM (" + sqlOf(t, "past_candles") + ")",
		"CREATE TABLE notes ENGINE = Memory AS SELECT * FROM (" + sqlOf(t, "past_notes") + ")",
		"SET param_day = '" + from.Format(time.DateOnly) + "'",
	}
}

// agrees compares the one row of sql/check_day.sql with what `past check` says of the same day.
func agrees(t *testing.T, name string, rows []row, want DayCheck) {
	t.Helper()
	if len(rows) != 1 {
		t.Fatalf("%s: %d rows", name, len(rows))
	}
	r := rows[0]
	ok := fmt.Sprint(r["ok"]) == "1" || fmt.Sprint(r["ok"]) == "true"
	listed := "<nil>"
	if !want.NoList {
		listed = fmt.Sprint(want.Listed)
	}
	if number(t, r["trades"]) != int64(want.Trades) || number(t, r["markets"]) != int64(want.Markets) ||
		number(t, r["trades_without_a_count"]) != int64(want.Uncounted) || number(t, r["candles_without_a_volume"]) != int64(want.Unmeasured) ||
		number(t, r["trades_with_two_counts"]) != int64(want.TwoCounts) || number(t, r["trades_without_a_time"]) != int64(want.NoTime) ||
		number(t, r["hours_without_trades"]) != int64(len(want.NoTrades)) || number(t, r["hours_without_candles"]) != int64(len(want.NoCandles)) ||
		number(t, r["candle_walks"]) != int64(want.CandleWalks) ||
		number(t, r["lines_without_a_table"]) != int64(want.Odd) || fmt.Sprint(r["markets_listed"]) != listed || number(t, r["traded_not_listed"]) != int64(len(want.NotListed)) ||
		!sameNumber(r["contracts_in_trades"], want.Traded.String()) || !sameNumber(r["kalshi_volume"], want.Volume.String()) ||
		number(t, r["markets_left_out"]) != int64(want.LeftOut) || !sameNumber(r["contracts_left_out"], want.LeftOutTraded.String()) ||
		!sameNumber(r["apart"], want.Difference.String()) || ok != want.OK() {
		t.Errorf("%s: SQL says %v, the files say %+v (ok %v)", name, r, want, want.OK())
	}
}

// The check in SQL over the tables and the check of `past check` over the raw files have to
// say the same about a day, also when a trade stands in `trades` twice, when a market lacks
// all its trades, and when the day had no list of its markets or one that is not whole.
func TestTheCheckInSQLAgreesWithTheCheckOfTheFiles(t *testing.T) {
	clickhouse(t)
	for name, c := range map[string]struct {
		market   string
		share    float64
		list     []string
		listed   bool
		ok       bool
		leaveOut []string
	}{
		"a whole day":                            {"", 0, dayMarkets, true, true, nil},
		"one part in ten thousand is missing":    {"KXMADEUP-B", 0.0001, dayMarkets, true, true, nil},
		"one part in a hundred is missing":       {"KXMADEUP-B", 0.01, dayMarkets, true, false, nil},
		"all trades of one market are missing":   {"KXOTHER-2", 1, dayMarkets, true, false, nil},
		"a whole day without a list":             {"", 0, nil, false, false, nil},
		"a whole day whose list lacks a market":  {"", 0, dayMarkets[1:], true, false, nil},
		"a whole day whose list names no market": {"", 0, nil, true, false, nil},
		"a whole day with markets left out":      {"", 0, dayMarkets, true, true, []string{"KXMADEUP-", "KXQUIET-"}},
		"all of one missing and others left out": {"KXOTHER-2", 1, dayMarkets, true, false, []string{"KXMADEUP-"}},
	} {
		_, folder, from := walkedDayLeaving(t, c.leaveOut, c.list, c.listed, func(s *standIn) {
			if c.share > 0 {
				hide(s, date(t, "2026-11-03T00:00:00Z"), c.market, c.share)
			}
		})
		want, err := Check(context.Background(), folder, from)
		if err != nil {
			t.Fatal(err)
		}
		statements := append(dayTables(t, folder, from),
			// As if the tape had recorded the same trades.
			"INSERT INTO trades SELECT * REPLACE ('a' AS node) FROM trades", sqlOf(t, "check_day"))
		agrees(t, name, ask(t, statements...), want)
		if want.OK() != c.ok || want.Trades == 0 {
			t.Errorf("%s: ok is %v with %d trades", name, want.OK(), want.Trades)
		}
	}
}

// A line whose count or volume no column holds, and a line that no table takes: both checks
// count it and fail the day.
func TestTheChecksAgreeOnLinesThatTheSumsLack(t *testing.T) {
	clickhouse(t)
	for name, c := range lackingDays {
		folder, from := madeDay(t, []string{c.trade}, [][2]string{c.candle}, c.more...)
		want, err := Check(context.Background(), folder, from)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		agrees(t, name, ask(t, append(dayTables(t, folder, from), sqlOf(t, "check_day"))...), want)
	}
	for name, c := range twiceDays {
		folder, from := madeDay(t, c.trades, [][2]string{madeCandle(`"volume_fp":"` + c.volume + `"`)})
		want, err := Check(context.Background(), folder, from)
		if err != nil {
			t.Fatal(err)
		}
		agrees(t, name, ask(t, append(dayTables(t, folder, from), sqlOf(t, "check_day"))...), want)
	}
	// The form of the third trade of testdata/past-trades.tsv, with a count that its column holds.
	folder, from := madeDay(t, []string{fmt.Sprintf(madeTrade, `"7.00"`, `"no"`)}, [][2]string{madeCandle(`"volume_fp":"7.00"`)})
	want, err := Check(context.Background(), folder, from)
	if err != nil {
		t.Fatal(err)
	}
	if !want.OK() {
		t.Errorf("a block flag as text fails the day: %+v", want)
	}
	agrees(t, "a block flag as text", ask(t, append(dayTables(t, folder, from), sqlOf(t, "check_day"))...), want)
}

// What the files of a day lack or hold of another day or walk, which no single line shows.
func TestTheChecksAgreeOnTheFilesOfADay(t *testing.T) {
	clickhouse(t)
	both := func(name string, folder Folder, from time.Time, ok bool) {
		t.Helper()
		want, err := Check(context.Background(), folder, from)
		if err != nil {
			t.Fatal(err)
		}
		if want.OK() != ok {
			t.Errorf("%s: %+v", name, want)
		}
		agrees(t, name, ask(t, append(dayTables(t, folder, from), sqlOf(t, "check_day"))...), want)
	}
	folder, from := edgeDays(t, true)
	both("a day whose last file holds a trade of the next", folder, from, true)
	both("a day with a trade in the file of the day before", folder, from.Add(day), true)
	folder, _, from = halfAgain(t, true, 12)
	both("a day asked again only in part", folder, from, false)

	// An hour that lacks its trades and its candles is apart by nothing.
	_, folder, from = walkedDay(t, nil)
	for _, stream := range []string{TradeStream, CandleStream} {
		if err := os.Remove(filepath.Join(string(folder), filepath.FromSlash(Key(stream, from.Add(5*time.Hour))))); err != nil {
			t.Fatal(err)
		}
	}
	both("a day without the files of an hour", folder, from, false)

	// Notes as the walk wrote them before it named itself.
	folder, from = madeDay(t, nil, nil)
	for hour := range 24 {
		file, err := newRawFile(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		at := from.Add(time.Duration(hour) * time.Hour)
		fields := map[string]any{"stream": CandleStream, "start": at.Unix(), "rows": 0}
		if hour == 0 {
			fields["markets"], fields["listed"], fields["not_listed"] = 0, 0, []string{}
		}
		if err := firstError(file.note(at, "window", fields), file.finish(), folder.Put(context.Background(), Key(CandleStream, at), file.path)); err != nil {
			t.Fatal(err)
		}
		file.drop()
	}
	both("a day whose files name no walk", folder, from, false)
}

// Kalshi names a field of a candle in one of two ways, by the endpoint. A candle that carries
// both, as during a change of names, lost the one that the column did not take: it was in no
// column and not in `extra`.
func TestACandleWithBothNamesOfAFieldKeepsBoth(t *testing.T) {
	path := filepath.Join(t.TempDir(), "both.tsv")
	const candle = `{"end_period_ts":1793700960,"yes_bid":{"open":"0.4000","open_dollars":"0.4100","low_dollars":"0.4000","high_dollars":"0.4300","close_dollars":"0.4200"},` +
		`"yes_ask":{"open_dollars":"0.4400","low_dollars":"0.4300","high_dollars":"0.4600","close_dollars":"0.4500"},"price":{"open_dollars":null,"close_dollars":null},` +
		`"volume":12,"volume_fp":"12.50","open_interest":"7.00","open_interest_fp":"7.25"}`
	line := `1793700000000000001	{"type":"candle","from":"/markets/candlesticks","sent_ms":1793700001000,"ticker":"KXMADEUP-A","msg":` + candle + "}\n"
	if err := os.WriteFile(path, []byte(line), 0o644); err != nil {
		t.Fatal(err)
	}
	_, first := frames(t, path, CandleStream)
	rows := ask(t, append(first, "SELECT * FROM ("+sqlOf(t, "past_candles")+")")...)
	if len(rows) != 1 {
		t.Fatalf("%d rows", len(rows))
	}
	r := rows[0]
	// The columns hold the name of the live endpoint, as before.
	if !sameNumber(r["bid_open"], "0.41") || !sameNumber(r["volume"], "12.5") || !sameNumber(r["open_interest"], "7.25") || !sameNumber(r["ask_open"], "0.44") {
		t.Errorf("the columns hold %v, %v, %v and %v", r["bid_open"], r["volume"], r["open_interest"], r["ask_open"])
	}
	var extra map[string]json.RawMessage
	if err := json.Unmarshal([]byte(r["extra"].(string)), &extra); err != nil {
		t.Fatal(err)
	}
	var sent map[string]json.RawMessage
	if err := json.Unmarshal([]byte(candle), &sent); err != nil {
		t.Fatal(err)
	}
	// `yes_bid` is whole in extra, because one of its fields has no column of its own.
	for _, name := range []string{"volume", "open_interest", "yes_bid"} {
		if kept, there := extra[name]; !there || !sameJSON(kept, sent[name]) {
			t.Errorf("%s was sent as %s and no column holds it: extra holds %s", name, sent[name], kept)
		}
	}
	for _, name := range []string{"volume_fp", "open_interest_fp", "yes_ask", "price", "end_period_ts"} {
		if kept, there := extra[name]; there {
			t.Errorf("%s is in its columns and in extra: %s", name, kept)
		}
	}
}

// ClickHouse reads a number without quotes as 64 bits. One with more digits would come back changed in `extra`, so its
// line is a note with its text, as a frame of the tape is.
func TestALineWithANumberThatTheRowWouldChangeIsANote(t *testing.T) {
	const (
		trade  = `{"type":"trade","from":"/markets/trades","sent_ms":1793700001000,"msg":{"trade_id":"made-up","ticker":"KXMADEUP-A","count_fp":"1.00","yes_price_dollars":"0.4000","no_price_dollars":"0.6000","created_time":"2026-11-03T10:00:00Z","new":%s}}`
		candle = `{"type":"candle","from":"/markets/candlesticks","sent_ms":1793700001000,"ticker":"KXMADEUP-A","msg":{"end_period_ts":1793700960,"yes_bid":{},"yes_ask":{},"price":{},"volume_fp":"1.00","open_interest_fp":"1.00","new":%s}}`
	)
	for stream, line := range map[string]string{TradeStream: trade, CandleStream: candle} {
		var lines []string
		for _, sent := range []string{"0.12345678901234567", "123456789012345678901", "2.5", "1234567890123456789", `"0.12345678901234567"`} {
			lines = append(lines, "1793700000000000001\t"+fmt.Sprintf(line, sent))
		}
		path := filepath.Join(t.TempDir(), "numbers.tsv")
		if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		_, first := frames(t, path, stream)
		rows := ask(t, append(first, "SELECT src_line, event, body FROM ("+sqlOf(t, "past_notes")+") ORDER BY src_line")...)
		if len(rows) != 2 {
			t.Fatalf("%s: %d notes, wanted the two lines whose number would change: %v", stream, len(rows), rows)
		}
		for i, r := range rows {
			_, frame, _ := strings.Cut(lines[i], "\t")
			if int(number(t, r["src_line"])) != i+1 || r["event"] != "lake: inexact number" || r["body"] != frame {
				t.Errorf("%s: line %d gave %v", stream, i+1, r)
			}
		}
	}
}

// The list of a day's markets comes from `ref_markets`, which apps/lake/reference fills from
// Kalshi's lists of markets: every market that was open on that day and ever traded. It reads
// the columns of ../sql/ref_markets.sql, so that file makes the table of this test.
func TestTheListOfADaysMarketsNamesEveryMarketThatWasOpenAndEverTraded(t *testing.T) {
	market := func(recv int, ticker, open, close, volume string) string {
		return fmt.Sprintf(`%d	{"type":"market","from":"/markets","sent_ms":0,"msg":{"ticker":%q,"open_time":%s,"close_time":%s,"volume_fp":%s}}`, recv, ticker, open, close, volume)
	}
	lines := []string{
		market(1, "KXMADEUP-OPEN-ALL-DAY", `"2026-10-01T00:00:00Z"`, `"2026-12-01T00:00:00Z"`, `"12.00"`),
		market(2, "KXMADEUP-CLOSED-AT-MIDNIGHT", `"2026-10-01T00:00:00Z"`, `"2026-11-03T00:00:00Z"`, `"1.00"`),
		market(3, "KXMADEUP-CLOSED-THE-DAY-BEFORE", `"2026-10-01T00:00:00Z"`, `"2026-11-02T23:59:59Z"`, `"1.00"`),
		market(4, "KXMADEUP-OPENED-IN-THE-LAST-SECOND", `"2026-11-03T23:59:59Z"`, `"2026-11-09T00:00:00Z"`, `"0.01"`),
		market(5, "KXMADEUP-OPENED-THE-DAY-AFTER", `"2026-11-04T00:00:00Z"`, `"2026-11-09T00:00:00Z"`, `"5.00"`),
		market(6, "KXMADEUP-NEVER-TRADED", `"2026-10-01T00:00:00Z"`, `"2026-12-01T00:00:00Z"`, `"0.00"`),
		// Two versions: it traded later, and Kalshi closed it early. The widest of both counts.
		market(7, "KXMADEUP-TWO-VERSIONS", `"2026-10-01T00:00:00Z"`, `"2026-11-20T00:00:00Z"`, `"0.00"`),
		market(8, "KXMADEUP-TWO-VERSIONS", `"2026-10-01T00:00:00Z"`, `"2026-11-01T00:00:00Z"`, `"3.00"`),
		// Two versions: Kalshi moved the opening behind the day. The earliest counts.
		market(10, "KXMADEUP-TWO-OPENINGS", `"2026-11-02T00:00:00Z"`, `"2026-11-20T00:00:00Z"`, `"3.00"`),
		market(11, "KXMADEUP-TWO-OPENINGS", `"2026-11-05T00:00:00Z"`, `"2026-11-20T00:00:00Z"`, `"3.00"`),
		// What cannot be read is asked for, not left out.
		market(9, "KXMADEUP-WITHOUT-TIMES-OR-VOLUME", `null`, `null`, `null`),
	}
	path := filepath.Join(t.TempDir(), "markets.tsv")
	if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, first := frames(t, path, "markets")
	rows := ask(t, first[0], "CREATE TABLE ref_markets ENGINE = Memory AS SELECT * FROM ("+sqlOf(t, "ref_markets")+")",
		"SET param_day = '2026-11-03'", sqlOf(t, "day_markets"))
	var got []string
	for _, r := range rows {
		got = append(got, r["ticker"].(string))
	}
	want := []string{"KXMADEUP-CLOSED-AT-MIDNIGHT", "KXMADEUP-OPEN-ALL-DAY", "KXMADEUP-OPENED-IN-THE-LAST-SECOND", "KXMADEUP-TWO-OPENINGS", "KXMADEUP-TWO-VERSIONS", "KXMADEUP-WITHOUT-TIMES-OR-VOLUME"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("the list of 3 November names\n%v, want\n%v", got, want)
	}
}

func TestTradesThatWereDownloadedBeforeTheLakeBecomeExactRows(t *testing.T) {
	file := filepath.Join(t.TempDir(), "2026-11-03.parquet")
	// Floating point as research/fetch/kalshi_trades.py wrote it. 0.57 and 0.29 are below their
	// decimal text as a float, so cutting instead of rounding would give 0.5699 and 0.2899.
	made := "SELECT * FROM values('trade_id Nullable(String), ticker Nullable(String), created_time Nullable(DateTime64(9, \\'UTC\\')), yes_price Nullable(Float64), no_price Nullable(Float64), count Nullable(Float64), taker_side Nullable(String), taker_price Nullable(Float64), taker_notional_usd Nullable(Float64), is_block_trade Nullable(Bool)'," +
		" ('made-up-1', 'KXMADEUP-A', '2026-11-03 10:15:30.123456789', 0.57, 0.43, 12, 'yes', 0.57, 6.84, false)," +
		" ('made-up-2', 'KXMADEUP-B', '2026-11-03 10:59:59.700000000', 0.29, 0.71, 1.15, 'no', 0.71, 0.8165, true)," +
		" ('made-up-3', 'KXMADEUP-B', '2026-11-03 11:00:00.000000000', 0.0725, 0.9275, 0.07, 'no', 0.9275, 0.064925, false))"
	rows := ask(t, "INSERT INTO FUNCTION file('"+file+"', 'Parquet') "+made,
		"CREATE VIEW have AS SELECT 'have/v1/kalshi/trades/KXMADEUP/2026-11-03.parquet' AS src_key, toUInt32(rowNumberInAllBlocks() + 1) AS src_line, *"+
			" FROM file('"+file+"', 'Parquet') SETTINGS max_threads = 1",
		"SELECT *, toTypeName(yes_price) AS price_type, toTypeName(qty) AS qty_type FROM ("+sqlOf(t, "have_trades")+") ORDER BY src_line")
	if len(rows) != 3 {
		t.Fatalf("%d rows", len(rows))
	}
	want := []map[string]string{
		{"trade_id": "made-up-1", "ticker": "KXMADEUP-A", "ts_ms": "1793700930123", "yes_price": "0.57", "no_price": "0.43", "qty": "12", "taker_side": "yes", "taker_outcome_side": "yes", "is_block": "false", "extra": `{"created_time":"2026-11-03T10:15:30.123456789Z"}`},
		{"trade_id": "made-up-2", "ticker": "KXMADEUP-B", "ts_ms": "1793703599700", "yes_price": "0.29", "no_price": "0.71", "qty": "1.15", "taker_side": "no", "taker_outcome_side": "no", "is_block": "true", "extra": `{"created_time":"2026-11-03T10:59:59.700000000Z"}`},
		{"trade_id": "made-up-3", "ticker": "KXMADEUP-B", "ts_ms": "1793703600000", "yes_price": "0.0725", "no_price": "0.9275", "qty": "0.07", "taker_side": "no", "taker_outcome_side": "no", "is_block": "false", "extra": `{"created_time":"2026-11-03T11:00:00.000000000Z"}`},
	}
	for i, r := range rows {
		if r["node"] != "data" || int(number(t, r["src_line"])) != i+1 || r["taker_book_side"] != nil || r["sid"] != nil ||
			r["price_type"] != "Nullable(Decimal(18, 4))" || r["qty_type"] != "Nullable(Decimal(18, 2))" {
			t.Errorf("row %d: %v", i+1, r)
		}
		for name, wanted := range want[i] {
			got := fmt.Sprint(r[name])
			same := got == wanted
			if name == "yes_price" || name == "no_price" || name == "qty" {
				same = sameNumber(r[name], wanted)
			}
			if !same {
				t.Errorf("row %d: %s is %s, want %s", i+1, name, got, wanted)
			}
		}
	}
}

// Both ways into `trades` and into `notes` have to give the columns of ../sql/trades.sql and
// ../sql/notes.sql, the tape's, in their order and with their types, or one table cannot hold
// them. Both are asked here, so a change of either side fails this test.
func TestRowsOfTradesAndNotesHaveTheColumnsOfTheTapes(t *testing.T) {
	tape := func(name string) string {
		data, err := os.ReadFile(filepath.Join("..", "sql", name+".sql"))
		if err != nil {
			t.Fatal(err)
		}
		return strings.TrimSuffix(strings.TrimSpace(string(data)), ";")
	}
	_, first := frames(t, "testdata/past-trades.tsv", TradeStream)
	columns := func(statements ...string) []string {
		var got []string
		for _, r := range ask(t, statements...) {
			got = append(got, fmt.Sprint(r["name"], " ", r["type"]))
		}
		return got
	}
	for table, file := range map[string]string{"trades": "past_trades", "notes": "past_notes"} {
		got := columns(append(first, "DESCRIBE (SELECT * FROM ("+sqlOf(t, file)+"))")...)
		want := columns(first[0], tape("frames"), "DESCRIBE (SELECT * FROM ("+tape(table)+"))")
		if len(want) < 10 || !reflect.DeepEqual(got, want) {
			t.Errorf("%s.sql gives the columns\n%s\nand ../sql/%s.sql the columns\n%s", file, strings.Join(got, "\n"), table, strings.Join(want, "\n"))
		}
	}
	// The types of `trades`, written out once: the test above would pass if both sides lost a column.
	rows := ask(t, append(first, "DESCRIBE (SELECT * FROM ("+sqlOf(t, "past_trades")+"))")...)
	want := []string{
		"recv_ns UInt64", "node String", "src_key String", "src_line UInt32", "ts_ms Int64", "sent_ms Int64", "extra String",
		"ticker String", "trade_id String", "yes_price Nullable(Decimal(18, 4))", "no_price Nullable(Decimal(18, 4))",
		"qty Nullable(Decimal(18, 2))", "taker_side Nullable(String)", "taker_outcome_side Nullable(String)",
		"taker_book_side Nullable(String)", "is_block Nullable(Bool)", "sid Nullable(Int64)", "seq Nullable(Int64)",
	}
	var got []string
	for _, r := range rows {
		got = append(got, fmt.Sprint(r["name"], " ", r["type"]))
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("columns:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}
