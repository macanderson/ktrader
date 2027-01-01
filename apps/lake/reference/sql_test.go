// The files `ref_*.sql` of ../sql and the questions of `sql/`, run by a real ClickHouse on lines
// that this recorder wrote.
// It needs the `clickhouse` program: in PATH, or named by CLICKHOUSE. CI installs it.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

func clickhouse(t *testing.T) string {
	t.Helper()
	path := os.Getenv("CLICKHOUSE")
	if path == "" {
		path, _ = exec.LookPath("clickhouse")
	}
	if path == "" && os.Getenv("CI") != "" {
		t.Fatal("ClickHouse is missing. Install it and put it in PATH, or name the program in CLICKHOUSE: the tables ref_* are only proven by running their SQL")
	}
	if path == "" {
		t.Skip("no clickhouse in PATH and none named in CLICKHOUSE: the SQL of ref_* was not run. CI runs it")
	}
	return path
}

func readSQL(t *testing.T, name string) string {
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

// query runs statements over the raw files below dir and gives the rows of the last one.
func query(t *testing.T, dir string, statements ...string) []map[string]any {
	t.Helper()
	lines := fmt.Sprintf(`CREATE VIEW raw_lines AS SELECT _path AS src_key, toUInt32(rowNumberInAllBlocks() + 1) AS src_line, 'rest' AS node, line
		FROM file('%s/date=*/hour=*/stream=*/*.tsv*', 'LineAsString')`, dir)
	script := strings.Join(append([]string{lines}, statements...), ";\n") + "\nFORMAT JSONEachRow SETTINGS output_format_json_quote_64bit_integers = 0"
	cmd := exec.Command(clickhouse(t), "local", "--path", t.TempDir(), "--multiquery", "--query", script)
	// Nothing of the caller's environment is needed, and it may hold keys.
	cmd.Env = []string{"HOME=" + t.TempDir(), "TZ=UTC"}
	var problems bytes.Buffer
	cmd.Stderr = &problems
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("clickhouse: %v\n%s", err, problems.String())
	}
	var rows []map[string]any
	dec := json.NewDecoder(bytes.NewReader(out))
	dec.UseNumber()
	for dec.More() {
		var row map[string]any
		if err := dec.Decode(&row); err != nil {
			t.Fatalf("clickhouse answered no JSON: %v\n%s", err, out)
		}
		rows = append(rows, row)
	}
	return rows
}

// plain makes two JSON values comparable: numbers by their value, whatever their spelling.
func plain(v any) any {
	switch v := v.(type) {
	case json.Number:
		if r, ok := new(big.Rat).SetString(v.String()); ok {
			return "number " + r.String()
		}
	case []any:
		for i := range v {
			v[i] = plain(v[i])
		}
	case map[string]any:
		for key := range v {
			v[key] = plain(v[key])
		}
	}
	return v
}

func decode(t *testing.T, text string) any {
	t.Helper()
	dec := json.NewDecoder(strings.NewReader(text))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		t.Fatalf("%q is no JSON: %v", text, err)
	}
	return plain(v)
}

// same is true when a column holds what Kalshi sent: a text as it is, a time as the same
// moment, a number as the same value, a list or an object as the same JSON.
func same(t *testing.T, column any, sent json.RawMessage) bool {
	t.Helper()
	was := decode(t, string(sent))
	text, isText := column.(string)
	switch was := was.(type) {
	case nil:
		return column == nil || column == "" || reflect.DeepEqual(column, []any{}) || text == "null"
	case string:
		if strings.HasPrefix(was, "number ") {
			return plain(column) == was
		}
		if number, ok := column.(json.Number); ok {
			r, ok := new(big.Rat).SetString(was)
			return ok && plain(number) == "number "+r.String()
		}
		if moment, err := time.Parse(time.RFC3339Nano, was); err == nil && text != was {
			got, err := time.Parse("2006-01-02 15:04:05.000000", text)
			return err == nil && got.Equal(moment)
		}
		return text == was
	case bool:
		return column == was
	}
	if isText {
		return reflect.DeepEqual(decode(t, text), was)
	}
	return reflect.DeepEqual(plain(column), was)
}

var tables = []struct{ table, kind, key, from string }{
	{"ref_markets", "market", "ticker", "/markets"},
	{"ref_events", "event", "event_ticker", "/events"},
	{"ref_series", "series", "ticker", "/series"},
	{"ref_milestones", "milestone", "id", "/milestones"},
	{"ref_live", "live_data", "milestone_id", "/live_data/batch"},
}

// rawFile writes lines as a recorder does, with an empty line after each, as the tape has
// them: the loader reads both kinds of file with the same SQL.
func rawFile(t *testing.T, dir, stream string, lines ...string) {
	t.Helper()
	folder := filepath.Join(dir, "date=2026-12-31", "hour=12", "stream="+stream)
	if err := os.MkdirAll(folder, 0o700); err != nil {
		t.Fatal(err)
	}
	var data strings.Builder
	for i, text := range lines {
		fmt.Fprintf(&data, "%d\t%s\n\n", 1798718400000000000+int64(i), text)
	}
	if err := os.WriteFile(filepath.Join(folder, "1798718400000000000.tsv"), []byte(data.String()), 0o600); err != nil {
		t.Fatal(err)
	}
}

// Every field that Kalshi documents has a column of its own name with the value that was
// sent, every other field is in `extra`, and `body` is the object byte for byte.
func TestEveryFieldOfAnObjectIsInItsRow(t *testing.T) {
	for _, c := range tables {
		t.Run(c.table, func(t *testing.T) {
			object := madeUpObjects[c.kind]
			var sent map[string]json.RawMessage
			if err := json.Unmarshal([]byte(object), &sent); err != nil {
				t.Fatal(err)
			}
			bare := fmt.Sprintf(`{%q:"A-BARE-ONE"}`, c.key)
			dir := t.TempDir()
			rawFile(t, dir, streamOf[c.kind],
				string(line(c.kind, c.from, 1798718400123, json.RawMessage(object))),
				string(note("page", map[string]any{"list": "made-up", "rows": 2})),
				string(line(c.kind, c.from, 0, json.RawMessage(bare))),
				string(line("kind_of_tomorrow", c.from, 0, json.RawMessage(object))),
			)
			rows := query(t, dir, readSQL(t, c.table))
			if len(rows) != 2 {
				t.Fatalf("%d rows, want 2: the note and the line of another kind are not for this table", len(rows))
			}
			slices.SortFunc(rows, func(a, b map[string]any) int {
				return strings.Compare(fmt.Sprint(a["recv_ns"]), fmt.Sprint(b["recv_ns"]))
			})
			row := rows[0]
			var extra map[string]json.RawMessage
			if err := json.Unmarshal([]byte(row["extra"].(string)), &extra); err != nil {
				t.Fatalf("extra is no JSON object: %v", row["extra"])
			}
			for field, value := range sent {
				column, has := row[field]
				left, inExtra := extra[field]
				switch {
				case strings.Contains(field, "tomorrow") || strings.Contains(field, "another_new"):
					if has || !inExtra || !reflect.DeepEqual(decode(t, string(left)), decode(t, string(value))) {
						t.Errorf("the new field %s must be in extra as %s: extra is %s", field, value, row["extra"])
					}
				case !has:
					t.Errorf("the documented field %s has no column", field)
				case inExtra:
					t.Errorf("%s has a column and is in extra too", field)
				case !same(t, column, value):
					t.Errorf("column %s holds %v (%T), Kalshi sent %s", field, column, column, value)
				}
			}
			for name, want := range map[string]any{
				"body": object, "via": c.from, "node": "rest", "recv_ns": json.Number("1798718400000000000"),
				"sent_ms": json.Number("1798718400123"), "src_line": json.Number("1"),
			} {
				if row[name] != want {
					t.Errorf("%s is %v, want %v", name, row[name], want)
				}
			}
			if !strings.HasSuffix(fmt.Sprint(row["src_key"]), "stream="+streamOf[c.kind]+"/1798718400000000000.tsv") {
				t.Errorf("src_key is %v", row["src_key"])
			}
			for _, own := range []string{"updated_time", "last_updated_ts"} {
				if value, ok := sent[own]; ok {
					moment, _ := time.Parse(time.RFC3339Nano, strings.Trim(string(value), `"`))
					if got := fmt.Sprint(row["ts_ms"]); got != fmt.Sprint(moment.UnixMilli()) {
						t.Errorf("ts_ms is %s, want %s as %d", got, own, moment.UnixMilli())
					}
				}
			}

			// An object with nothing but its name is a row too: no column invents a value.
			row = rows[1]
			if row[c.key] != "A-BARE-ONE" || row["extra"] != "{}" || row["body"] != bare || fmt.Sprint(row["ts_ms"]) != "0" || fmt.Sprint(row["src_line"]) != "5" {
				t.Errorf("the bare object came as %v", row)
			}
			for name, value := range row {
				if _, common := map[string]bool{c.key: true, "body": true, "extra": true, "via": true, "node": true, "src_key": true, "src_line": true, "recv_ns": true, "sent_ms": true, "ts_ms": true, "series": true}[name]; common {
					continue
				}
				if value != nil && value != "" && !reflect.DeepEqual(value, []any{}) {
					t.Errorf("the bare object has %v in column %s", value, name)
				}
			}
		})
	}
}

func TestAMarketKnowsItsSeries(t *testing.T) {
	dir := t.TempDir()
	rawFile(t, dir, "markets", string(line("market", "/markets", 0, json.RawMessage(`{"ticker":"KXMADEUP-27JAN01-T50"}`))))
	rows := query(t, dir, "SELECT series FROM ("+readSQL(t, "ref_markets")+")")
	if len(rows) != 1 || rows[0]["series"] != "KXMADEUP" {
		t.Fatalf("got %v", rows)
	}
}

// The proof of package S5 in SQL: "every ticker in one day's trades has a row in
// ref_markets". The recorder asks a made-up Kalshi, the SQL makes `ref_markets` of its
// files, and `missing_ref_markets.sql` names what a day's trades still lack: first the
// markets that no list gave, and nothing after `cover` has asked for them by name.
func TestEveryTickerInADaysTradesHasARowInRefMarkets(t *testing.T) {
	fake, traded := exchange(t)
	hidden, archived := market(t, "KXMADEUPLATE-27JAN01-T1"), market(t, "KXMADEUPLATE-21JAN01-T1")
	hidden.combo, archived.old = true, true
	traded = append(traded, hidden.name, archived.name)
	dir := t.TempDir()
	r := start(t, fake, dir, newClock())
	if err := r.wholeRound(t.Context()); err != nil {
		t.Fatal(err)
	}
	missing := func() []string {
		t.Helper()
		if err := r.out.rotate(0, true); err != nil {
			t.Fatal(err)
		}
		// Made-up trades: each ticker traded twice on the day, and one more the day after.
		day := time.Date(2026, 12, 31, 0, 0, 0, 0, time.UTC).UnixNano()
		var trades []string
		for i, ticker := range traded {
			for _, hour := range []int64{3, 20} {
				trades = append(trades, fmt.Sprintf("('%s', %d)", ticker, day+hour*int64(time.Hour)+int64(i)))
			}
		}
		trades = append(trades, fmt.Sprintf("('KXMADEUPNEXTDAY-1', %d)", day+25*int64(time.Hour)))
		rows := query(t, dir,
			"CREATE TABLE ref_markets ENGINE = Memory AS "+readSQL(t, "ref_markets"),
			"CREATE TABLE trades (ticker String, recv_ns UInt64) ENGINE = Memory",
			"INSERT INTO trades VALUES "+strings.Join(trades, ", "),
			"SET param_day = '2026-12-31'",
			readSQL(t, "missing_ref_markets"))
		var out []string
		for _, row := range rows {
			out = append(out, row["ticker"].(string))
		}
		return out
	}
	lacking := missing()
	if want := []string{archived.name, hidden.name}; !slices.Equal(lacking, want) {
		t.Fatalf("after the whole lists the day's trades lack %v, want %v", lacking, want)
	}
	fake.mu.Lock()
	fake.markets = append(fake.markets, hidden, archived)
	fake.mu.Unlock()
	if unknown, err := r.cover(t.Context(), lacking); err != nil || len(unknown) != 0 {
		t.Fatalf("cover: unknown %v, error %v", unknown, err)
	}
	if lacking := missing(); len(lacking) != 0 {
		t.Fatalf("after cover the day's trades still lack %v", lacking)
	}
}

// Sealed rows lie in a database of their own. `missing_ref_markets.sql` names no database,
// so the same file asks there when that database is the default one.
func TestTheSameQuestionAsksTheDatabaseThatIsTheDefault(t *testing.T) {
	day := time.Date(2026, 12, 31, 5, 0, 0, 0, time.UTC).UnixNano()
	rows := query(t, t.TempDir(),
		"CREATE TABLE ref_markets (ticker String) ENGINE = Memory",
		"CREATE TABLE trades (ticker String, recv_ns UInt64) ENGINE = Memory",
		fmt.Sprintf("INSERT INTO trades VALUES ('KXMADEUPOPEN-1', %d)", day),
		"CREATE DATABASE shut",
		"CREATE TABLE shut.ref_markets (ticker String) ENGINE = Memory",
		"CREATE TABLE shut.trades (ticker String, recv_ns UInt64) ENGINE = Memory",
		"INSERT INTO shut.ref_markets VALUES ('KXMADEUPSHUT-1')",
		fmt.Sprintf("INSERT INTO shut.trades VALUES ('KXMADEUPSHUT-1', %d), ('KXMADEUPSHUT-2', %d)", day, day),
		"USE shut",
		"SET param_day = '2026-12-31'",
		readSQL(t, "missing_ref_markets"))
	if len(rows) != 1 || rows[0]["ticker"] != "KXMADEUPSHUT-2" {
		t.Fatalf("with the other database as the default, the trades there lack %v, want KXMADEUPSHUT-2 alone", rows)
	}
}

// A row of `ref_*` is a line, and the same version of an object comes in several lines.
// README.md, "Tables", says how versions are counted: this is that way.
func TestVersionsAreCountedByKeyAndBody(t *testing.T) {
	dir := t.TempDir()
	was, is := `{"ticker":"KXMADEUP-1","status":"active"}`, `{"ticker":"KXMADEUP-1","status":"finalized"}`
	var lines []string
	for _, object := range []string{was, was, was, is, is} {
		lines = append(lines, string(line("market", "/markets", 0, json.RawMessage(object))))
	}
	rawFile(t, dir, "markets", lines...)
	rows := query(t, dir, "SELECT count() AS given, uniqExact(ticker, body) AS versions, argMax(status, recv_ns) AS newest FROM ("+readSQL(t, "ref_markets")+")")
	if len(rows) != 1 || fmt.Sprint(rows[0]["given"]) != "5" || fmt.Sprint(rows[0]["versions"]) != "2" || rows[0]["newest"] != "finalized" {
		t.Fatalf("five lines of two versions: %v", rows)
	}
}

// What stood beside a list may be markets with their results, sealed ones too. `notes` is a
// table that authors read, so no such line comes there. Nothing is lost either: each line is
// one row of one table.
func TestWhatMayHoldAMarketNeverReachesTheOpenNotes(t *testing.T) {
	clickhouse(t)
	fake := newFakeKalshi(t)
	fake.server.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		beside := `"of_tomorrow":[{"ticker":"KXMADEUPSEALED-26DEC31-T1","result":"yes","last_price_dollars":"0.9900"}]`
		switch req.URL.Path {
		case "/live_data/batch":
			fmt.Fprintf(w, `{"live_datas":[{"milestone_id":"made-up-stone"}],%s}`, beside)
		case "/historical/markets":
			w.WriteHeader(http.StatusBadRequest)
		default:
			field := strings.TrimPrefix(strings.TrimSuffix(req.URL.Path, "/multivariate"), "/")
			fmt.Fprintf(w, `{"%s":[{"ticker":"KXMADEUP-1"}],"cursor":"",%s}`, field, beside)
		}
	})
	dir, c := t.TempDir(), newClock()
	r := start(t, fake, dir, c)
	games := &live{r: r, fast: 10 * time.Second, slow: 5 * time.Minute, games: map[string]*game{}}
	games.see("milestone", []byte(stone(t, "made-up-stone", c.now().Add(-time.Hour), c.now().Add(time.Hour)).raw))
	if err := r.wholeRound(t.Context()); err == nil {
		t.Fatal("the archive refused and the round says nothing")
	}
	if err := games.round(t.Context()); err != nil {
		t.Fatal(err)
	}
	if missing, err := r.cover(t.Context(), []string{"KXNOBODYKNOWS-1"}); err == nil && len(missing) != 1 {
		t.Fatalf("cover: %v", missing)
	}
	if err := r.out.rotate(0, true); err != nil {
		t.Fatal(err)
	}
	// What later versions of this program and a crash may leave.
	half := `{"type":"market","from":"/markets","sent_ms":0,"msg":{"ticker":"KXMADEUPSEALED-26DEC31-T1","result":"ye`
	rawFile(t, dir, "markets",
		`{"type":"kind_of_tomorrow","msg":{"ticker":"KXMADEUPSEALED-26DEC31-T1","result":"yes"}}`,
		`{"type":"tape","event":"event_of_tomorrow","fields":{"ticker":"KXMADEUPSEALED-26DEC31-T1"}}`,
		half)
	lines := len(readLines(t, dir))

	frames := strings.TrimSuffix(strings.TrimSpace(readSQL(t, "ref_frames")), ";")
	open := query(t, dir, frames, "SELECT * FROM ("+readSQL(t, "ref_notes")+") WHERE ref_open_note(event)")
	events := map[string]bool{}
	for _, row := range open {
		events[row["event"].(string)] = true
		if text := fmt.Sprint(row); strings.Contains(text, "KXMADEUPSEALED") || strings.Contains(text, "of_tomorrow") {
			t.Errorf("an open note holds what stood beside a list, or what nobody knows: %s", text)
		}
	}
	if want := map[string]bool{"page": true, "refused": true, "failed": true, "unknown": true}; !reflect.DeepEqual(events, want) {
		t.Errorf("open notes of the events %v, want %v", events, want)
	}
	sealed := map[string]int{}
	streams := map[string]bool{}
	for _, row := range query(t, dir, frames, "SELECT * FROM ("+readSQL(t, "ref_notes")+") WHERE NOT ref_open_note(event)") {
		event := row["event"].(string)
		sealed[event]++
		if event == "unlisted" {
			streams[row["stream"].(string)] = true
			if body := row["body"].(string); !strings.Contains(body, `"last_price_dollars":"0.9900"`) || !json.Valid([]byte(body)) {
				t.Errorf("the sealed note is not as the recorder wrote it: %s", body)
			}
		}
		if event == "lake: unreadable" && !strings.HasSuffix(row["body"].(string), "\t"+half) {
			t.Errorf("the half line came as %s", row["body"])
		}
	}
	if len(streams) != 5 || sealed["unlisted"] < 7 || sealed["lake: unknown type"] != 1 || sealed["lake: unreadable"] != 1 || sealed["event_of_tomorrow"] != 1 {
		t.Errorf("sealed notes %v of the streams %v", sealed, streams)
	}
	rows := len(open)
	for _, n := range sealed {
		rows += n
	}
	for _, c := range tables {
		rows += len(query(t, dir, readSQL(t, c.table)))
	}
	if rows != lines {
		t.Errorf("%d lines gave %d rows: each line must be one row of one table", lines, rows)
	}
}

// readLines gives the non-empty lines of every file below dir, readable as JSON or not.
func readLines(t *testing.T, dir string) []string {
	t.Helper()
	var out []string
	for _, row := range query(t, dir, "SELECT line FROM raw_lines WHERE line != ''") {
		out = append(out, row["line"].(string))
	}
	return out
}
