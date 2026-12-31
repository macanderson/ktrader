-- frames: every non-empty raw line, parsed once and sent to exactly one table.
-- Run this file first, then any `<table>.sql`. README.md has the contract of `raw_lines`.
--
-- Parts: 1 getters (one per kind of value), 2 `extra`, 3 the alarm for new fields, 4 the view.
--
-- A getter returns NULL (or '', 0, [] for a column that is never NULL) unless the column gives
-- the field back exactly. `lake_extra` then keeps every field whose column is NULL or default.
-- So no file lists a field's kind twice, and nothing a column cannot hold is lost.
--
-- Trap: JSONExtractKeysAndValuesRaw is not raw. It writes each value anew: `1.50` becomes `1.5`,
-- `\u00e9` becomes `é`. Values stay equal, texts do not. Only `body` holds a frame's own text.

-- 1 Getters. `fields` is Array(Tuple(name, value as JSON)).

CREATE OR REPLACE FUNCTION lake_raw AS (fields, name) -> arrayFirst(f -> f.1 = name, fields).2;

CREATE OR REPLACE FUNCTION lake_text AS (fields, name) ->
    if(startsWith(lake_raw(fields, name), '"'), JSONExtractString(lake_raw(fields, name)), NULL);

-- For a column of a sort key: '' when the field is missing.
CREATE OR REPLACE FUNCTION lake_key AS (fields, name) -> ifNull(lake_text(fields, name), '');

CREATE OR REPLACE FUNCTION lake_int AS (fields, name) -> toInt64OrNull(lake_raw(fields, name));

-- For ts_ms and sent_ms, which are never NULL: 0 when the field is missing.
CREATE OR REPLACE FUNCTION lake_time AS (fields, name) -> toInt64OrZero(lake_raw(fields, name));

CREATE OR REPLACE FUNCTION lake_bool AS (fields, name) ->
    CAST(multiIf(lake_raw(fields, name) = 'true', 1, lake_raw(fields, name) = 'false', 0, NULL) AS Nullable(Bool));

-- A JSON number that is a double at its source (the funding rate). JSONExtractFloat rounds
-- correctly; toFloat64OrNull does not unless precise_float_parsing is set.
CREATE OR REPLACE FUNCTION lake_float AS (fields, name) ->
    if(match(lake_raw(fields, name), '^-?[0-9]'), JSONExtractFloat(lake_raw(fields, name)), NULL);

-- Kalshi sends prices and sizes as text with a fixed number of decimals. A text with another
-- number of decimals, or one that is no number, stays NULL here and whole in `extra`.
CREATE OR REPLACE FUNCTION lake_unquoted AS (fields, name) ->
    if(startsWith(lake_raw(fields, name), '"'), substring(lake_raw(fields, name), 2, length(lake_raw(fields, name)) - 2), '');
CREATE OR REPLACE FUNCTION lake_decimal2 AS (fields, name) ->
    if(toDecimalString(toDecimal64OrNull(lake_unquoted(fields, name), 2), 2) = lake_unquoted(fields, name),
        toDecimal64OrNull(lake_unquoted(fields, name), 2), NULL);
CREATE OR REPLACE FUNCTION lake_decimal4 AS (fields, name) ->
    if(toDecimalString(toDecimal64OrNull(lake_unquoted(fields, name), 4), 4) = lake_unquoted(fields, name),
        toDecimal64OrNull(lake_unquoted(fields, name), 4), NULL);
CREATE OR REPLACE FUNCTION lake_decimal6 AS (fields, name) ->
    if(toDecimalString(toDecimal128OrNull(lake_unquoted(fields, name), 6), 6) = lake_unquoted(fields, name),
        toDecimal128OrNull(lake_unquoted(fields, name), 6), NULL);
CREATE OR REPLACE FUNCTION lake_decimal8 AS (fields, name) ->
    if(toDecimalString(toDecimal128OrNull(lake_unquoted(fields, name), 8), 8) = lake_unquoted(fields, name),
        toDecimal128OrNull(lake_unquoted(fields, name), 8), NULL);

-- A field that is an object, as its own `fields`. [] when it is missing or something else.
CREATE OR REPLACE FUNCTION lake_object AS (fields, name) ->
    if(startsWith(lake_raw(fields, name), '{'), JSONExtractKeysAndValuesRaw(lake_raw(fields, name)), []);

-- One side of a book: [["<price, 4 decimals>","<size, 2 decimals>"], ...]. [] unless the levels
-- give the same text back.
CREATE OR REPLACE FUNCTION lake_levels_parsed AS (fields, name) ->
    JSONExtract(lake_raw(fields, name), 'Array(Tuple(price Decimal(18, 4), qty Decimal(18, 2)))');
CREATE OR REPLACE FUNCTION lake_levels AS (fields, name) ->
    if(concat('[', arrayStringConcat(arrayMap(
            l -> concat('["', toDecimalString(l.1, 4), '","', toDecimalString(l.2, 2), '"]'),
            lake_levels_parsed(fields, name)), ','), ']') = lake_raw(fields, name),
        lake_levels_parsed(fields, name), []);

-- 2 `extra`: the fields of `msg` by their names, and the fields around `msg` under `_frame`.
-- `taken` is Map(name, 1 when a column holds the field). A name that is not in it is kept.

CREATE OR REPLACE FUNCTION lake_left AS (fields, taken) ->
    arrayMap(f -> concat(toJSONString(f.1), ':', f.2), arrayFilter(f -> NOT taken[f.1], fields));

CREATE OR REPLACE FUNCTION lake_extra AS (top, top_taken, fields, taken) ->
    concat('{', arrayStringConcat(arrayConcat(
        lake_left(fields, taken),
        if(empty(lake_left(top, top_taken)), [],
            [concat('"_frame":{', arrayStringConcat(lake_left(top, top_taken), ','), '}')])), ','), '}');

-- 3 The alarm. Names in `extra` that no one expects there: `x` for a field of `msg`, `_frame.x`
-- for one around it. Expected are the fields that Kalshi documents and the table has no column for.
-- Anything else is new, or has a form its column cannot hold, and somebody has to look.

CREATE OR REPLACE FUNCTION lake_extra_names AS (extra) ->
    arrayConcat(
        arrayFilter(k -> k != '_frame', JSONExtractKeys(extra)),
        arrayMap(k -> concat('_frame.', k), JSONExtractKeys(extra, '_frame')));

CREATE OR REPLACE FUNCTION lake_unknown AS (table_name, extra) ->
    arrayFilter(k -> NOT has(map(
        'book_changes', ['ts', 'client_order_id', 'subaccount'],
        'book_full', [],
        'trades', ['ts'],
        'quotes', ['ts', 'time', '_frame.sid', '_frame.seq'],
        'perp_changes', ['ts', 'last_update_reason', 'client_order_id', 'subaccount', 'subaccount_type'],
        'perp_full', ['_frame.id'],
        'perp_trades', [],
        'perp_quotes', ['time', '_frame.sid', '_frame.seq']
    )[table_name], k), lake_extra_names(extra));

-- 4 The view. `goes_to` is the only place that decides which table a line belongs to, so a
-- line is in one table and in one only, and a stream feeds only the tables that README.md
-- lists for it. The loader's count of lines against rows relies on both.

CREATE OR REPLACE VIEW frames AS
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
    JSONExtractKeysAndValuesRaw(body) AS top,
    lake_key(top, 'type') AS type,
    -- `msg` counts only as an object with fields. Anything else stays a field around it.
    lake_object(top, 'msg') AS fields,
    -- Not `<ns>\t<JSON object with a type>`, or a name twice, or a field called `_frame`:
    -- no row could give such a line back, so it goes to `notes` whole.
    recv_ns = 0 OR type = ''
        OR length(arrayDistinct(arrayMap(f -> f.1, top))) != length(top)
        OR length(arrayDistinct(arrayMap(f -> f.1, fields))) != length(fields)
        OR arrayExists(f -> f.1 = '_frame', fields) AS unreadable,
    -- The stream decides first, then the type: perpetual futures use the same type names with
    -- other fields, and a type in a stream that should not have it is news (`notes`).
    multiIf(
        unreadable, 'notes',
        startsWith(stream, 'books-') AND type = 'orderbook_delta', 'book_changes',
        startsWith(stream, 'books-') AND type = 'orderbook_snapshot', 'book_full',
        stream = 'trades' AND type = 'trade', 'trades',
        stream = 'ticker' AND type = 'ticker', 'quotes',
        stream = 'index' AND type = 'cfbenchmarks_value', 'index_1s',
        stream = 'index-5hz' AND type = 'cfbenchmarks_value_5hz', 'index_5hz',
        stream = 'perps-books' AND type = 'orderbook_delta', 'perp_changes',
        stream = 'perps-books' AND type = 'orderbook_snapshot', 'perp_full',
        stream = 'perps' AND type = 'trade', 'perp_trades',
        stream = 'perps' AND type = 'ticker', 'perp_quotes',
        stream = 'perps' AND type IN ('market_lifecycle_v2', 'indicative_opening_price', 'auction',
            'exchange_status', 'corporate_actions_delta'), 'life',
        stream IN ('life', 'life-combos', 'life-cover') AND type IN ('market_lifecycle_v2',
            'multivariate_market_lifecycle', 'cover_market_lifecycle', 'event_lifecycle',
            'milestone_updated', 'event_fee_update', 'event_finalized'), 'life',
        'notes') AS goes_to
FROM
(
    -- The types of the contract, whatever the loader read the lines with: `_path` of `file()`
    -- and `s3()` is LowCardinality and `_row_number` is Nullable.
    SELECT
        CAST(src_key AS String) AS src_key,
        CAST(assumeNotNull(src_line) AS UInt32) AS src_line,
        CAST(node AS String) AS node,
        CAST(line AS String) AS line
    FROM raw_lines
    -- Every second line of a raw file is empty.
    WHERE line != ''
);
