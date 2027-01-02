// Sources: where raw files lie, how a key is read, which tables a stream feeds and by which SQL.
//
// A source is one folder of raw files in the recorders' line format (`apps/tape/README.md`,
// "Format") with the SQL that turns its lines into rows. Everything that differs between the
// sources of the contract stands here: nothing else in the loader names a source.
//
//	tape       tape/v1/   Kalshi's sockets, heard by two nodes (apps/tape)
//	coins      live/v1/   Kraken and Bitstamp (apps/tape, `tape coins`)
//	poly       poly/v1/   Polymarket's twins of Kalshi's markets (apps/tape, `tape poly`)
//	reference  rest/v1/   what Kalshi tells only over REST (apps/lake/reference)
//	past       rest/v1/   past trades and candles, the streams `past-*` (apps/lake/past)
//	bots       lake/v1/   what our own bots wrote down (packages/live/src/jobs/bot-records.ts)
//
// Several sources can fill one table of the lake: `notes` all of them, `trades` two. Each has
// its own SQL and its own rule of what is kept shut, and the table is made once (`loader.tables`).
package main

import (
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// A recorder starts a new file every five minutes of the clock (`segmentLength` in apps/tape).
const slotLength = uint64(5 * time.Minute)

// table is a table of the lake as one source fills it. `order`, `book`, `whole` and `same` belong
// to the table and are the same in every source that fills it: sources_test.go.
type table struct {
	name string
	// The file of ../sql with its SELECT, without `.sql`. Empty: the table's name.
	sql string
	// The columns that a fast table is sorted by: market, then time.
	order string
	// The whole order book. It is far larger than the rest, so fewer days of it lie on the
	// fast disk (`settings.fastBookDays`).
	book bool
	// Small, and the loader itself reads all of it: every day stays on the fast disk.
	whole bool
	// The columns that tell the rows of one line apart. Empty: a line gives one row.
	parts string
	// Only for a table whose stream is loaded from every node (`everyNode`): SQL that is the
	// same for every node's row of one thing. The view `<name>` then gives one row of each, the
	// one that was received first, and `<name>_heard` every node's row: tables.go, `viewsOf`.
	same string

	// What is kept shut: SQL over the table's columns, which seal.go puts together.
	//
	// The series a row belongs to, '' for none.
	series []string
	// The row's texts that can name another market than its own, or its own where no column has it: a whole
	// message, and `extra`, where every field lies that is new. Each series of the list is looked for in them.
	texts []string
	// 1 for a row that is shut whatever the list says.
	always string
	// 1 for a row whose market nobody can tell. It is shut when a line of the list touches its file.
	untold string
	// Polymarket: an array of the ids (`condition_id`, `asset_id`) that the row names. It is shut
	// as the Kalshi markets are whose twins they are, and like `untold` when no id has a twin.
	ids string
	// Polymarket: ids in a text of the row that do not say whose it is. A twin of one that is shut shuts the row
	// too, and one that is open opens nothing.
	moreIDs string
	// Polymarket, for a table whose row names its markets only in a text: 1 for a row that is
	// told only when it names an id and every id that it names has a twin. Any other row of the
	// table is open when nothing else shuts it.
	everyID string
}

// file is the name of the SELECT in ../sql.
func (t table) file() string {
	if t.sql != "" {
		return t.sql
	}
	return t.name
}

type source struct {
	name   string
	bucket string
	// The key up to `node=` or `date=`.
	prefix string
	// Two sources can share a prefix: which streams are this one's, and the same as SQL over
	// `stream`. Empty: all of them.
	holds    func(stream string) bool
	holdsSQL string
	// The recorders that write the same streams. Empty: the key has no `node=`.
	nodes []string
	// Files of the time before the source had nodes: their key has no `node=`, and they stand beside the nodes'
	// files as those of a node without a name.
	bare bool
	// For a source with nodes, SQL over `{body}`, a frame: what is the same for one message on every node, and 1 for
	// an answer to a recorder's command (fill.go). Empty: the whole frame, and none.
	content, talk string
	// 1 for a frame that the sender packs for each connection by itself, so that no two nodes have the same one. It is
	// taken from another node only for the time between two messages of the picked one.
	packed string
	// Which streams have such frames.
	packs func(stream string) bool
	// What the column `node` says for a source without nodes.
	label string
	// The files of ../sql that make the functions and views over `raw_lines` that the tables' files
	// read, in this order.
	frames []string
	tables []table
	// The tables that a stream's lines go to. What a line of another table does in a stream is
	// seen: it is no row then, and the file is not loaded.
	feeds func(stream string) []string
	// Whether the files of every node are loaded, and not those of one node for each hour. The
	// contract: "Trades of both are joined by `trade_id`". So the rows of `trades` are there once
	// for each node that heard the trade, and its view joins them: `table.same`. nil: no stream.
	all func(stream string) bool
	// SQL over a worker's database: how many things the lines of a file hold that have to come
	// out as rows, for a source whose lines are lists of things (`part`). Empty: a line is one thing.
	things string
	// The stream that says what other streams of the source mean: its files are loaded first.
	first string
	// The first UTC day that has files.
	since time.Time
	// What fits the names of the streams of a source that is not live, for S3: `backlogDays` in pass.go.
	streams string
	// Recorded while it happens: a row's time of receipt is then a moment that it tells of, and
	// seal.go shuts by it too. Not so for a source that fetches the past.
	live bool
	// Raised when ../sql gives other rows for the same lines of this source, or when `sealedRow`
	// (seal.go) sorts them otherwise. The loader then converts every file of it again, newest
	// first. sql_test.go fails when ../sql changes, until somebody has said here whether rows change.
	conversion int
	// The same for single streams, where nothing changed for the others: they are not converted again. nil: none.
	// A raise of `conversion` has to go past every number here.
	streamConversion func(stream string) int
	// The first conversion that sorted rows as today's does. Nobody reads a row of an older one until its file is
	// converted again (hidden.go). Raise it with `conversion` when `sealedRow` shuts more than it did.
	sorts int
}

// everyNode says whether the files of every node are loaded.
func (s *source) everyNode(stream string) bool { return s.all != nil && s.all(stream) }

func (s *source) table(name string) table {
	for _, one := range s.tables {
		if one.name == name {
			return one
		}
	}
	panic("no table " + name + " in the source " + s.name)
}

// twins says whether rows of the source are kept shut by the Kalshi markets whose twins they name.
func (s *source) twins() bool {
	for _, t := range s.tables {
		if t.ids != "" {
			return true
		}
	}
	return false
}

// named says whether the source can hold a market of Kalshi or a twin of one. Every row of a source
// that cannot is open, and there is nothing to sort again.
func (s *source) named() bool {
	for _, t := range s.tables {
		if len(t.series) > 0 || len(t.texts) > 0 || t.untold != "" || t.always != "" || t.ids != "" {
			return true
		}
	}
	return false
}

// names gives the tables' names, for a source whose streams can all feed all of them.
func names(tables []table) []string {
	var all []string
	for _, t := range tables {
		all = append(all, t.name)
	}
	return all
}

// tables gives every table of the lake once, whatever number of sources fill it.
func (l *loader) tables() []table {
	var all []table
	seen := map[string]bool{}
	for _, s := range l.sources {
		for _, t := range s.tables {
			if !seen[t.name] {
				seen[t.name] = true
				all = append(all, t)
			}
		}
	}
	return all
}

var byTicker = []string{"splitByChar('-', ticker)[1]"}

// For `untold`, in a table whose every row has to say its market: Kalshi gave the field another name.
const noTicker = "ticker = ''"

var (
	extraOnly    = []string{"extra"}
	bodyAndExtra = []string{"body", "extra"}
)

const notesOrder = "stream, recv_ns"

// Which trade a row is, whoever heard it: the view `trades` joins by it. `ts_ms` is Kalshi's own
// time of the trade and the same on every node and over REST: with it among the columns a question
// by the time of a trade is answered before the rows are joined. A trade without an id cannot be
// joined, and every node's row of it stays.
var tradesTable = table{name: "trades", order: "ticker, recv_ns", series: byTicker, texts: extraOnly, untold: noTicker,
	same: "ticker, trade_id, ts_ms, if(trade_id = '', (toString(src_key), src_line), ('', toUInt32(0)))"}

// The tape.

// withoutMarkets are the streams that can hold no line of a market that is kept shut: the index
// and the perpetual futures. A stream that nobody knows can.
var withoutMarkets = []string{"index", "index-5hz", "perps", "perps-books"}

func tapeTables() []table {
	return []table{
		{name: "book_changes", order: "ticker, recv_ns", book: true, series: byTicker, texts: extraOnly, untold: noTicker},
		{name: "book_full", order: "ticker, recv_ns", book: true, series: byTicker, texts: extraOnly, untold: noTicker},
		tradesTable,
		{name: "quotes", order: "ticker, recv_ns", series: byTicker, texts: extraOnly, untold: noTicker},
		// `body` is the whole message. That of a combo names the markets it is made of, and what
		// it says of one is what that market came to.
		{name: "life", order: "ticker, recv_ns", series: []string{
			"ifNull(series, '')", "splitByChar('-', ticker)[1]", "splitByChar('-', ifNull(event_ticker, ''))[1]"},
			texts: bodyAndExtra},
		{name: "index_1s", order: "index_id, recv_ns"},
		{name: "index_5hz", order: "index_id, recv_ns"},
		{name: "perp_changes", order: "ticker, recv_ns", book: true, series: byTicker, texts: extraOnly},
		{name: "perp_full", order: "ticker, recv_ns", book: true, series: byTicker, texts: extraOnly},
		{name: "perp_trades", order: "ticker, recv_ns", series: byTicker, texts: extraOnly},
		{name: "perp_quotes", order: "ticker, recv_ns", series: byTicker, texts: extraOnly},
		// `body` is the whole line, the recorder's own or a message of Kalshi. Every series that a
		// message names shuts it. A line that nobody could read and that names no market of its own
		// can be the half of a frame with a price. The recorder's own notes hold no price and stay
		// open, whatever they name: a reader of books needs every `gap` and `connected`. So do
		// Kalshi's answers to commands that name no market.
		{name: "notes", order: notesOrder,
			series: []string{"splitByChar('-', JSONExtractString(body, 'msg', 'market_ticker'))[1]"},
			texts:  []string{"if(JSONExtractString(body, 'type') = 'tape', '', body)"},
			untold: fmt.Sprintf(`(JSONExtractString(body, 'msg', 'market_ticker') = '' AND stream NOT IN (%s)
            AND event IN ('lake: unreadable', 'lake: unknown type', 'lake: inexact number'))`, texts(withoutMarkets))},
	}
}

// ../sql/README.md, "How to run it".
func tapeFeeds(stream string) []string {
	switch {
	case strings.HasPrefix(stream, "books-"):
		return []string{"book_changes", "book_full", "notes"}
	case stream == "trades":
		return []string{"trades", "notes"}
	case stream == "ticker":
		return []string{"quotes", "notes"}
	case stream == "life", stream == "life-combos", stream == "life-cover":
		return []string{"life", "notes"}
	case stream == "index":
		return []string{"index_1s", "notes"}
	case stream == "index-5hz":
		return []string{"index_5hz", "notes"}
	case stream == "perps-books":
		return []string{"perp_changes", "perp_full", "notes"}
	case stream == "perps":
		return []string{"perp_trades", "perp_quotes", "life", "notes"}
	}
	return []string{"notes"}
}

// Kraken and Bitstamp. Spot prices: no market of Kalshi is in any line, so nothing is kept shut.
// What a line is decides its table, not its stream (../sql/under_frames.sql).
func coinTables() []table {
	return []table{
		{name: "under_book", order: "stream, recv_ns, src_line, part, level", book: true, parts: "part, level, side"},
		{name: "under_orders", order: "stream, recv_ns, src_line, part", book: true, parts: "part, side"},
		{name: "under_trades", order: "stream, recv_ns, src_line, part", parts: "part"},
		{name: "notes", sql: "under_notes", order: notesOrder},
	}
}

// Polymarket. What an event is decides its table, not its stream (../sql/poly_frames.sql).

// Every id that a text names: a market (`condition_id`) is 0x and 64 digits, one outcome of it
// (`asset_id`) a number of up to 78.
const idsInBody = `extractAll(%s, '0x[0-9a-fA-F]{64}|[0-9]{20,78}')`

func polyTables() []table {
	const ids = "[condition_id, asset_id]"
	inText := func(column string) string { return fmt.Sprintf(idsInBody, column) }
	// The recorder's own notes say what it did and hold nothing of a market but its ids. Two of them
	// are a text of Polymarket, whole, and `PONG` is its answer to a ping.
	const told = `((JSONExtractString(body, 'type') != 'tape' AND event != 'PONG') OR event IN ('answer', 'unreadable'))`
	return []table{
		{name: "poly_book_changes", order: "asset_id, recv_ns, src_line, part", book: true, parts: "part, change", ids: ids, moreIDs: inText("extra"), texts: extraOnly},
		{name: "poly_book_full", order: "asset_id, recv_ns, src_line, part", book: true, parts: "part", ids: ids, moreIDs: inText("extra"), texts: extraOnly},
		{name: "poly_trades", order: "asset_id, recv_ns, src_line, part", parts: "part", ids: ids, moreIDs: inText("extra"), texts: extraOnly},
		{name: "poly_quotes", order: "asset_id, recv_ns, src_line, part", parts: "part", ids: ids, moreIDs: inText("extra"), texts: extraOnly},
		// `body` is the whole event, and can name other markets than its own.
		{name: "poly_life", order: "condition_id, recv_ns, src_line, part", parts: "part",
			ids: "arrayConcat([condition_id, asset_id], asset_ids, " + inText("body") + ")", texts: bodyAndExtra},
		// One event can hold markets of which only some are shut, and `event` is the same text in the
		// rows of all of them: without its markets, so without a word about one of them.
		{name: "poly_markets", order: "condition_id, recv_ns, src_line, part, event_no, market_no", parts: "part, event_no, market_no",
			ids: "arrayConcat([condition_id], asset_ids, " + inText("body") + ", " + inText("event") + ")", texts: []string{"body", "event", "extra"}},
		// Which Polymarket outcome is which side of which Kalshi market. Shut by that market.
		{name: "match", order: "condition_id, asset_id, recv_ns", whole: true,
			series: []string{"splitByChar('-', kalshi_ticker)[1]"}, texts: []string{"differs", "why", "checked_by", "extra"}},
		{name: "notes", sql: "poly_notes", order: notesOrder, parts: "extra",
			texts:  []string{"if(" + told + ", body, '')"},
			untold: "event = 'lake: unreadable'", ids: "if(" + told + ", " + inText("body") + ", [])", everyID: told},
	}
}

// The recorder of Kalshi's reference data. Kalshi writes one object on each line, and the column
// `body` has it whole. What a line is decides its table (../sql/ref_frames.sql).
//
// A milestone and its live data have no market in a column. A field that nobody knows can hold one in a form that no
// search finds, so such a row is shut until ../sql has a column for it. Live data names only its milestone: the
// recorder writes that one's events beside it (`event_tickers` in `extra`), and without them nobody can tell.
func referenceTables() []table {
	return []table{
		{name: "ref_series", order: "ticker, recv_ns", series: byTicker, texts: bodyAndExtra},
		{name: "ref_events", order: "event_ticker, recv_ns", series: []string{"splitByChar('-', event_ticker)[1]", "series_ticker"}, texts: bodyAndExtra},
		{name: "ref_markets", order: "ticker, recv_ns", series: []string{"series"}, texts: bodyAndExtra},
		{name: "ref_milestones", order: "id, recv_ns", texts: bodyAndExtra, untold: "extra != '{}'"},
		{name: "ref_live", order: "milestone_id, recv_ns", texts: bodyAndExtra,
			untold: "empty(JSONExtract(extra, 'event_tickers', 'Array(String)')) OR JSONExtractKeys(extra) != ['event_tickers']"},
		{name: "notes", sql: "ref_notes", order: notesOrder, always: "NOT ref_open_note(event)"},
	}
}

func referenceFeeds(stream string) []string {
	// `streamOf` in apps/lake/reference/lists.go.
	if table, known := map[string]string{"series": "ref_series", "events": "ref_events", "markets": "ref_markets",
		"milestones": "ref_milestones", "live": "ref_live"}[stream]; known {
		return []string{table, "notes"}
	}
	return names(referenceTables())
}

// The walk through Kalshi's past.
const isPast = "past-"

func pastTables() []table {
	// Whose market or moment nobody can tell: the time of receipt says nothing here, and a moment
	// later than `touches` looks for would stay open when a new line of the list comes.
	without := fmt.Sprintf("ticker = '' OR ts_ms = 0 OR ts_ms >= toInt64(intDiv(%s + %d, 1000000))", fileNs, uint64(pastReach))
	trades := tradesTable
	trades.sql, trades.untold = "past_trades", without
	return []table{
		trades,
		{name: "candles_1m", sql: "past_candles", order: "ticker, ts_ms", series: byTicker, texts: extraOnly, untold: without},
		// The walk's own notes name markets and hold nothing of them. Any other line here is one that no
		// table could take.
		{name: "notes", sql: "past_notes", order: notesOrder, untold: "JSONExtractString(body, 'type') != 'tape'"},
	}
}

func pastFeeds(stream string) []string {
	switch stream {
	case "past-trades":
		return []string{"trades", "notes"}
	case "past-candles":
		return []string{"candles_1m", "notes"}
	}
	return []string{"notes"}
}

// Our own bots: their decisions, orders, fills and turns. Not in `open_tables` of door/door.sql, so held like the books.
func botTables() []table {
	// These hold settings and times, and nothing of a market. A run names the series that it trades.
	const noMarket = "kind IN ('run', 'limits', 'stop', 'frame', 'lost')"
	return []table{
		{name: "bot_log", order: "ticker, recv_ns", series: byTicker,
			texts:  []string{"if(" + noMarket + ", '', body)", "extra"},
			untold: "ticker = '' AND NOT " + noMarket},
		{name: "notes", sql: "bot_notes", order: notesOrder, untold: "JSONExtractString(body, 'type') != 'tape'"},
	}
}

func sources(set settings) []*source {
	all := []*source{
		{
			name: "tape", bucket: set.tapeBucket, prefix: "tape/v1/", nodes: set.nodes,
			frames: []string{"frames"}, tables: tapeTables(), feeds: tapeFeeds, since: set.since, live: true, conversion: 4, sorts: 4,
			// 5: the numbers of an index with more than eight decimals.
			streamConversion: func(stream string) int {
				if stream == "index" || stream == "index-5hz" {
					return 5
				}
				return 0
			},
			all: func(stream string) bool { return stream == "trades" },
			// `sid`, `seq` and `sending_ts_ms` stand beside `msg`.
			content: "JSONExtractString({body}, 'type'), JSONExtractRaw({body}, 'msg')",
			talk: `JSONExtractString({body}, 'type') IN ('subscribed', 'unsubscribed', 'ok', 'error',
    'cfbenchmarks_value_indexlist', 'cfbenchmarks_value_5hz_indexlist')`,
		},
		{
			name: "coins", bucket: set.marketBucket, prefix: "live/v1/", nodes: set.nodes, bare: true,
			frames: []string{"frames", "under_frames"}, tables: coinTables(), since: set.since, live: true,
			// Coinbase came after the first files. No row of an older file changed with it, so this stays 1.
			conversion: 1,
			// 2: the time of an order in the second half of a second.
			streamConversion: func(stream string) int {
				if strings.HasPrefix(stream, "bitstamp-") {
					return 2
				}
				return 0
			},
			// An exchange numbers the frames of one connection (`sequence_num`), or sends the same to all. The stamp of
			// a frame of Coinbase's futures is the connection's own too.
			content: "if(JSONHas({body}, 'sequence_num'), concat(JSONExtractString({body}, 'channel'), JSONExtractRaw({body}, 'events')), {body})",
			// Measured on 2 January 2027 with two connections at once: of Kraken, Bitstamp and the trades of Coinbase each
			// frame came on both, and nearly none of Coinbase's book.
			packed: "JSONExtractString({body}, 'channel') = 'l2_data' OR (JSONExtractString({body}, 'type') IN ('snapshot', 'l2update') AND JSONHas({body}, 'product_id'))",
			packs:  func(stream string) bool { return strings.HasPrefix(stream, "coinbase-") },
			talk: `JSONHas({body}, 'method') OR startsWith(JSONExtractString({body}, 'event'), 'bts:')
    OR JSONExtractString({body}, 'type') IN ('subscriptions', 'error') OR JSONExtractString({body}, 'channel') IN ('subscriptions', 'status')`,
			feeds: func(string) []string { return names(coinTables()) },
		},
		{
			name: "poly", bucket: set.marketBucket, prefix: "poly/v1/", first: matchStream,
			frames: []string{"frames", "under_frames", "poly_frames"}, tables: polyTables(), since: set.since, live: true, conversion: 2, sorts: 2,
			things: "SELECT count() AS n FROM poly_items",
			feeds:  func(string) []string { return names(polyTables()) },
		},
		{
			// Its recorder writes beside the tape: REFERENCE_BUCKET in terraform/live/lake/server/install.sh.
			name: "reference", bucket: set.tapeBucket, prefix: "rest/v1/", label: "rest",
			holds:    func(stream string) bool { return !strings.HasPrefix(stream, isPast) },
			holdsSQL: "NOT startsWith(%s, '" + isPast + "')",
			frames:   []string{"ref_frames"}, tables: referenceTables(), feeds: referenceFeeds, since: set.since, live: true, conversion: 2, sorts: 2,
		},
		{
			name: "past", bucket: set.marketBucket, prefix: "rest/v1/", label: "rest",
			holds:    func(stream string) bool { return strings.HasPrefix(stream, isPast) },
			holdsSQL: "startsWith(%s, '" + isPast + "')",
			frames:   []string{"frames", "past_frames"}, tables: pastTables(), feeds: pastFeeds, since: set.pastSince, conversion: 2, sorts: 2,
			streams: isPast + "*",
		},
	}
	// A machine whose settings name no such bucket loads the rest.
	if set.documentsBucket == "" {
		return all
	}
	return append(all, &source{
		name: "bots", bucket: set.documentsBucket, prefix: "lake/v1/", label: "bot",
		frames: []string{"frames", "bot_frames"}, tables: botTables(), since: set.botsSince, live: true, conversion: 2, sorts: 2,
		feeds: func(string) []string { return names(botTables()) },
	})
}

// The stream of `tape poly` with the rows of its match list (apps/tape/poly_match.go).
const matchStream = "poly-match"

// rows is SQL over `src_key`: 1 for a row of a file of this source.
func (s *source) rows() string {
	mine := fmt.Sprintf("startsWith(src_key, %s)", text(s.prefix))
	if s.holdsSQL != "" {
		mine += " AND " + fmt.Sprintf(s.holdsSQL, "extract(src_key, 'stream=([^/]+)')")
	}
	return mine
}

// rawFile is one file of a recorder in a bucket.
type rawFile struct {
	source *source
	key    string
	etag   string
	size   int64
	node   string
	// The UTC day and hour of the folder.
	day    string
	hour   int
	stream string
	// The file's name: the receive time of its first line.
	ns uint64
	// Left by a crash: its zstd stream has no end.
	cut bool
	// Not compressed. Only made-up files are.
	plain bool
}

var keyForm = regexp.MustCompile(`^(?:node=([A-Za-z0-9_-]+)/)?date=(\d{4}-\d{2}-\d{2})/hour=(\d{2})/stream=([A-Za-z0-9_.-]+)/(\d{1,20})(\.cut)?\.tsv(\.zst)?$`)

// parse reads a key of this source. false: the key is no raw file, and is left alone.
func (s *source) parse(key string) (rawFile, bool) {
	rest, found := strings.CutPrefix(key, s.prefix)
	if !found {
		return rawFile{}, false
	}
	parts := keyForm.FindStringSubmatch(rest)
	if parts == nil || (parts[1] == "" && len(s.nodes) > 0 && !s.bare) || (parts[1] != "" && len(s.nodes) == 0) {
		return rawFile{}, false
	}
	if _, err := time.Parse(time.DateOnly, parts[2]); err != nil {
		return rawFile{}, false
	}
	hour, _ := strconv.Atoi(parts[3])
	ns, err := strconv.ParseUint(parts[5], 10, 64)
	if err != nil || hour > 23 || (s.holds != nil && !s.holds(parts[4])) {
		return rawFile{}, false
	}
	return rawFile{source: s, key: key, node: parts[1], day: parts[2], hour: hour, stream: parts[4],
		ns: ns, cut: parts[6] != "", plain: parts[7] == ""}, true
}

// label is what the column `node` says of the file's rows.
func (f rawFile) label() string {
	if f.node != "" {
		return f.node
	}
	return f.source.label
}

// conversion is the number in the version of this file (`source.conversion`).
func (f rawFile) conversion() int {
	if f.source.streamConversion != nil {
		return max(f.source.conversion, f.source.streamConversion(f.stream))
	}
	return f.source.conversion
}

func (f rawFile) slot() uint64 { return f.ns / slotLength }

// unit names the stream and hour that a file belongs to: one node is picked for each. Two sources
// can have a stream of the same name, so one that is not the tape says which it is.
func (f rawFile) unit() string {
	stream := f.stream
	if len(f.source.nodes) == 0 || f.source.bare {
		stream = f.source.name + "/" + stream
	}
	return fmt.Sprintf("%s %02d %s", f.day, f.hour, stream)
}

// partition is the fast tables' name for the file's day.
func (f rawFile) partition() string { return strings.ReplaceAll(f.day, "-", "") }

// lakeKey is where the rows of one table from this file lie as Parquet. `kind` is `v1` or
// `v1-sealed`. The name has the stream and the node, because several streams feed one table and their
// files can have the same name, and the source too where it is not the tape (`coins`, `coins-a`).
func (f rawFile) lakeKey(kind, table string) string {
	name := f.stream + "." + f.node
	if f.node == "" {
		name = f.stream + "." + f.source.name
	} else if f.source.bare {
		name = f.stream + "." + f.source.name + "-" + f.node
	}
	name += "." + strconv.FormatUint(f.ns, 10)
	if f.cut {
		name += ".cut"
	}
	return fmt.Sprintf("%s/%s/date=%s/hour=%02d/%s.parquet", kind, table, f.day, f.hour, name)
}

func newestFirst(files []rawFile) {
	sort.Slice(files, func(i, j int) bool {
		if files[i].ns != files[j].ns {
			return files[i].ns > files[j].ns
		}
		return files[i].key < files[j].key
	})
}
