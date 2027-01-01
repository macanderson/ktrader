package match

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// The lists of both venues, read from their public APIs without a key. Only names, rules, times and volume
// are decoded: a price has no field here.

const (
	// PolyURL is Polymarket's list of events. https://docs.polymarket.com: `GET /events/keyset`.
	PolyURL = "https://gamma-api.polymarket.com"
	// KalshiURL is Kalshi's public market data. https://docs.kalshi.com: `GET /events`.
	KalshiURL = "https://api.elections.kalshi.com/trade-api/v2"

	polyPage   = 100
	kalshiPage = 200
	// kalshiPause is the time between two pages. The address has one budget for everybody behind it.
	kalshiPause = time.Second
	// longestWait caps the wait after "too many requests", which doubles from one second.
	longestWait = 30 * time.Second
	triesAPage  = 8
)

// Source is where the lists come from. The zero value reads the real venues.
type Source struct {
	Client    *http.Client
	PolyURL   string
	KalshiURL string
	// Pause waits. Nil waits on the clock. A test passes one that does not.
	Pause func(ctx context.Context, d time.Duration) error
}

func (s Source) pause(ctx context.Context, d time.Duration) error {
	if s.Pause != nil {
		return s.Pause(ctx, d)
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

// get reads one page as JSON. After "too many requests" it waits and asks again, each time twice as long:
// the limit is kept, not worked around.
func (s Source) get(ctx context.Context, address string, into any) error {
	client := s.Client
	if client == nil {
		client = http.DefaultClient
	}
	wait := time.Second
	for try := 1; ; try++ {
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
		if err != nil {
			return err
		}
		// No Accept-Encoding here: Go then asks for gzip by itself and unpacks it. Polymarket answers 406 without gzip.
		response, err := client.Do(request)
		if err != nil {
			return err
		}
		body, err := io.ReadAll(response.Body)
		response.Body.Close()
		if err != nil {
			return err
		}
		if response.StatusCode == http.StatusTooManyRequests && try < triesAPage {
			if err := s.pause(ctx, wait); err != nil {
				return err
			}
			wait = min(wait*2, longestWait)
			continue
		}
		if response.StatusCode != http.StatusOK {
			return fmt.Errorf("%s answered %d", strings.SplitN(address, "?", 2)[0], response.StatusCode)
		}
		return json.Unmarshal(body, into)
	}
}

type polyEvent struct {
	Slug  string `json:"slug"`
	Title string `json:"title"`
	Tags  []struct {
		Slug string `json:"slug"`
	} `json:"tags"`
	Markets []struct {
		ConditionID    string `json:"conditionId"`
		Slug           string `json:"slug"`
		Question       string `json:"question"`
		Description    string `json:"description"`
		GroupItemTitle string `json:"groupItemTitle"`
		// Outcomes and ClobTokenIDs are JSON lists inside a string.
		Outcomes     string      `json:"outcomes"`
		ClobTokenIDs string      `json:"clobTokenIds"`
		Opened       string      `json:"startDate"`
		Start        string      `json:"eventStartTime"`
		End          string      `json:"endDate"`
		SportsType   string      `json:"sportsMarketType"`
		Line         json.Number `json:"line"`
		Closed       bool        `json:"closed"`
	} `json:"markets"`
}

// polysOf turns an event into its open markets. One without tokens cannot be recorded and is left out.
func polysOf(e polyEvent) []Poly {
	tags := make([]string, 0, len(e.Tags))
	for _, tag := range e.Tags {
		tags = append(tags, tag.Slug)
	}
	var out []Poly
	for _, m := range e.Markets {
		var outcomes, assets []string
		if m.Closed || json.Unmarshal([]byte(m.Outcomes), &outcomes) != nil || json.Unmarshal([]byte(m.ClobTokenIDs), &assets) != nil {
			continue
		}
		if m.ConditionID == "" || len(outcomes) == 0 || len(outcomes) != len(assets) {
			continue
		}
		opened, _ := time.Parse(time.RFC3339, m.Opened)
		start, _ := time.Parse(time.RFC3339, m.Start)
		end, _ := time.Parse(time.RFC3339, m.End)
		out = append(out, Poly{
			EventSlug: e.Slug, EventTitle: e.Title, Tags: tags,
			ConditionID: m.ConditionID, Slug: m.Slug, Question: m.Question, Description: m.Description, GroupItemTitle: m.GroupItemTitle,
			Outcomes: outcomes, Assets: assets, Opened: opened, Start: start, End: end, SportsType: m.SportsType, Line: m.Line.String(),
		})
	}
	return out
}

// ListPoly reads every open market of Polymarket.
func (s Source) ListPoly(ctx context.Context) ([]Poly, error) {
	base := s.PolyURL
	if base == "" {
		base = PolyURL
	}
	var all []Poly
	cursor := ""
	for {
		query := url.Values{"closed": {"false"}, "limit": {fmt.Sprint(polyPage)}}
		if cursor != "" {
			query.Set("after_cursor", cursor)
		}
		var page struct {
			Events []polyEvent `json:"events"`
			Next   string      `json:"next_cursor"`
		}
		if err := s.get(ctx, base+"/events/keyset?"+query.Encode(), &page); err != nil {
			return nil, fmt.Errorf("Polymarket's list: %w", err)
		}
		for _, e := range page.Events {
			all = append(all, polysOf(e)...)
		}
		if page.Next == "" || len(page.Events) == 0 {
			return all, nil
		}
		cursor = page.Next
	}
}

type kalshiEvent struct {
	EventTicker string `json:"event_ticker"`
	Category    string `json:"category"`
	Title       string `json:"title"`
	SubTitle    string `json:"sub_title"`
	Product     struct {
		Competition string `json:"competition"`
		Scope       string `json:"competition_scope"`
	} `json:"product_metadata"`
	Markets []struct {
		Ticker      string         `json:"ticker"`
		Status      string         `json:"status"`
		Title       string         `json:"title"`
		YesSubTitle string         `json:"yes_sub_title"`
		Rules       string         `json:"rules_primary"`
		StrikeType  string         `json:"strike_type"`
		Floor       json.Number    `json:"floor_strike"`
		Cap         json.Number    `json:"cap_strike"`
		Custom      map[string]any `json:"custom_strike"`
		Open        string         `json:"open_time"`
		Close       string         `json:"close_time"`
		Volume      string         `json:"volume_fp"`
		Volume24h   string         `json:"volume_24h_fp"`
	} `json:"markets"`
}

// kalshiOver are the values of a market's `status` after its trading has ended, of Kalshi's eight
// (https://docs.kalshi.com: initialized, inactive, active, closed, determined, disputed, amended, finalized).
// The list of open events nests such markets beside the open ones. A status that is not named here keeps its
// market: a paused one opens again, and a new word of Kalshi's must not empty the list.
var kalshiOver = map[string]bool{"closed": true, "determined": true, "disputed": true, "amended": true, "finalized": true}

// kalshisOf turns an event into its markets that can still trade.
func kalshisOf(e kalshiEvent) []Kalshi {
	var out []Kalshi
	for _, m := range e.Markets {
		open, _ := time.Parse(time.RFC3339, m.Open)
		closes, err := time.Parse(time.RFC3339, m.Close)
		if err != nil || m.Ticker == "" || kalshiOver[m.Status] {
			continue
		}
		city, _ := m.Custom["City"].(string)
		out = append(out, Kalshi{
			Ticker: m.Ticker, EventTicker: e.EventTicker, Category: e.Category, EventTitle: e.Title, EventSubTitle: e.SubTitle,
			Competition: e.Product.Competition, Scope: e.Product.Scope,
			Title: m.Title, YesSubTitle: m.YesSubTitle, Rules: m.Rules, StrikeType: m.StrikeType,
			Floor: m.Floor.String(), Cap: m.Cap.String(), City: city, Open: open, Close: closes,
			Volume: m.Volume, Volume24h: m.Volume24h,
		})
	}
	return out
}

// ListKalshi reads every market of Kalshi that can still trade and is not a combo: Kalshi's list of events has
// no combos, and kalshisOf leaves out the markets of an open event that are over.
func (s Source) ListKalshi(ctx context.Context) ([]Kalshi, error) {
	base := s.KalshiURL
	if base == "" {
		base = KalshiURL
	}
	var all []Kalshi
	cursor := ""
	for {
		query := url.Values{"status": {"open"}, "with_nested_markets": {"true"}, "limit": {fmt.Sprint(kalshiPage)}}
		if cursor != "" {
			query.Set("cursor", cursor)
		}
		var page struct {
			Events []kalshiEvent `json:"events"`
			Cursor string        `json:"cursor"`
		}
		if err := s.get(ctx, base+"/events?"+query.Encode(), &page); err != nil {
			return nil, fmt.Errorf("Kalshi's list: %w", err)
		}
		for _, e := range page.Events {
			all = append(all, kalshisOf(e)...)
		}
		if page.Cursor == "" || len(page.Events) == 0 {
			return all, nil
		}
		cursor = page.Cursor
		if err := s.pause(ctx, kalshiPause); err != nil {
			return nil, err
		}
	}
}

// ReadPolyFile reads Polymarket's events from a file with one event of the API on each line: a list that was
// saved, so that a run can be repeated on the same markets.
func ReadPolyFile(path string) ([]Poly, error) {
	var all []Poly
	err := eachLine(path, func(line []byte) error {
		var e polyEvent
		if err := json.Unmarshal(line, &e); err != nil {
			return err
		}
		all = append(all, polysOf(e)...)
		return nil
	})
	return all, err
}

// ReadKalshiFile reads Kalshi's events, with their markets nested, from a file with one event on each line.
func ReadKalshiFile(path string) ([]Kalshi, error) {
	var all []Kalshi
	err := eachLine(path, func(line []byte) error {
		var e kalshiEvent
		if err := json.Unmarshal(line, &e); err != nil {
			return err
		}
		all = append(all, kalshisOf(e)...)
		return nil
	})
	return all, err
}

func eachLine(path string, each func([]byte) error) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	lines := bufio.NewScanner(file)
	lines.Buffer(make([]byte, 1<<20), 1<<28)
	for n := 1; lines.Scan(); n++ {
		if len(lines.Bytes()) == 0 {
			continue
		}
		if err := each(lines.Bytes()); err != nil {
			return fmt.Errorf("%s line %d: %w", path, n, err)
		}
	}
	return lines.Err()
}
