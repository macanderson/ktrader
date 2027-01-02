-- poly_frames: every non-empty line of Polymarket's streams, parsed once: the market channel of its socket and the
-- list of its events (`gamma-api.polymarket.com/events/keyset`), as the recorder of package R2 writes them.
-- Polymarket's data is for studies. No order goes there.
-- Run under_frames.sql first (its part 1 says what all files share, and this file uses its functions), then this
-- file, then poly_book_changes.sql, poly_book_full.sql, poly_trades.sql, poly_quotes.sql, poly_life.sql,
-- poly_markets.sql, match.sql and poly_notes.sql. The rows of poly_notes.sql go to the table `notes`. poly_both.sql is a view.
-- Prove it: `node --test apps/lake/sql/poly_under.test.mjs`.
--
-- A frame of the socket is one event or a list of events: after a subscription Polymarket sends the books of all
-- outcomes as one list. `part` is the place of the event in such a list, from 1, and 0 for a frame of one event.
-- Each event goes to exactly one table. `known_table` in the view decides, by what the event says and not by the
-- stream, and then `goes_to`, which sends a frame with a number that no row could give back to `notes`.
-- Field names are the socket's own (`market`, `asset_id`, `assets_ids`), from docs.polymarket.com, "Market Channel".
-- condition_id is Polymarket's `market`, asset_id one outcome of it.
--
-- The streams, as `tape poly` writes them (apps/tape/poly.go has the map). Every poly_* table has `stream`:
--   `poly-00`, `poly-01` …: one connection each, every message as it came.
--   `poly-whole-00` …: the whole book of each outcome at every full hour, asked for by a second connection.
--     Trap: take only poly_book_full from these streams. Whatever else came in those seconds (changes, trades,
--     best prices) is in `poly-00` too, so a count over all streams has it twice: `WHERE stream NOT LIKE 'poly-whole-%'`.
--   `poly-events`: one event of the list of events on each line, with the markets that are followed.
--   `poly-match`: the match list, one row of it on each line (match.sql). The loader reads it before the other streams:
--     what is kept shut of Polymarket hangs on it (apps/lake/seal.go).
-- The recorder leaves `PONG` out. A `PONG` line would become a note of that name.

-- Polymarket's time: milliseconds as text.
CREATE OR REPLACE FUNCTION poly_ms AS (o, name) ->
    if(JSONType(o, name) = 'String' AND match(JSONExtractString(o, name), '^[1-9][0-9]{0,17}$'), toInt64OrNull(JSONExtractString(o, name)), NULL);

-- One side of a book: `[{"price":"0.48","size":"30"},…]`. `poly_levels_fit` says whether the column gives the list back.
CREATE OR REPLACE FUNCTION poly_levels_fit AS (o, name) ->
    JSONType(o, name) = 'Array' AND arrayAll(
        x -> under_plain(x) AND JSONLength(x) = 2 AND under_text_decimal(x, 'price') IS NOT NULL AND under_text_decimal(x, 'size') IS NOT NULL,
        JSONExtractArrayRaw(o, name));

CREATE OR REPLACE FUNCTION poly_levels AS (o, name) ->
    CAST(if(poly_levels_fit(o, name),
        arrayMap(x -> (assumeNotNull(under_text_decimal(x, 'price')), assumeNotNull(under_text_decimal(x, 'size'))), JSONExtractArrayRaw(o, name)),
        []) AS Array(Tuple(price Decimal(38, 18), size Decimal(38, 18))));

-- A list of texts that may come as JSON or as JSON inside a text (`clobTokenIds` of the events list). [] otherwise.
CREATE OR REPLACE FUNCTION poly_texts AS (o, name) ->
    multiIf(
        JSONType(o, name) = 'Array', JSONExtract(o, name, 'Array(String)'),
        JSONType(o, name) = 'String' AND isValidJSON(JSONExtractString(o, name)), JSONExtract(JSONExtractString(o, name), 'Array(String)'),
        []);

CREATE OR REPLACE VIEW poly_items AS
SELECT
    src_key,
    src_line,
    node,
    line,
    stream,
    recv_ns,
    body,
    unreadable,
    toUInt32(i) AS part,
    item,
    under_key(item, 'event_type') AS event_type,
    -- `poly_life` keeps a frame of one event as its own text in `body`, so every digit is there. Any other table
    -- would write the number anew: the frame goes to `notes` whole.
    inexact AND known_table != 'poly_life' AS inexact_frame,
    if(inexact_frame, 'notes', known_table) AS goes_to,
    multiIf(
        -- No row could give back an event with a name twice.
        unreadable OR NOT under_plain(item), 'notes',
        event_type = 'book' AND JSONType(item, 'bids') = 'Array' AND JSONType(item, 'asks') = 'Array', 'poly_book_full',
        event_type = 'price_change' AND JSONType(item, 'price_changes') = 'Array' AND JSONLength(item, 'price_changes') > 0
            AND arrayAll(x -> under_plain(x), JSONExtractArrayRaw(item, 'price_changes')), 'poly_book_changes',
        event_type = 'last_trade_price', 'poly_trades',
        event_type = 'best_bid_ask', 'poly_quotes',
        event_type IN ('tick_size_change', 'new_market', 'market_resolved'), 'poly_life',
        -- The list of events: a page `{"events":[…],"next_cursor":…}`, or one event with its `markets`.
        -- A row of the match list. Only the recorder writes this stream: what Polymarket says can never be one.
        stream = 'poly-match' AND part = 0 AND arrayAll(f -> under_key(item, f) != '', ['condition_id', 'asset_id', 'kalshi_ticker', 'kind'])
            AND arrayAll(f -> JSONType(item, f) = 'String', ['differs', 'why', 'checked_by'])
            AND arrayAll(f -> JSONType(item, f) = 'Int64', ['from_ts', 'to_ts']), 'match',
        NOT JSONHas(item, 'event_type') AND ((JSONType(item, 'events') = 'Array' AND JSONLength(item, 'events') > 0)
            OR JSONType(item, 'markets') = 'Array'), 'poly_markets',
        'notes') AS known_table
FROM
(
    SELECT
        src_key,
        src_line,
        node,
        line,
        extract(src_key, 'stream=([^/]+)') AS stream,
        position(line, '\t') AS tab,
        if(tab > 1, toUInt64OrZero(substring(line, 1, tab - 1)), 0) AS recv_ns,
        -- The frame's own text, byte for byte.
        if(tab > 0, substring(line, tab + 1), '') AS body,
        recv_ns = 0 OR NOT isValidJSON(body) OR JSONType(body) NOT IN ('Object', 'Array') AS unreadable,
        -- A number that would not come back from a float (under_frames.sql, part 1). A list with one is not taken
        -- apart, because an event out of a list is written anew: the whole frame is one row of `notes` then.
        NOT unreadable AND lake_inexact(body) AS inexact,
        NOT unreadable AND JSONType(body) = 'Array' AND NOT inexact AS in_list
    FROM
    (
        SELECT
            CAST(src_key AS String) AS src_key,
            CAST(assumeNotNull(src_line) AS UInt32) AS src_line,
            CAST(node AS String) AS node,
            CAST(line AS String) AS line
        FROM raw_lines
        WHERE line != ''
    )
)
-- A list without an element still gives one row, with part 0 and no item: it goes to `notes`.
LEFT ARRAY JOIN
    if(in_list, JSONExtractArrayRaw(body), [body]) AS item,
    if(in_list, arrayEnumerate(JSONExtractArrayRaw(body)), [0]) AS i;
