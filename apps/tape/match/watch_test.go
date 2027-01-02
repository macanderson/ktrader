package match

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

// Both venues on a simulated clock (testing/synctest): hours pass in milliseconds, and every wait, page and refusal
// takes the time that it takes at the real ones. Every market is made up.

// window is a quarter of an hour on both venues, and when each venue made it.
type window struct {
	coin                   string
	start                  time.Time
	polyMade, kalshiMade   time.Time
	ticker, condition, tag string
	// until is when Polymarket takes it off its list. Zero: at the window's end.
	kalshiGone time.Time
}

func (w window) end() time.Time { return w.start.Add(15 * time.Minute) }

// polyOpens is Polymarket's `startDate`, seconds after the market was made.
func (w window) polyOpens() time.Time { return w.polyMade.Add(20 * time.Second) }

// opening is when both can be traded.
func (w window) opening() time.Time {
	if w.polyOpens().After(w.start) {
		return w.polyOpens()
	}
	return w.start
}

// madeUpVenues answers what the lists ask for, as both venues do.
type madeUpVenues struct {
	windows []window
	// pages is how many more pages of Kalshi's open events there are: the size of its whole list.
	pages int
	// refuse says 429, and fail 503, to a question at a moment. May be nil.
	refuse, fail func(at time.Time, url string) bool

	mu    sync.Mutex
	asked map[string]int
}

const (
	// A new market shows this long after it was made. Measured at the real venues: README.md, "A list that is there in time".
	polyShows   = 24 * time.Second
	kalshiShows = time.Second
)

func (v *madeUpVenues) RoundTrip(r *http.Request) (*http.Response, error) {
	query := r.URL.Query()
	time.Sleep(300 * time.Millisecond)
	now := time.Now()
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.asked == nil {
		v.asked = map[string]int{}
	}
	v.asked[r.URL.Path+" "+query.Get("status")]++
	answer := func(status int, body any) (*http.Response, error) {
		text, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(string(text))), Request: r}, nil
	}
	if v.refuse != nil && v.refuse(now, r.URL.String()) {
		response, err := answer(http.StatusTooManyRequests, nil)
		response.Header.Set("X-RateLimit-Reset", "2.9")
		return response, err
	}
	if v.fail != nil && v.fail(now, r.URL.String()) {
		return answer(http.StatusServiceUnavailable, nil)
	}
	type object = map[string]any
	moment := func(t time.Time) string { return t.UTC().Format(time.RFC3339) }
	poly := func(w window) object {
		slug := fmt.Sprintf("%s-updown-15m-%d", w.coin, w.start.Unix())
		return object{"conditionId": w.condition, "slug": slug, "question": "Up or Down", "outcomes": `["Up", "Down"]`, "clobTokenIds": fmt.Sprintf("[%q, %q]", w.condition+"-up", w.condition+"-down"),
			"startDate": moment(w.polyOpens()), "eventStartTime": moment(w.start), "endDate": moment(w.end())}
	}
	kalshi := func(w window) object {
		status := "active"
		if now.Before(w.start) {
			status = "initialized"
		}
		return object{"event_ticker": w.ticker, "category": "Crypto", "title": strings.ToUpper(w.coin) + " 15 min", "markets": []object{{"ticker": w.ticker + "-1", "event_ticker": w.ticker, "status": status,
			"title": strings.ToUpper(w.coin) + " price up in next 15 mins?", "strike_type": "greater_or_equal", "open_time": moment(w.start), "close_time": moment(w.end())}}}
	}
	var events, markets []object
	switch r.URL.Host + r.URL.Path {
	case "poly/events/keyset", "poly/markets/keyset":
		since, _ := time.Parse(time.RFC3339, query.Get("start_date_min"))
		for _, w := range v.windows {
			if now.Before(w.polyMade.Add(polyShows)) || now.After(w.end()) || w.polyOpens().Before(since) {
				continue
			}
			tags := []object{{"slug": "crypto"}}
			if w.tag != "" {
				tags = append(tags, object{"slug": w.tag})
			}
			market := poly(w)
			event := object{"slug": market["slug"], "title": "Up or Down"}
			if strings.HasSuffix(r.URL.Path, "/markets/keyset") {
				market["events"], market["tags"] = []object{event}, tags
				markets = append(markets, market)
			} else {
				event["tags"], event["markets"] = tags, []object{market}
				events = append(events, event)
			}
		}
		return answer(http.StatusOK, object{"events": events, "markets": markets})
	case "kalshi/markets":
		since, _ := strconv.ParseInt(query.Get("min_created_ts"), 10, 64)
		for _, w := range v.windows {
			if !now.Before(w.kalshiMade.Add(kalshiShows)) && w.kalshiMade.Unix() >= since {
				markets = append(markets, kalshi(w)["markets"].([]object)...)
			}
		}
		return answer(http.StatusOK, object{"markets": markets})
	case "kalshi/events":
		page, _ := strconv.Atoi(query.Get("cursor"))
		next := ""
		for _, w := range v.windows {
			if now.Before(w.kalshiMade.Add(kalshiShows)) || !w.kalshiGone.IsZero() && !now.Before(w.kalshiGone) {
				continue
			}
			named := slices.Contains(strings.Split(query.Get("tickers"), ","), w.ticker)
			status := "open"
			if now.Before(w.start) {
				status = "unopened"
			} else if !now.Before(w.end()) {
				status = "closed"
			}
			if named || page == 0 && query.Get("status") == status {
				events = append(events, kalshi(w))
			}
		}
		if query.Get("status") == "open" && page < v.pages {
			next = strconv.Itoa(page + 1)
			events = append(events, object{"event_ticker": "KXQ-" + next, "title": "Another", "markets": []object{}})
		}
		return answer(http.StatusOK, object{"events": events, "cursor": next})
	}
	return answer(http.StatusNotFound, nil)
}

// written is what the recorder of Polymarket sees: when each row first stood in the list, and every list.
type written struct {
	first map[string]time.Time
	rows  []Row
	lists int
	beats []Beat
}

// watch runs for `span` of simulated time.
func watch(t *testing.T, v *madeUpVenues, span time.Duration, change func(*Watch)) *written {
	t.Helper()
	out := &written{first: map[string]time.Time{}}
	w := &Watch{Source: Source{Client: &http.Client{Transport: v}, PolyURL: "http://poly", KalshiURL: "http://kalshi"}, Sealed: madeUpSealed(t), Say: func(b Beat) { out.beats = append(out.beats, b) }}
	w.Write = func(rows []Row) error {
		out.rows, out.lists = rows, out.lists+1
		for _, r := range rows {
			key := r.AssetID + " " + r.KalshiTicker + " " + string(r.Kind)
			if _, had := out.first[key]; !had {
				out.first[key] = time.Now()
			}
		}
		return nil
	}
	if change != nil {
		change(w)
	}
	ctx, stop := context.WithTimeout(context.Background(), span)
	defer stop()
	if err := w.Run(ctx); err != nil {
		t.Fatal(err)
	}
	return out
}

// quarters are windows of one coin from `from` on, each made `polyAhead` and `kalshiAhead` before it starts.
func quarters(coin string, from time.Time, n int, polyAhead, kalshiAhead time.Duration) (all []window) {
	for i := range n {
		start := from.Add(time.Duration(i) * 15 * time.Minute)
		name := fmt.Sprintf("%s%d", strings.ToUpper(coin), i)
		all = append(all, window{coin: coin, start: start, polyMade: start.Add(-polyAhead), kalshiMade: start.Add(-kalshiAhead), ticker: "KXA" + name + "-W", condition: "0x" + name})
	}
	return all
}

// inTime fails for a window that opens in the watched time, and whose rows came later than OpenWithin after it.
func inTime(t *testing.T, out *written, windows []window, from, to time.Time) (longest time.Duration) {
	t.Helper()
	counted := 0
	for _, w := range windows {
		if w.opening().Before(from) || w.opening().Add(OpenWithin).After(to) {
			continue
		}
		counted++
		for _, side := range []string{"-up ", "-down "} {
			at, there := out.first[w.condition+side+w.ticker+"-1 near"]
			if late := at.Sub(w.opening()); !there || late > OpenWithin {
				t.Errorf("%s of %s, which opens at %s: listed %t, %s after the opening", w.condition+side, w.ticker, w.opening().Format(time.TimeOnly), there, late)
			} else {
				longest = max(longest, late)
			}
		}
	}
	if counted == 0 {
		t.Fatal("no window opened in the watched time")
	}
	return longest
}

// The times are those of the real venues: a window is made hours before it opens, a game's market seconds before,
// and Kalshi's whole list has 60 pages, which takes more than a minute.
func TestEveryTwinIsOnTheListWithinHalfAMinuteOfItsOpening(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		began := time.Now()
		first := began.Truncate(15 * time.Minute).Add(15 * time.Minute)
		var all []window
		all = append(all, quarters("eth", first, 24, 24*time.Hour, 12*time.Hour)...)
		// Made by Kalshi 6 seconds before it opens, and known to Polymarket since yesterday.
		all = append(all, quarters("sol", first, 24, 24*time.Hour, 6*time.Second)...)
		// The other way round: Polymarket takes orders 10 seconds after the window began.
		all = append(all, quarters("xrp", first, 24, 10*time.Second, 12*time.Hour)...)
		v := &madeUpVenues{windows: all, pages: 60}
		out := watch(t, v, 5*time.Hour, nil)
		ready := began.Add(2 * time.Minute)
		longest := inTime(t, out, all, ready, time.Now())
		t.Logf("the longest time from the opening of both markets to the row: %s", longest)
		for _, w := range all[:16] {
			if at := out.first[w.condition+"-up "+w.ticker+"-1 near"]; !at.Before(w.start.Add(-10 * time.Minute)) {
				t.Errorf("%s was made hours before it opens and came only at %s", w.ticker, at.Sub(w.start))
			}
		}
		// Both lists and the news together keep to one question a second.
		questions := v.asked["/events unopened"] + v.asked["/events open"] + v.asked["/events "] + v.asked["/markets "]
		if most := int(5 * time.Hour / kalshiPause); questions > most {
			t.Errorf("%d questions to Kalshi in 5 hours, more than %d", questions, most)
		}
	})
}

// A refusal stretches the pace and loses nothing: not the list, and not the half minute of a market that opens then.
func TestRefusalsSlowTheListsDownAndLoseNone(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		began := time.Now()
		first := began.Truncate(15 * time.Minute).Add(15 * time.Minute)
		all := append(quarters("eth", first, 12, 24*time.Hour, 12*time.Hour), quarters("sol", first, 12, 24*time.Hour, 6*time.Second)...)
		n := 0
		v := &madeUpVenues{windows: all, pages: 60, refuse: func(_ time.Time, url string) bool {
			n++
			return strings.Contains(url, "kalshi") && n%7 == 0
		}}
		out := watch(t, v, 3*time.Hour, nil)
		inTime(t, out, all, began.Add(6*time.Minute), time.Now())
		for _, b := range out.beats {
			if b.Problem != "" {
				t.Fatalf("a refusal became a problem: %s", b.Problem)
			}
		}
	})
}

// A venue that is down for half an hour takes nothing from the list, and the windows that it told of before stay.
func TestAListThatFailsLeavesTheLastOneStanding(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		began := time.Now()
		first := began.Truncate(15 * time.Minute).Add(15 * time.Minute)
		all := quarters("eth", first, 12, 24*time.Hour, 12*time.Hour)
		down := func(at time.Time) bool {
			return at.After(began.Add(40*time.Minute)) && at.Before(began.Add(70*time.Minute))
		}
		v := &madeUpVenues{windows: all, pages: 20, fail: func(at time.Time, url string) bool { return strings.Contains(url, "kalshi") && down(at) }}
		out := watch(t, v, 3*time.Hour, nil)
		inTime(t, out, all, began.Add(2*time.Minute), time.Now())
		problems, rows := 0, 0
		for _, b := range out.beats {
			if b.Problem != "" {
				problems++
				if !strings.Contains(b.Problem, "503") || strings.Contains(b.Problem, "?") {
					t.Fatalf("the problem has to say what the venue answered, without the question: %s", b.Problem)
				}
			}
			if down(b.At) && b.Rows == 0 {
				t.Fatal("the list lost its rows while a venue was down")
			}
			rows = max(rows, b.Rows)
		}
		if problems == 0 || rows == 0 {
			t.Fatalf("%d problems, %d rows at most", problems, rows)
		}
		for key := range out.first {
			if strings.HasSuffix(key, " no") {
				t.Fatalf("a pair was taken back because a venue was down: %s", key)
			}
		}
	})
}

// Kalshi makes a second market that fits a token, here one of a series that is kept shut. Nobody can tell then which is
// the twin, so the first pair is taken back, and the recorder and the lake hear of it with the next news.
func TestASecondTwinThatIsFoundLateIsTakenBackWithTheNextNews(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		began := time.Now()
		start := began.Truncate(15 * time.Minute).Add(3 * time.Hour)
		all := quarters("eth", start, 1, 24*time.Hour, 12*time.Hour)
		late := all[0]
		late.ticker, late.condition, late.polyMade = "KXMADEUP15M-W", "0xother", start.Add(24*time.Hour)
		// Between two whole lists.
		late.kalshiMade = began.Add(37 * time.Minute)
		out := watch(t, &madeUpVenues{windows: append(all, late), pages: 5}, time.Hour, nil)
		at, there := out.first["0xETH0-up KXAETH0-W-1 no"]
		if took := at.Sub(late.kalshiMade); !there || took > OpenWithin {
			t.Fatalf("taken back: %t, %s after the second market was made", there, took)
		}
		if got := Twins(out.rows); len(got) != 0 {
			t.Fatalf("a token with two twins has none: %v", sides(got))
		}
	})
}

// What news brought while a whole list was being read stays, also when its page was read before the market was made.
func TestAWholeListDoesNotTakeAwayWhatCameWhileItWasRead(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		began := time.Now()
		all := quarters("eth", began.Add(time.Hour).Truncate(15*time.Minute), 1, 24*time.Hour, 12*time.Hour)
		// The first page is read at once, and the 60 others take a minute.
		fresh := quarters("sol", began.Add(time.Hour).Truncate(15*time.Minute), 1, 24*time.Hour, 0)
		fresh[0].kalshiMade = began.Add(WholeEvery + 20*time.Second)
		out := watch(t, &madeUpVenues{windows: append(all, fresh...), pages: 60}, WholeEvery+5*time.Minute, nil)
		at, there := out.first["0xSOL0-up "+fresh[0].ticker+"-1 near"]
		if !there || at.Sub(fresh[0].kalshiMade) > OpenWithin {
			t.Fatalf("listed: %t, %s after it was made", there, at.Sub(fresh[0].kalshiMade))
		}
		if got := len(Twins(out.rows)); got != 4 {
			t.Fatalf("%d rows at the end, want those of both windows", got)
		}
	})
}

// Nothing is written before both venues were read whole, and a list that says what match.jsonl says is not written again.
func TestNothingIsWrittenFromHalfAListOrTwice(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		began := time.Now()
		all := quarters("eth", began.Add(2*time.Hour).Truncate(15*time.Minute), 1, 24*time.Hour, 12*time.Hour)
		v := &madeUpVenues{windows: all, fail: func(at time.Time, url string) bool {
			return strings.Contains(url, "poly") && at.Before(began.Add(20*time.Minute))
		}}
		out := watch(t, v, time.Hour, nil)
		if at := out.first["0xETH0-up KXAETH0-W-1 near"]; out.lists != 1 || at.Before(began.Add(20*time.Minute)) {
			t.Fatalf("%d lists, the first after %s", out.lists, at.Sub(began))
		}
		again := watch(t, &madeUpVenues{windows: all}, 20*time.Minute, func(w *Watch) { w.Before = out.rows })
		if again.lists != 0 {
			t.Fatalf("a list that did not change was written %d times", again.lists)
		}
	})
}

// A stored answer counts at once after a start and with every list, without a look for candidates. One that comes
// while Watch runs is on the list with the next news.
func TestAnswersOfAJudgeReachTheListWithoutAWholeRun(t *testing.T) {
	polys, kalshis := ipoPair()
	quick := func(answers *Answers) Result {
		result, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Answers: answers, Quick: true, Judge: failIfAsked{t}})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	if got := quick(nil); len(got.Rows)+len(got.Waiting) != 0 {
		t.Fatalf("without an answer: %+v", got)
	}
	answers := answered(t, polys, kalshis, Verdict{Kind: "same", YesOutcome: 0, By: "model:made-up"})
	whole, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: madeUpSealed(t), Answers: answers})
	if err != nil || len(whole.Rows) == 0 {
		t.Fatalf("%d rows, error %v", len(whole.Rows), err)
	}
	if got := quick(answers); !slices.Equal(got.Rows, whole.Rows) {
		t.Fatalf("quick gives %v, a whole run %v", sides(got.Rows), sides(whole.Rows))
	}
}
