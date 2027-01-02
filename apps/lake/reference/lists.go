// What is asked of Kalshi, and what a line holds.
//
// A line is `{"type":<kind>,"from":<path>,"sent_ms":<Kalshi's Date header>,"msg":<object>}`.
// `msg` is one object of Kalshi's answer, byte for byte: nothing is parsed, renamed or left
// out, so a field that Kalshi adds tomorrow is kept. `type` is "series", "event", "market",
// "milestone" or "live_data", and names the table `ref_*` that `../sql` makes of it. One of live data has
// `event_tickers` before `msg` as well (`liveLine`).
// What an answer holds beside its list and its cursor is kept too, in a note (`besideLine`).
//
// Sources, all of them documented at docs.kalshi.com/api-reference: `market/get-series-list`,
// `events/get-events`, `events/get-multivariate-events`, `market/get-markets`,
// `historical/get-historical-markets`, `milestone/get-milestones`,
// `live-data/get-multiple-live-data`.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"net/url"
	"slices"
	"strconv"
)

// list is one question to Kalshi. It is asked whole (`since` is empty), from the first page
// to the last, or only for what is newer than the last time (`since` names the parameter).
type list struct {
	// Key of its progress in the state file, and `list` in its notes.
	name string
	// `type` of each line.
	kind string
	path string
	// The array in Kalshi's answer.
	field string
	query url.Values
	since string
	// A whole list that is asked again every `REFERENCE_WHOLE_DAYS`. The archive is not: a
	// market in it does not change any more.
	again bool
}

// streamOf names the file stream of each kind of line.
var streamOf = map[string]string{
	"series": "series", "event": "events", "market": "markets", "milestone": "milestones", "live_data": "live",
}

func values(pairs ...string) url.Values {
	q := url.Values{}
	for i := 0; i+1 < len(pairs); i += 2 {
		q.Set(pairs[i], pairs[i+1])
	}
	return q
}

// The largest page of each list, from Kalshi's documentation.
var (
	seriesQuery    = values("include_product_metadata", "true", "include_volume", "true")
	eventsQuery    = values("limit", "200")
	marketsQuery   = values("limit", "1000")
	noCombosQuery  = values("limit", "1000", "mve_filter", "exclude")
	combosQuery    = values("limit", "1000", "mve_filter", "only")
	milestoneQuery = values("limit", "500")
)

// wholeLists are asked in this order: what is small and read most comes first, the
// millions of combos last.
var wholeLists = []list{
	{name: "series", kind: "series", path: "/series", field: "series", query: seriesQuery, again: true},
	{name: "events", kind: "event", path: "/events", field: "events", query: eventsQuery, again: true},
	{name: "markets", kind: "market", path: "/markets", field: "markets", query: noCombosQuery, again: true},
	{name: "milestones", kind: "milestone", path: "/milestones", field: "milestones", query: milestoneQuery, again: true},
	{name: "markets-combos", kind: "market", path: "/markets", field: "markets", query: combosQuery, again: true},
	{name: "events-combos", kind: "event", path: "/events/multivariate", field: "events", query: eventsQuery, again: true},
	// Markets that settled before Kalshi's historical cutoff are in no other list.
	{name: "markets-old", kind: "market", path: "/historical/markets", field: "markets", query: marketsQuery},
}

// changeLists are asked every round. `min_updated_ts` of the markets "tracks non-trading
// changes only". Whether it names a market that was only just made or only just settled, the
// documentation does not say, so those two are asked for by their own times.
//
// Combos are in `comboLists`: Kalshi makes up to 1.4 million of them an hour, and 4,000 other
// markets. When they stood in these lists too, one round took more than seven hours, and no
// result, strike or event of any other market came in all that time.
var changeLists = []list{
	{name: "series-changed", kind: "series", path: "/series", field: "series", query: seriesQuery, since: "min_updated_ts"},
	{name: "events-changed", kind: "event", path: "/events", field: "events", query: eventsQuery, since: "min_updated_ts"},
	{name: "markets-changed", kind: "market", path: "/markets", field: "markets", query: noCombosQuery, since: "min_updated_ts"},
	{name: "markets-new", kind: "market", path: "/markets", field: "markets", query: noCombosQuery, since: "min_created_ts"},
	{name: "markets-settled", kind: "market", path: "/markets", field: "markets", query: noCombosQuery, since: "min_settled_ts"},
	{name: "milestones-changed", kind: "milestone", path: "/milestones", field: "milestones", query: milestoneQuery, since: "min_updated_ts"},
}

// comboLists are asked in rounds of their own, which may be long. `min_updated_ts` cannot be
// asked for combos alone, so another change of a combo waits for the next whole pass: the tape
// has it at once (`life-combos`). Combo events have no such parameter either: a new one is
// found by the next whole pass, and its market by `combos-new`.
var comboLists = []list{
	{name: "combos-new", kind: "market", path: "/markets", field: "markets", query: combosQuery, since: "min_created_ts"},
	{name: "combos-settled", kind: "market", path: "/markets", field: "markets", query: combosQuery, since: "min_settled_ts"},
}

// Markets by name, for those that a trade names and no list gave. With `tickers` as the only
// filter Kalshi gives every match in one answer.
var (
	marketsByName    = list{name: "markets-named", kind: "market", path: "/markets", field: "markets", query: url.Values{}}
	oldMarketsByName = list{name: "markets-old-named", kind: "market", path: "/historical/markets", field: "markets", query: marketsQuery}
)

// page is one answer of Kalshi, cut into its objects.
type page struct {
	objects []json.RawMessage
	cursor  string
	// Every other field at the top of the answer, as sent. Nil when there is none.
	beside map[string]json.RawMessage
}

func readPage(body []byte, field string) (page, error) {
	var top map[string]json.RawMessage
	if err := json.Unmarshal(body, &top); err != nil {
		return page{}, fmt.Errorf("the answer is not a JSON object: %w", err)
	}
	var p page
	if raw, ok := top[field]; ok && !bytes.Equal(raw, []byte("null")) {
		if err := json.Unmarshal(raw, &p.objects); err != nil {
			return page{}, fmt.Errorf("%q is not a list: %w", field, err)
		}
	}
	if raw, ok := top["cursor"]; ok {
		// A cursor that is no text ends the list, as an empty one does.
		_ = json.Unmarshal(raw, &p.cursor)
	}
	delete(top, field)
	delete(top, "cursor")
	if len(top) > 0 {
		p.beside = top
	}
	return p, nil
}

// besideLine is the note that keeps what an answer held beside its list: a field that
// Kalshi adds to an answer tomorrow, or one that it sends only when asked (`milestones` of
// `GET /events`). The values stand as sent, the names in the order of the alphabet. Nil
// when there is nothing to keep.
//
// Nobody knows what such a field holds. It may be markets, sealed ones too, so this line goes
// to no open table: `ref_open_note` (../sql/ref_frames.sql) does not name it, and `/health` and the log give names of
// fields alone.
func besideLine(l list, query string, beside map[string]json.RawMessage) []byte {
	if len(beside) == 0 {
		return nil
	}
	out := []byte(`{"type":"tape","event":"unlisted","list":`)
	out = strconv.AppendQuote(out, l.name)
	out = append(out, `,"path":`...)
	out = strconv.AppendQuote(out, l.path)
	out = append(out, `,"query":`...)
	out = strconv.AppendQuote(out, query)
	out = append(out, `,"fields":{`...)
	for i, name := range slices.Sorted(maps.Keys(beside)) {
		if i > 0 {
			out = append(out, ',')
		}
		// A name can hold any character, so it is written as JSON writes it.
		quoted, _ := json.Marshal(name)
		out = append(append(out, quoted...), ':')
		out = append(out, tight(beside[name])...)
	}
	return append(out, "}}"...)
}

// tight takes line breaks out of an object: one inside it would end the line.
// `json.Compact` removes white space between tokens and nothing else.
func tight(object json.RawMessage) json.RawMessage {
	if bytes.ContainsAny(object, "\n\r") {
		var out bytes.Buffer
		if json.Compact(&out, object) == nil {
			return out.Bytes()
		}
	}
	return object
}

// line wraps one object, without its line breaks (`tight`).
func line(kind, from string, sent int64, object json.RawMessage) []byte {
	return lineWith(kind, from, sent, nil, object)
}

// liveLine is `line` for live data, which names no event of Kalshi. The milestone's are written before `msg`, as
// `event_tickers`: the lake keeps a row shut by the market that it is about, and has to be told (../sources.go).
func liveLine(from string, sent int64, events []string, object json.RawMessage) []byte {
	if events == nil {
		events = []string{}
	}
	named, _ := json.Marshal(events)
	return lineWith("live_data", from, sent, append([]byte(`,"event_tickers":`), named...), object)
}

func lineWith(kind, from string, sent int64, beside []byte, object json.RawMessage) []byte {
	object = tight(object)
	out := make([]byte, 0, len(object)+len(kind)+len(from)+len(beside)+48)
	out = append(out, `{"type":`...)
	out = strconv.AppendQuote(out, kind)
	out = append(out, `,"from":`...)
	out = strconv.AppendQuote(out, from)
	out = append(out, `,"sent_ms":`...)
	out = strconv.AppendInt(out, sent, 10)
	out = append(out, beside...)
	out = append(out, `,"msg":`...)
	out = append(out, object...)
	return append(out, '}')
}
