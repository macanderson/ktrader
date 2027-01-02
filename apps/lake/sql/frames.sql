-- frames: every non-empty raw line, parsed once and sent to exactly one table.
-- Run this file first, then any `<table>.sql`. README.md has the contract of `raw_lines`.
--
-- Parts: 1 getters (one per kind of value), 2 `extra`, 3 the alarm for new fields,
-- 4 numbers that `extra` could not give back, 5 the view.
--
-- A getter returns NULL (or '', 0, [] for a column that is never NULL) unless the column gives
-- the field back exactly. `lake_extra` then keeps every field whose column is NULL or default.
-- So no file lists a field's kind twice, and nothing a column cannot hold is lost.
--
-- Trap: JSONExtractKeysAndValuesRaw is not raw. It writes each value anew: `1.50` becomes `1.5`,
-- `\u00e9` becomes `é`. Values stay equal, texts do not, and a number that would not stay equal
-- sends its frame to `notes` (part 4). Only `body` holds a frame's own text.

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

-- A number's value as text, the same for `1.50`, `1.5` and `15e-1`. '0' for what is no number.
CREATE OR REPLACE FUNCTION lake_number_form3 AS (negative, digits, power) ->
    if(digits = '', '0', concat(if(negative, '-', ''), replaceRegexpOne(digits, '0+$', ''), 'e',
        toString(power + length(digits) - length(replaceRegexpOne(digits, '0+$', '')))));
-- `parts` is [digits before the point, digits after it, exponent].
CREATE OR REPLACE FUNCTION lake_number_form2 AS (negative, parts) ->
    lake_number_form3(negative, replaceRegexpOne(concat(parts[1], parts[2]), '^0+', ''),
        toInt64OrZero(replaceOne(parts[3], '+', '')) - length(parts[2]));
CREATE OR REPLACE FUNCTION lake_number_form AS (number) ->
    lake_number_form2(startsWith(number, '-'),
        extractGroups(number, '^-?([0-9]*)\\.?([0-9]*)(?:[eE]([-+]?[0-9]+))?$'));

-- A JSON number that is a double at its source (the funding rate). NULL when no double gives the
-- number back, such as an integer past 2^53. JSONExtractFloat rounds correctly whatever the
-- session says; toFloat64OrNull does so only while `precise_float_parsing` is on (the default
-- of 26.12), so the test runs with it off.
CREATE OR REPLACE FUNCTION lake_float AS (fields, name) ->
    if(match(lake_raw(fields, name), '^-?[0-9]')
            AND lake_number_form(lake_raw(fields, name)) = lake_number_form(toString(JSONExtractFloat(lake_raw(fields, name)))),
        JSONExtractFloat(lake_raw(fields, name)), NULL);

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

-- An index value: text with as many decimals as its source likes ("68000.12"), so no column
-- gives the text back. The column holds the number when it is equal to the text's: digits, at
-- most 18 decimals that are not 0, no exponent. Otherwise NULL, never a cut number. The
-- text itself is in `body`. The index of PEPE has eleven decimals: eight were too few.
CREATE OR REPLACE FUNCTION lake_number18 AS (fields, name) ->
    if(match(lake_unquoted(fields, name), '^-?[0-9]+(\\.[0-9]{1,18}0*)?$'),
        toDecimal128OrNull(lake_unquoted(fields, name), 18), NULL);

CREATE OR REPLACE FUNCTION lake_has AS (fields, name) -> arrayExists(f -> f.1 = name, fields);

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
-- `life`, `index_1s` and `index_5hz` expect nothing: what they have no column for is in `body`. Nor does a file
-- without a line here, `under_*`, `poly_*` and `ref_*`: each field that their sources document has a column or is in `body`.

CREATE OR REPLACE FUNCTION lake_extra_names AS (extra) ->
    arrayConcat(
        arrayFilter(k -> k != '_frame', JSONExtractKeys(extra)),
        arrayMap(k -> concat('_frame.', k), JSONExtractKeys(extra, '_frame')));

-- `ask` of a perpetual that nobody sells is the largest number of Kalshi's type. That is no price: the column is NULL.
CREATE OR REPLACE FUNCTION lake_unknown AS (table_name, extra) ->
    arrayFilter(k -> NOT (table_name = 'perp_quotes' AND k = 'ask' AND JSONExtractString(extra, 'ask') = '922337203685477.5807') AND NOT has(map(
        'book_changes', ['ts', 'client_order_id', 'subaccount'],
        -- `_frame.id`: a full book that answers the tape's hourly `get_snapshot` carries the command's id.
        'book_full', ['_frame.id'],
        'trades', ['ts'],
        'quotes', ['ts', 'time', '_frame.sid', '_frame.seq'],
        'perp_changes', ['ts', 'last_update_reason', 'client_order_id', 'subaccount', 'subaccount_type'],
        'perp_full', ['_frame.id'],
        'perp_trades', [],
        'perp_quotes', ['time', '_frame.sid', '_frame.seq'],
        'life', [],
        'index_1s', [],
        'index_5hz', [],
        -- By the file's name where two files fill one table. A trade's time in full, and the path that gave the row.
        'past_trades', ['created_time', '_frame.from'],
        'past_candles', ['_frame.from'],
        'match', ['kalshi_side', 'family', 'outcome'],
        -- What the recorder writes beside Kalshi's object.
        'ref_live', ['event_tickers']
    )[table_name], k), lake_extra_names(extra));

-- 4 Numbers that `extra` could not give back. `extra` is built from JSONExtractKeysAndValuesRaw,
-- which reads a JSON number as Int64, UInt64 or a double and writes it anew. So a number with
-- more digits than a double holds comes back rounded, one below the smallest double as 0, an
-- integer past 64 bits as a text, and `-0` as `0` (`-0.0` too, inside a list).
-- A field of `msg` goes through it twice, first as a part of `msg`. That turns 1e20 into
-- 100000000000000000000 and then into the text "100000000000000000000".
-- `lake_number_kept` is 1 for a number that comes back equal and as a number: it asks the function
-- itself, twice. A third time changes nothing more. A text has the form '0', so it is never equal.

CREATE OR REPLACE FUNCTION lake_rewritten AS (number) ->
    JSONExtractKeysAndValuesRaw(concat('{"n":', number, '}'))[1].2;
CREATE OR REPLACE FUNCTION lake_number_kept AS (number) ->
    NOT match(number, '^-0\\.?0*([eE]|$)')
    AND lake_number_form(number) = lake_number_form(lake_rewritten(lake_rewritten(number)));
-- 1 when a frame has a number outside its texts that would not come back equal. The first
-- `match` is the cheap way out for nearly every frame: such a number has an exponent, or 17
-- digits and points in a row (16 digits and a point round to a double, 20 digits pass UInt64),
-- or is a zero with a minus.
CREATE OR REPLACE FUNCTION lake_inexact AS (body) ->
    match(body, '[0-9.]{17}|[0-9][eE][-+]?[0-9]+[\\s,}\\]]|-0\\.?0*[\\s,}\\]]')
    AND arrayExists(number -> NOT lake_number_kept(number),
        extractAll(replaceRegexpAll(body, '"(?:[^"\\\\]|\\\\.)*"', '""'),
            '-?[0-9]+(?:\\.[0-9]+)?(?:[eE][-+]?[0-9]+)?'));

-- 5 The view. `goes_to` is the only place that decides which table a line belongs to, so a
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
        'notes') AS table_of,
    -- A table without `body` gives a frame back from its columns and `extra` alone. A frame with
    -- a number that `extra` could not give back (part 4) goes to `notes` whole instead.
    table_of NOT IN ('notes', 'life', 'index_1s', 'index_5hz') AND lake_inexact(body) AS inexact,
    if(inexact, 'notes', table_of) AS goes_to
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
