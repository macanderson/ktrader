package match

import (
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// noWait is a pause that only counts.
func noWait(waits *[]time.Duration) func(context.Context, time.Duration) error {
	return func(_ context.Context, d time.Duration) error {
		*waits = append(*waits, d)
		return nil
	}
}

func TestPolymarketsListFollowsTheCursorAndTakesGzip(t *testing.T) {
	pages := map[string]string{
		"": `{"events":[{"slug":"eth-updown-15m-1798752600","title":"Ethereum Up or Down","tags":[{"slug":"crypto"},{"slug":"up-or-down"}],"markets":[
			{"conditionId":"0xe","slug":"eth-updown-15m-1798752600","question":"Ethereum Up or Down","outcomes":"[\"Up\", \"Down\"]","clobTokenIds":"[\"111\", \"222\"]","startDate":"2026-12-30T21:31:16.5Z","eventStartTime":"2026-12-31T21:30:00Z","endDate":"2026-12-31T21:45:00Z","outcomePrices":"[\"0.4\", \"0.6\"]","lastTradePrice":0.4},
			{"conditionId":"0xclosed","slug":"old","question":"Old","outcomes":"[\"Yes\", \"No\"]","clobTokenIds":"[\"1\", \"2\"]","endDate":"2026-01-01T00:00:00Z","closed":true},
			{"conditionId":"0xnotokens","slug":"new","question":"New","outcomes":"[\"Yes\", \"No\"]","endDate":"2027-01-01T00:00:00Z"}]}],"next_cursor":"two"}`,
		"two": `{"events":[{"slug":"nba-nor-eas-2027-01-04","title":"Owls vs. Tigers","tags":[{"slug":"sports"}],"markets":[
			{"conditionId":"0xs","slug":"nba-nor-eas-2027-01-04-spread-home-4pt5","question":"Spread: Tigers (-4.5)","outcomes":"[\"Tigers\", \"Owls\"]","clobTokenIds":"[\"333\", \"444\"]","endDate":"2027-01-05T01:00:00Z","sportsMarketType":"spreads","line":-4.5}]}]}`,
	}
	var asked []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Polymarket answers 406 to a request that does not take gzip.
		if !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			w.WriteHeader(http.StatusNotAcceptable)
			return
		}
		if r.URL.Path != "/events/keyset" || r.URL.Query().Get("closed") != "false" || r.URL.Query().Get("limit") != "100" {
			t.Errorf("asked for %s", r.URL)
		}
		asked = append(asked, r.URL.Query().Get("after_cursor"))
		w.Header().Set("Content-Encoding", "gzip")
		packed := gzip.NewWriter(w)
		fmt.Fprint(packed, pages[r.URL.Query().Get("after_cursor")])
		packed.Close()
	}))
	defer server.Close()

	polys, err := Source{PolyURL: server.URL}.ListPoly(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !equal(asked, []string{"", "two"}) || len(polys) != 2 {
		t.Fatalf("asked %v, %d markets: closed markets and markets without tokens are left out", asked, len(polys))
	}
	first, second := polys[0], polys[1]
	if first.ConditionID != "0xe" || !equal(first.Outcomes, []string{"Up", "Down"}) || !equal(first.Assets, []string{"111", "222"}) || !equal(first.Tags, []string{"crypto", "up-or-down"}) || first.Start.Unix() != 1798752600 || first.End.Unix() != 1798753500 || first.Opened.Unix() != 1798752600-86324 {
		t.Fatalf("%+v", first)
	}
	if second.Line != "-4.5" || second.SportsType != "spreads" || second.EventTitle != "Owls vs. Tigers" {
		t.Fatalf("%+v", second)
	}
}

func TestKalshisListWaitsWhenToldTooManyRequests(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		status := r.URL.Query().Get("status")
		// The events that are not open yet first, and then the open ones, of which the first page is the second call.
		if want := map[bool]string{true: "unopened", false: "open"}[calls == 1]; r.URL.Path != "/events" || status != want || r.URL.Query().Get("with_nested_markets") != "true" {
			t.Errorf("question %d is %s", calls, r.URL)
		}
		if calls == 3 || calls == 4 {
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		if status == "unopened" {
			// It opens while the pages are read, so the open events name it again. One market stays one.
			fmt.Fprint(w, `{"cursor":"","events":[{"event_ticker":"KXT-27JAN02","markets":[{"ticker":"KXT-27JAN02-T49","status":"initialized","open_time":"2027-01-01T15:00:00Z","close_time":"2027-01-03T04:59:00Z"}]}]}`)
			return
		}
		if r.URL.Query().Get("cursor") == "" {
			fmt.Fprint(w, `{"cursor":"next","events":[{"event_ticker":"KXT-27JAN02","category":"Climate and Weather","title":"Highest temperature","sub_title":"On Jan 2","markets":[
				{"ticker":"KXT-27JAN02-T49","title":"Will the maximum temperature be >49° on Jan 2, 2027?","yes_sub_title":"50° or above","rules_primary":"If the maximum temperature is greater than 49°, then Yes.","strike_type":"greater","floor_strike":49,"custom_strike":{"City":"New York City"},"open_time":"2027-01-01T15:00:00Z","close_time":"2027-01-03T04:59:00Z","volume_fp":"793.50","volume_24h_fp":"12.25","yes_bid_dollars":"0.4100","last_price_dollars":"0.4200"}]}]}`)
			return
		}
		fmt.Fprint(w, `{"cursor":"","events":[{"event_ticker":"KXG-27JAN04NOREAS","category":"Sports","title":"Northfield vs Easton","sub_title":"NOR vs EAS (Jan 4)","product_metadata":{"competition":"Pro Basketball (M)","competition_scope":"Game"},"markets":[
			{"ticker":"KXG-27JAN04NOREAS-EAS","title":"Easton wins","yes_sub_title":"Easton","strike_type":"structured","custom_strike":{"basketball_team":"made-up"},"open_time":"2027-01-03T00:00:00Z","close_time":"2027-01-07T00:00:00Z","volume_fp":"0.00","floor_strike":37999.99}]}]}`)
	}))
	defer server.Close()

	var waits []time.Duration
	kalshis, err := Source{KalshiURL: server.URL, Pause: noWait(&waits)}.ListKalshi(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	// A second at most between the pages, then one and two seconds after the two refusals.
	if calls != 5 || len(waits) != 4 || waits[0] > time.Second || waits[1] > 2*time.Second || waits[2] != time.Second || waits[3] != 2*time.Second {
		t.Fatalf("%d calls, waits %v", calls, waits)
	}
	if len(kalshis) != 2 {
		t.Fatalf("%d markets", len(kalshis))
	}
	weather, game := kalshis[0], kalshis[1]
	if weather.City != "New York City" || weather.Floor != "49" || weather.Cap != "" || weather.Volume24h != "12.25" || weather.Close.IsZero() || weather.Category != "Climate and Weather" {
		t.Fatalf("%+v", weather)
	}
	// A strike keeps its digits: 37999.99 is never 37999.989999.
	if game.Competition != "Pro Basketball (M)" || game.Scope != "Game" || game.EventSubTitle != "NOR vs EAS (Jan 4)" || game.Floor != "37999.99" {
		t.Fatalf("%+v", game)
	}
}

// A refusal says to wait, and a list that gave up would lose every page before it.
func TestAListOutlastsEveryRefusalAndWaitsAsLongAsItIsTold(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls++; calls <= 40 {
			if calls == 1 {
				w.Header().Set("X-RateLimit-Reset", "2.5")
			}
			if calls == 40 {
				w.Header().Set("Retry-After", "45")
			}
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		fmt.Fprintf(w, `{"events":[{"event_ticker":"KXA","markets":[{"ticker":"KXA-%s","close_time":"2027-01-03T04:59:00Z"}]}]}`, r.URL.Query().Get("status"))
	}))
	defer server.Close()
	var waits []time.Duration
	kalshis, err := Source{KalshiURL: server.URL, Pause: noWait(&waits)}.ListKalshi(context.Background())
	if err != nil || len(kalshis) != 2 {
		t.Fatalf("%d markets, error %v", len(kalshis), err)
	}
	if waits[0] != 2500*time.Millisecond || waits[1] != 5*time.Second || waits[20] != longestWait || waits[39] != 45*time.Second {
		t.Fatalf("waits %v: what the venue says, then twice as long each time up to the longest, or longer when it says so", waits)
	}
	// Only the caller ends it.
	calls = -1000
	ctx, stop := context.WithCancel(context.Background())
	asked := 0
	_, err = Source{KalshiURL: server.URL, Pause: func(ctx context.Context, _ time.Duration) error {
		if asked++; asked == 100 {
			stop()
		}
		return ctx.Err()
	}}.ListKalshi(ctx)
	if !errors.Is(err, context.Canceled) || asked != 100 {
		t.Fatalf("after %d waits: %v", asked, err)
	}
}

// A venue that is down ends the list after a few tries, a question that it does not know at once, and no error names
// the question: it is printed, and can name a market.
func TestAListOfAVenueThatIsDownIsAnError(t *testing.T) {
	for status, tries := range map[int]int{http.StatusBadGateway: triesAPage, http.StatusNotFound: 1, http.StatusOK: triesAPage} {
		calls := 0
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			calls++
			w.WriteHeader(status)
			fmt.Fprint(w, `{"events":[{"half`)
		}))
		var waits []time.Duration
		for name, list := range map[string]func(Source) error{
			"Kalshi":     func(s Source) error { _, err := s.ListKalshi(context.Background()); return err },
			"Polymarket": func(s Source) error { _, err := s.ListPoly(context.Background()); return err },
		} {
			calls = 0
			if err := list(Source{KalshiURL: server.URL, PolyURL: server.URL, Pause: noWait(&waits)}); err == nil || !strings.Contains(err.Error(), name) || strings.Contains(err.Error(), "?") || calls != tries {
				t.Errorf("%s with %d: %d calls, error %v", name, status, calls, err)
			}
		}
		server.Close()
	}
}

// The pace is learned from the refusals: twice as slow after each, faster again after ten answers, never faster than
// half of what Kalshi gives an address.
func TestThePaceIsLearnedFromRefusals(t *testing.T) {
	var p Pace
	now := time.Unix(1798752600, 0)
	if first, second := p.turn(now), p.turn(now); first != 0 || second != kalshiPause {
		t.Fatalf("the first question waits %s, the second %s", first, second)
	}
	p.refused(now, 3*time.Second)
	if wait := p.turn(now); wait != 3*time.Second+2*kalshiPause {
		t.Fatalf("after a refusal the next question of anybody waits %s", wait)
	}
	for range 9 {
		p.refused(now, time.Second)
	}
	if p.pause != longestPause {
		t.Fatalf("after ten refusals the pause is %s", p.pause)
	}
	for range 10 * fasterAfter {
		p.took()
	}
	if p.pause != kalshiPause {
		t.Fatalf("after many answers the pause is %s", p.pause)
	}
}

func TestTheListIsWrittenInTheTapesFormAndReadBack(t *testing.T) {
	rows := []Row{
		{ConditionID: "0xe", AssetID: "222", KalshiTicker: "KXA-1", Kind: Near, Differs: "Another index.", Why: "ETH up or down", CheckedBy: "rule:updown", FromTS: 1798752600000, ToTS: 1798753500000, KalshiSide: "no", Family: "updown", Outcome: "Down"},
		{ConditionID: "0xe", AssetID: "111", KalshiTicker: "KXA-1", Kind: Near, Differs: "Another index.", Why: "ETH up or down", CheckedBy: "rule:updown", FromTS: 1798752600000, ToTS: 1798753500000, KalshiSide: "yes", Family: "updown", Outcome: "Up"},
	}
	line, err := Line(1798752000123456789, rows[0])
	if err != nil {
		t.Fatal(err)
	}
	want := "1798752000123456789\t" + `{"condition_id":"0xe","asset_id":"222","kalshi_ticker":"KXA-1","kind":"near","differs":"Another index.","why":"ETH up or down","checked_by":"rule:updown","from_ts":1798752600000,"to_ts":1798753500000,"kalshi_side":"no","family":"updown","outcome":"Down"}` + "\n"
	if string(line) != want {
		t.Fatalf("line %q, want %q: the table's columns come first, by their names in the spec", line, want)
	}
	var tape strings.Builder
	if err := WriteTape(&tape, 5, rows); err != nil || strings.Count(tape.String(), "\n") != 2 || !strings.HasPrefix(tape.String(), "5\t{") {
		t.Fatalf("tape %q, error %v", tape.String(), err)
	}

	path := filepath.Join(t.TempDir(), "match.jsonl")
	if err := WriteJSONL(path, rows); err != nil {
		t.Fatal(err)
	}
	back, err := ReadJSONL[Row](path)
	if err != nil || len(back) != 2 || back[0] != rows[0] || back[1] != rows[1] {
		t.Fatalf("read %v, error %v", back, err)
	}
	if ids := AssetIDs(back); !equal(ids, []string{"111", "222"}) {
		t.Fatalf("assets %v: each once, sorted", ids)
	}
}

func TestSavedListsAreReadLikeTheLiveOnes(t *testing.T) {
	dir := t.TempDir()
	polyPath, kalshiPath := filepath.Join(dir, "poly.jsonl"), filepath.Join(dir, "kalshi.jsonl")
	poly := `{"slug":"eth-updown-15m-1798752600","title":"Ethereum Up or Down","tags":[{"slug":"crypto"}],"markets":[{"conditionId":"0xe","slug":"eth-updown-15m-1798752600","question":"Ethereum Up or Down","outcomes":"[\"Up\", \"Down\"]","clobTokenIds":"[\"111\", \"222\"]","eventStartTime":"2026-12-31T21:30:00Z","endDate":"2026-12-31T21:45:00Z"}]}`
	kalshi := `{"event_ticker":"KXA-26DEC311645","category":"Crypto","title":"ETH 15 min","markets":[{"ticker":"KXA-26DEC311645-45","title":"ETH price up in next 15 mins?","strike_type":"greater_or_equal","open_time":"2026-12-31T21:30:00Z","close_time":"2026-12-31T21:45:00Z","volume_fp":"10.00"}]}`
	if err := os.WriteFile(polyPath, []byte(poly+"\n\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(kalshiPath, []byte(kalshi+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	polys, err := ReadPolyFile(polyPath)
	if err != nil {
		t.Fatal(err)
	}
	kalshis, err := ReadKalshiFile(kalshiPath)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := sides(run(t, polys, kalshis).Rows), []string{"111 KXA-26DEC311645-45 yes", "222 KXA-26DEC311645-45 no"}; !equal(got, want) {
		t.Fatalf("rows %v, want %v", got, want)
	}
	if err := os.WriteFile(polyPath, []byte("{broken\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadPolyFile(polyPath); err == nil || !strings.Contains(err.Error(), "line 1") {
		t.Fatalf("a broken line has to be named: %v", err)
	}
}

// `GET /events?status=open` nests the markets of an open event that are over beside the open ones. A market that
// is decided is no twin to record, and its volume is no volume of the open markets.
func TestKalshisMarketsThatAreOverAreLeftOut(t *testing.T) {
	market := func(status string) string {
		return fmt.Sprintf(`{"ticker":"KXQ-%s","status":%q,"title":"Will Quillco IPO before July 2027?","open_time":"2026-06-01T00:00:00Z","close_time":"2027-07-01T03:59:00Z","volume_fp":"10.00"}`, strings.ToUpper(status), status)
	}
	statuses := []string{"initialized", "inactive", "active", "closed", "determined", "disputed", "amended", "finalized", "a-new-word"}
	var markets []string
	for _, status := range statuses {
		markets = append(markets, market(status))
	}
	// A saved list from before the status was read has none.
	markets = append(markets, `{"ticker":"KXQ-NONE","title":"Will Quillco IPO before July 2027?","open_time":"2026-06-01T00:00:00Z","close_time":"2027-07-01T03:59:00Z"}`)
	path := filepath.Join(t.TempDir(), "kalshi.jsonl")
	event := `{"event_ticker":"KXQ","category":"Financials","title":"Quillco IPO","markets":[` + strings.Join(markets, ",") + `]}`
	if err := os.WriteFile(path, []byte(event+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	kalshis, err := ReadKalshiFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var kept []string
	for _, k := range kalshis {
		kept = append(kept, k.Ticker)
	}
	// A paused market opens again, one that is not open yet will, and a word that Kalshi adds must not empty the list.
	if want := []string{"KXQ-INITIALIZED", "KXQ-INACTIVE", "KXQ-ACTIVE", "KXQ-A-NEW-WORD", "KXQ-NONE"}; !equal(kept, want) {
		t.Fatalf("kept %v, want %v", kept, want)
	}
}
