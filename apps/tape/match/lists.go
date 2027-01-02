package match

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"
)

// The lists of both venues, read from their public APIs without a key. Only names, rules, times and volume
// are decoded: a price has no field here. ask.go has how a page is asked for.

const (
	// PolyURL is Polymarket's list of events. https://docs.polymarket.com: `GET /events/keyset`.
	PolyURL = "https://gamma-api.polymarket.com"
	// KalshiURL is Kalshi's public market data. https://docs.kalshi.com: `GET /events`.
	KalshiURL = "https://api.elections.kalshi.com/trade-api/v2"

	polyPage   = 100
	kalshiPage = 200
	// newsPage is Kalshi's largest page of `GET /markets`. It costs as much as a small one.
	newsPage = 1000
	// eventsAtOnce is how many events one question names: the address stays below 4 kB.
	eventsAtOnce = 50
)

type polyTag struct {
	Slug string `json:"slug"`
}

type polyEvent struct {
	Slug    string       `json:"slug"`
	Title   string       `json:"title"`
	Tags    []polyTag    `json:"tags"`
	Markets []polyMarket `json:"markets"`
}

type polyMarket struct {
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
	var all []Poly
	err := s.polyPages(ctx, "/events/keyset", url.Values{}, func(page polyAnswer) int {
		for _, e := range page.Events {
			all = append(all, polysOf(e)...)
		}
		return len(page.Events)
	})
	return once(all, func(p Poly) string { return p.ConditionID }), err
}

// NewPoly reads the open markets of Polymarket that take orders since a moment after `since`. A market's own list
// names its event and, with `include_tag`, the event's tags. It is asked for by market and not by event because a new
// market also comes to an old event.
func (s Source) NewPoly(ctx context.Context, since time.Time) ([]Poly, error) {
	var all []Poly
	query := url.Values{"include_tag": {"true"}, "start_date_min": {since.UTC().Format(time.RFC3339)}}
	err := s.polyPages(ctx, "/markets/keyset", query, func(page polyAnswer) int {
		for _, m := range page.Markets {
			// Without its tags the never list cannot do all its work (BlockedPoly). The next whole list has them.
			if len(m.Events) == 0 || len(m.Tags) == 0 {
				continue
			}
			all = append(all, polysOf(polyEvent{Slug: m.Events[0].Slug, Title: m.Events[0].Title, Tags: m.Tags, Markets: []polyMarket{m.polyMarket}})...)
		}
		return len(page.Markets)
	})
	return once(all, func(p Poly) string { return p.ConditionID }), err
}

type polyAnswer struct {
	Events  []polyEvent `json:"events"`
	Markets []struct {
		polyMarket
		Tags   []polyTag   `json:"tags"`
		Events []polyEvent `json:"events"`
	} `json:"markets"`
	Next string `json:"next_cursor"`
}

// polyPages gives every page of a list to `each`, which says how many entries it had.
func (s Source) polyPages(ctx context.Context, path string, query url.Values, each func(polyAnswer) int) error {
	base := s.PolyURL
	if base == "" {
		base = PolyURL
	}
	query.Set("closed", "false")
	query.Set("limit", fmt.Sprint(polyPage))
	for {
		var page polyAnswer
		if err := s.get(ctx, nil, base+path+"?"+query.Encode(), &page); err != nil {
			return fmt.Errorf("Polymarket's list: %w", err)
		}
		if each(page) == 0 || page.Next == "" {
			return nil
		}
		query.Set("after_cursor", page.Next)
	}
}

// once keeps the last of several entries with one key, at the place of the first. A list that changes while its pages
// are read names a market twice, and two would look like two twins of one token, which is none (byRules).
func once[T any](all []T, key func(T) string) []T {
	at := make(map[string]int, len(all))
	kept := all[:0]
	for _, one := range all {
		if i, twice := at[key(one)]; twice {
			kept[i] = one
			continue
		}
		at[key(one)] = len(kept)
		kept = append(kept, one)
	}
	return kept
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

// ListKalshi reads every market of Kalshi that can still trade and is no combo: Kalshi's list of events has no
// combos, and kalshisOf leaves out the markets of an open event that are over.
//
// Events that are not open yet come too. Kalshi makes a 15-minute window 12 hours and more before it opens, so its row
// stands in the list long before the recorder needs it. They are read first: an event that opens in between is then
// in both, and the other way round it would be in neither.
func (s Source) ListKalshi(ctx context.Context) ([]Kalshi, error) {
	if s.Pace == nil {
		s.Pace = &Pace{}
	}
	var all []Kalshi
	for _, status := range []string{"unopened", "open"} {
		some, err := s.kalshiEvents(ctx, url.Values{"status": {status}})
		if err != nil {
			return nil, err
		}
		all = append(all, some...)
	}
	return once(all, func(k Kalshi) string { return k.Ticker }), nil
}

// NewKalshi reads the markets that Kalshi made since `since` and that `known` does not know, without combos. The list
// of new markets names no category and no league, so their events are asked for by name.
func (s Source) NewKalshi(ctx context.Context, since time.Time, known func(ticker string) bool) ([]Kalshi, error) {
	if s.Pace == nil {
		s.Pace = &Pace{}
	}
	var events []string
	named := map[string]bool{}
	err := s.kalshiPages(ctx, "/markets", url.Values{"min_created_ts": {fmt.Sprint(since.Unix())}, "mve_filter": {"exclude"}, "limit": {fmt.Sprint(newsPage)}}, func(page kalshiAnswer) int {
		for _, m := range page.Markets {
			if !known(m.Ticker) && !kalshiOver[m.Status] && !named[m.EventTicker] {
				named[m.EventTicker] = true
				events = append(events, m.EventTicker)
			}
		}
		return len(page.Markets)
	})
	if err != nil {
		return nil, err
	}
	var all []Kalshi
	for some := range slices.Chunk(events, eventsAtOnce) {
		found, err := s.kalshiEvents(ctx, url.Values{"tickers": {strings.Join(some, ",")}})
		if err != nil {
			return nil, err
		}
		all = append(all, found...)
	}
	return once(all, func(k Kalshi) string { return k.Ticker }), nil
}

type kalshiAnswer struct {
	Events  []kalshiEvent `json:"events"`
	Markets []struct {
		Ticker      string `json:"ticker"`
		EventTicker string `json:"event_ticker"`
		Status      string `json:"status"`
	} `json:"markets"`
	Cursor string `json:"cursor"`
}

func (s Source) kalshiEvents(ctx context.Context, query url.Values) (all []Kalshi, err error) {
	query.Set("with_nested_markets", "true")
	query.Set("limit", fmt.Sprint(kalshiPage))
	err = s.kalshiPages(ctx, "/events", query, func(page kalshiAnswer) int {
		for _, e := range page.Events {
			all = append(all, kalshisOf(e)...)
		}
		return len(page.Events)
	})
	return all, err
}

// kalshiPages gives every page of a list to `each`, which says how many entries it had.
func (s Source) kalshiPages(ctx context.Context, path string, query url.Values, each func(kalshiAnswer) int) error {
	base := s.KalshiURL
	if base == "" {
		base = KalshiURL
	}
	for {
		var page kalshiAnswer
		if err := s.get(ctx, s.Pace, base+path+"?"+query.Encode(), &page); err != nil {
			return fmt.Errorf("Kalshi's list: %w", err)
		}
		if each(page) == 0 || page.Cursor == "" {
			return nil
		}
		query.Set("cursor", page.Cursor)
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
