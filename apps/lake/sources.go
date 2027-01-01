// Sources: where raw files lie, how a key is read, and which tables a stream feeds.
//
// A source is one folder of raw files in the recorders' line format (`apps/tape/README.md`,
// "Format") with the SQL that turns its lines into rows. Today there is one, the tape. The
// others of the contract (`live/v1`, `poly/v1`, `rest/v1`) get an entry in `sources()` when
// their SQL is here: nothing else in the loader names a source.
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

type table struct {
	name string
	// The columns that a fast table is sorted by: market, then time.
	order string
	// The whole order book. It is far larger than the rest, so fewer days of it lie on the
	// fast disk (`settings.fastBookDays`).
	book bool
	// SQL over the table's columns: the series a row belongs to, '' for none. Empty: the table
	// names no market, so no row of it is sealed. seal.go reads it.
	series []string
	// SQL over the table's columns: an array of every series that the row's text names, for a
	// table whose rows carry a whole message that can name other markets than its own.
	named string
	// Only for a table whose stream is loaded from every node (`everyNode`): SQL that is the
	// same for every node's row of one thing. The view `<name>` then gives one row of each, the
	// one that was received first, and `<name>_heard` every node's row: tables.go, `viewsOf`.
	same string
}

type source struct {
	name   string
	bucket string
	// The key up to `node=` or `date=`.
	prefix string
	// The recorders that write the same streams. Empty: the key has no `node=`.
	nodes []string
	// The file of ../sql that makes the view `frames` over `raw_lines`.
	frames string
	tables []table
	// The first UTC day that has files.
	since time.Time
	// Recorded while it happens: a row's time of receipt is then a moment that it tells of, and
	// seal.go shuts by it too. Not so for a source that fetches the past.
	live bool
}

// feeds names the tables that a stream's lines go to: ../sql/README.md, "How to run it".
// Every non-empty line is one row of one of them.
func (s *source) feeds(stream string) []string {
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

// everyNode says whether the files of every node are loaded, and not those of one node for each
// hour. The contract: "Trades of both are joined by `trade_id`". So the rows of `trades` are
// there once for each node that heard the trade, and its view joins them: `table.same`.
func (s *source) everyNode(stream string) bool {
	return stream == "trades"
}

// withoutMarkets are the streams that can hold no line of a market that is kept shut: the index
// and the perpetual futures. A stream that nobody knows can.
var withoutMarkets = []string{"index", "index-5hz", "perps", "perps-books"}

func (s *source) table(name string) table {
	for _, one := range s.tables {
		if one.name == name {
			return one
		}
	}
	panic("no table " + name + " in the source " + s.name)
}

var byTicker = []string{"splitByChar('-', ticker)[1]"}

// For `named`: every series that the whole message of a row names.
const inBody = `arrayDistinct(extractAll(body, '\\bKX[A-Z0-9]+'))`

func tapeTables() []table {
	return []table{
		{name: "book_changes", order: "ticker, recv_ns", book: true, series: byTicker},
		{name: "book_full", order: "ticker, recv_ns", book: true, series: byTicker},
		// `ts_ms` is Kalshi's own time of the trade and the same on every node: with it among the
		// columns a question by the time of a trade is answered before the rows are joined. A
		// trade without an id cannot be joined, and every node's row of it stays.
		{name: "trades", order: "ticker, recv_ns", series: byTicker,
			same: "ticker, trade_id, ts_ms, if(trade_id = '', (toString(src_key), src_line), ('', toUInt32(0)))"},
		{name: "quotes", order: "ticker, recv_ns", series: byTicker},
		// `body` is the whole message. That of a combo names the markets it is made of, and what
		// it says of one is what that market came to.
		{name: "life", order: "ticker, recv_ns", series: []string{
			"ifNull(series, '')", "splitByChar('-', ticker)[1]", "splitByChar('-', ifNull(event_ticker, ''))[1]"},
			named: inBody},
		{name: "index_1s", order: "index_id, recv_ns"},
		{name: "index_5hz", order: "index_id, recv_ns"},
		{name: "perp_changes", order: "ticker, recv_ns", book: true, series: byTicker},
		{name: "perp_full", order: "ticker, recv_ns", book: true, series: byTicker},
		{name: "perp_trades", order: "ticker, recv_ns", series: byTicker},
		{name: "perp_quotes", order: "ticker, recv_ns", series: byTicker},
		// `body` is the whole line, the recorder's own or a message of Kalshi. seal.go, `sealedRow`,
		// has the rest of the rule.
		{name: "notes", order: "stream, recv_ns",
			series: []string{"splitByChar('-', JSONExtractString(body, 'msg', 'market_ticker'))[1]"},
			named:  "if(JSONExtractString(body, 'type') = 'tape', [], " + inBody + ")"},
	}
}

func sources(set settings) []*source {
	return []*source{{
		name: "tape", bucket: set.tapeBucket, prefix: "tape/v1/", nodes: set.nodes,
		frames: "frames.sql", tables: tapeTables(), since: set.since, live: true,
	}}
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
	if parts == nil || (parts[1] == "") != (len(s.nodes) == 0) {
		return rawFile{}, false
	}
	if _, err := time.Parse(time.DateOnly, parts[2]); err != nil {
		return rawFile{}, false
	}
	hour, _ := strconv.Atoi(parts[3])
	ns, err := strconv.ParseUint(parts[5], 10, 64)
	if err != nil || hour > 23 {
		return rawFile{}, false
	}
	return rawFile{source: s, key: key, node: parts[1], day: parts[2], hour: hour, stream: parts[4],
		ns: ns, cut: parts[6] != "", plain: parts[7] == ""}, true
}

func (f rawFile) slot() uint64 { return f.ns / slotLength }

// unit names the stream and hour that a file belongs to: one node is picked for each.
func (f rawFile) unit() string {
	return fmt.Sprintf("%s %02d %s", f.day, f.hour, f.stream)
}

// partition is the fast tables' name for the file's day.
func (f rawFile) partition() string { return strings.ReplaceAll(f.day, "-", "") }

// lakeKey is where the rows of one table from this file lie as Parquet. `kind` is `v1` or
// `v1-sealed`. The name has the stream and the node, because several streams feed one table
// and their files can have the same name.
func (f rawFile) lakeKey(kind, table string) string {
	name := f.stream
	if f.node != "" {
		name += "." + f.node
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
