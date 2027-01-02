-- under_frames: every non-empty line of Kraken's, Bitstamp's and Coinbase's streams (`live/v1/`, written by `tape coins`),
-- parsed once and sent to exactly one table. These are prices behind Kalshi's contracts, not the prices it settles on.
-- Run frames.sql first (for its functions `lake_inexact` and `lake_number_kept`), then this file, then
-- under_book.sql, under_orders.sql, under_trades.sql and under_notes.sql. The rows of under_notes.sql go to the
-- table `notes`. The Polymarket files (poly_frames.sql) use the functions of this file too.
-- Prove it: `node --test apps/lake/sql/poly_under.test.mjs`. It builds each frame anew from its rows.
--
-- Parts: 1 what all under_* and poly_* files share, 2 getters, 3 `extra`, 4 the view.
--
-- 1 Shared.
-- Input: `raw_lines (src_key String, src_line UInt32, node String, line String)`, as the Kalshi files of this folder take
--   it: `src_key` is the file's key with its `stream=<s>` part, `src_line` counts from 1, empty lines included.
-- Every row starts with recv_ns, node, src_key, src_line, ts_ms, sent_ms, extra. ts_ms is the source's own time and 0
--   when the frame names none. sent_ms is always 0: none of these sources says when it sent.
-- One line can give several rows: Kraken sends many trades and many price levels in one frame, Polymarket many books.
--   They share `src_key` and `src_line`, and `part` (and `level`, `change`, `market_no`) says which one a row is.
--   So count lines with `uniqExact(src_key, src_line)`, not with `count()`. Each line is in exactly one table of its
--   stream, except a Polymarket frame that is a list: there each element is in exactly one.
-- A column holds a field only when it gives the field back as it came: the right JSON type, and for a number plain
--   digits, at most 20 before and 18 after the point (`Decimal(38, 18)`, exact). Otherwise the column is NULL ('' or 0
--   where it sorts the table) and the field is whole in `extra`: a new field, a known field in another form, a null.
--   What a column cannot say: trailing zeros of a number. `0.50` comes back as `0.5`.
-- `extra` is a JSON object: the left-over fields of the object that the row stands for by their names, the fields
--   around it under `_frame`, and under `_level` what is left of the row's price level. `{}` when there are none, and
--   that is so for every frame as the docs of the sources describe it. Anything else is news: somebody looks.
--   Coinbase is the exception: it names more than these tables have columns for, and that stays in `extra`, on the
--   first row of a frame for what belongs to the frame (under_book.sql, under_trades.sql).
-- What ClickHouse writes anew goes through a float, because its JSON functions read every number as one: a number
--   in `extra`, and a `body` or `event` that is a part of a frame (poly_markets, an event out of a list). A number
--   that a double holds comes back as the same number. One with more digits would come back rounded, and a whole
--   number beyond 64 bits as a text. So S1's rule holds here too (frames.sql, part 4): a frame with such a number
--   in a place that goes through a float is no row of a table. It goes to `notes` whole, as `lake: inexact number`.
--   Which places: at Bitstamp and Polymarket every number of the frame that stands outside a text. At Kraken only
--   numbers inside a list or an object that has no column, and a price level in an unknown form: the numbers of
--   Kraken's own objects keep the digits that came, in a column or in `extra`. A `body` that is a whole frame is
--   its own text and keeps everything (`notes`, and poly_life for a frame of one event).
-- A line that no table can give back goes to `notes` whole: `lake: unreadable` when it is not `<ns>\t<JSON object>`
--   or has a name twice, `lake: unknown type` when no table knows its kind or its shape.
-- Sort under_* by (stream, recv_ns, src_line, part, level), poly_* by (asset_id, recv_ns, src_line, part).
--
-- Trap: Kraken writes prices and sizes as JSON numbers, and every JSON function of ClickHouse reads a number through
-- a float. So the view puts each number of the frame in quotes first (`quoted`), and the getter reads the digits.

-- 2 Getters. `o` is the text of a JSON object. NULL unless the column gives the field back.

CREATE OR REPLACE FUNCTION under_text AS (o, name) -> if(JSONType(o, name) = 'String', JSONExtractString(o, name), NULL);

-- For a column that sorts the table: '' when the field is missing.
CREATE OR REPLACE FUNCTION under_key AS (o, name) -> ifNull(under_text(o, name), '');

CREATE OR REPLACE FUNCTION under_uint AS (o, name) ->
    if(JSONType(o, name) IN ('Int64', 'UInt64') AND JSONExtractInt(o, name) >= 0, JSONExtractUInt(o, name), NULL);

CREATE OR REPLACE FUNCTION under_int AS (o, name) -> if(JSONType(o, name) = 'Int64', JSONExtractInt(o, name), NULL);

CREATE OR REPLACE FUNCTION under_bool AS (o, name) ->
    CAST(if(JSONType(o, name) = 'Bool', JSONExtractBool(o, name), NULL) AS Nullable(Bool));

-- No leading zeros and no `-0`: the column could not say that they were there.
CREATE OR REPLACE FUNCTION under_decimal AS (digits) ->
    if(match(digits, '^-?(0|[1-9][0-9]{0,19})(\\.[0-9]{1,18})?$') AND NOT match(digits, '^-0(\\.0+)?$'), toDecimal128OrNull(digits, 18), NULL);

-- A number that the source writes as text: Bitstamp's `price_str`, every price of Polymarket.
CREATE OR REPLACE FUNCTION under_text_decimal AS (o, name) ->
    if(JSONType(o, name) = 'String', under_decimal(JSONExtractString(o, name)), NULL);

-- A number that the source writes as a JSON number (Kraken). `q` is the same object out of `quoted`.
CREATE OR REPLACE FUNCTION under_number AS (o, q, name) ->
    if(JSONType(o, name) IN ('Int64', 'UInt64', 'Double') AND JSONType(q, name) = 'String', under_decimal(JSONExtractString(q, name)), NULL);

-- A number that the source writes twice, as text and as a float (Bitstamp). One column holds both while they are the
-- same number. When they differ or one is missing, the column stays NULL and both stay in `extra`.
CREATE OR REPLACE FUNCTION under_twice AS (o, text_name, float_name) ->
    if(JSONType(o, float_name) IN ('Int64', 'UInt64', 'Double')
            AND toDecimal128OrNull(JSONExtractRaw(o, float_name), 18) = under_text_decimal(o, text_name),
        under_text_decimal(o, text_name), NULL);

-- Kraken's time, `2030-01-01T00:00:00.000250Z`, in microseconds. NULL in any other form.
CREATE OR REPLACE FUNCTION under_kraken_micros AS (o, name) ->
    if(JSONType(o, name) = 'String' AND match(JSONExtractString(o, name), '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{6}Z$')
            AND formatDateTime(parseDateTime64BestEffortOrNull(JSONExtractString(o, name), 6, 'UTC'), '%Y-%m-%dT%H:%i:%S.%fZ') = JSONExtractString(o, name)
            AND toUnixTimestamp64Micro(parseDateTime64BestEffortOrNull(JSONExtractString(o, name), 6, 'UTC')) > 0,
        toUnixTimestamp64Micro(parseDateTime64BestEffortOrNull(JSONExtractString(o, name), 6, 'UTC')), NULL);

-- Bitstamp's time: `microtimestamp` as text, and the same time in whole seconds under `seconds_name`. One column holds
-- both while they agree. Otherwise NULL, and both stay in `extra`. `timestamp` has the fraction cut off. `datetime` of an
-- order is rounded to the nearest second, half a second up: so in each of 22,351 real orders of 2 January 2027.
CREATE OR REPLACE FUNCTION under_bitstamp_micros AS (o, seconds_name) ->
    if(JSONType(o, 'microtimestamp') = 'String' AND match(JSONExtractString(o, 'microtimestamp'), '^[1-9][0-9]{0,17}$')
            AND JSONType(o, seconds_name) = 'String'
            AND JSONExtractString(o, seconds_name) = toString(intDiv(toInt64OrZero(JSONExtractString(o, 'microtimestamp')) + if(seconds_name = 'datetime', 500000, 0), 1000000)),
        toInt64OrNull(JSONExtractString(o, 'microtimestamp')), NULL);

-- Coinbase's futures write a time without the zeros at its end, `2030-01-01T00:00:00.00025Z`.
CREATE OR REPLACE FUNCTION under_short_micros AS (o, name) ->
    if(JSONType(o, name) = 'String' AND match(JSONExtractString(o, name), '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{0,5}[1-9])?Z$')
            AND replaceRegexpOne(formatDateTime(parseDateTime64BestEffortOrNull(JSONExtractString(o, name), 6, 'UTC'), '%Y-%m-%dT%H:%i:%S.%fZ'), '\\.?0*Z$', 'Z') = JSONExtractString(o, name)
            AND toUnixTimestamp64Micro(parseDateTime64BestEffortOrNull(JSONExtractString(o, name), 6, 'UTC')) > 0,
        toUnixTimestamp64Micro(parseDateTime64BestEffortOrNull(JSONExtractString(o, name), 6, 'UTC')), NULL);

-- Coinbase names the side of the order that waited. The tables have the side of the one who came and took it.
CREATE OR REPLACE FUNCTION under_taker_of AS (maker) ->
    CAST(multiIf(maker IN ('buy', 'BUY'), 'sell', maker IN ('sell', 'SELL'), 'buy', NULL) AS Nullable(String));

-- 3 `extra`. `taken` is Map(name, 1 when a column holds the field). A name that is not in it is kept.

CREATE OR REPLACE FUNCTION under_left AS (o, taken) ->
    arrayStringConcat(arrayMap(f -> concat(toJSONString(f.1), ':', f.2), arrayFilter(f -> NOT taken[f.1], JSONExtractKeysAndValuesRaw(o))), ',');

-- The same for an object of Kraken, with the same object out of `quoted` as `q`: a number among its fields is
-- written with the digits that came. Only a number deeper inside, in a list or an object, goes through a float.
CREATE OR REPLACE FUNCTION under_left_exact AS (o, q, taken) ->
    arrayStringConcat(arrayMap(
        f -> concat(toJSONString(f.1), ':',
            if(JSONType(o, f.1) IN ('Int64', 'UInt64', 'Double') AND JSONType(q, f.1) = 'String', JSONExtractString(q, f.1), f.2)),
        arrayFilter(f -> NOT taken[f.1], JSONExtractKeysAndValuesRaw(o))), ',');

-- `own` and `frame` come from under_left or under_left_exact. `level` is '' or the JSON that is left of a price level.
CREATE OR REPLACE FUNCTION under_extra AS (own, frame, level) ->
    concat('{', arrayStringConcat(arrayFilter(x -> x != '', [
        own, if(frame = '', '', concat('"_frame":{', frame, '}')), if(level = '', '', concat('"_level":', level))]), ','), '}');

-- What stands around a row of Coinbase's futures, for `_frame` of `extra`: the frame's own fields on its first row, and
-- on every row of a later event which event it is (`_event`). `rows_name` is `updates` or `trades`.
CREATE OR REPLACE FUNCTION under_future_frame AS (frame, event, event_no, row_no, rows_name) ->
    arrayStringConcat(arrayFilter(x -> x != '', [
        if(row_no = 1, under_left(frame, map('channel', 1, 'events', 1)), ''),
        if(event_no = 1, '', concat('"_event":', toString(event_no))),
        under_left(event, map('type', under_key(event, 'type') != '', 'product_id', rows_name = 'updates' AND under_key(event, 'product_id') != '', rows_name, 1))]), ',');

-- The fields of a Kraken object that go through a float: lists and objects without a column. `q` is the same object
-- out of `quoted`, and the result is its text, where every number stands in quotes with the digits that came.
CREATE OR REPLACE FUNCTION under_deep AS (o, q, columns) ->
    arrayStringConcat(arrayMap(f -> f.2, arrayFilter(f -> JSONType(o, f.1) IN ('Object', 'Array') AND NOT has(columns, f.1), JSONExtractKeysAndValuesRaw(q))), ' ');

-- 1 when a text out of `quoted` holds a number that would not come back equal from a float.
CREATE OR REPLACE FUNCTION under_inexact_quoted AS (q) ->
    arrayExists(number -> NOT lake_number_kept(number), extractAll(q, '"(-?[0-9]+(?:\\.[0-9]+)?(?:[eE][-+]?[0-9]+)?)"'));

-- No row could give back an object with a name twice or with a field called as a part of `extra`.
CREATE OR REPLACE FUNCTION under_plain AS (o) ->
    JSONType(o) = 'Object' AND length(arrayDistinct(JSONExtractKeys(o))) = length(JSONExtractKeys(o))
        AND NOT hasAny(JSONExtractKeys(o), ['_frame', '_level', '_event']);

-- 4 The view. `shape` is the only place that decides which table a line belongs to: `known_shape` by the kind of
-- the frame, then `inexact` for a frame whose numbers no row could give back.

CREATE OR REPLACE VIEW under_frames AS
SELECT
    *,
    multiIf(
        shape IN ('kraken_trades', 'bitstamp_trades', 'coinbase_trades', 'coinbase_future_trades'), 'under_trades',
        shape IN ('kraken_book', 'bitstamp_book', 'coinbase_book', 'coinbase_future_book'), 'under_book',
        shape IN ('bitstamp_orders', 'bitstamp_whole_book'), 'under_orders',
        'notes') AS goes_to
FROM
(
SELECT
    *,
    -- A number that no row could give back (part 1): the frame goes to `notes` whole. `lake_inexact` is the cheap
    -- way out for nearly every frame.
    multiIf(
        (startsWith(known_shape, 'bitstamp_') OR startsWith(known_shape, 'coinbase_')) AND lake_inexact(body), 'inexact',
        startsWith(known_shape, 'kraken_') AND lake_inexact(body) AND under_inexact_quoted(concat(
            under_deep(body, quoted, ['data']), ' ',
            arrayStringConcat(arrayMap(
                (e, q) -> concat(under_deep(e, q, ['bids', 'asks']), ' ', arrayStringConcat(arrayMap(
                    -- A level is `{"price":…,"qty":…}`. In any other form all of it goes through a float.
                    (l, m) -> if(under_plain(l), under_deep(l, m, []), m),
                    arrayConcat(JSONExtractArrayRaw(e, 'bids'), JSONExtractArrayRaw(e, 'asks')),
                    arrayConcat(JSONExtractArrayRaw(q, 'bids'), JSONExtractArrayRaw(q, 'asks'))), ' ')),
                JSONExtractArrayRaw(body, 'data'), JSONExtractArrayRaw(quoted, 'data')), ' '))), 'inexact',
        known_shape) AS shape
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
        recv_ns = 0 OR NOT isValidJSON(body) OR NOT under_plain(body) AS unreadable,
        -- Every number in quotes, with or without spaces around it. Two rounds, because one match ends on the comma
        -- that the next one starts with. A text field that holds `,5,` comes out as broken JSON, and the line then
        -- goes to `notes`.
        replaceRegexpAll(replaceRegexpAll(body,
            '([:,\\[]\\s*)(-?[0-9]+(?:\\.[0-9]+)?(?:[eE][-+]?[0-9]+)?)(\\s*[,\\]}])', '\\1"\\2"\\3'),
            '([:,\\[]\\s*)(-?[0-9]+(?:\\.[0-9]+)?(?:[eE][-+]?[0-9]+)?)(\\s*[,\\]}])', '\\1"\\2"\\3') AS quoted,
        under_key(body, 'channel') AS channel,
        under_key(body, 'event') AS event_name,
        -- Kraken: `{"channel":…,"type":"snapshot"|"update","data":[{…},…]}`.
        NOT unreadable AND under_key(body, 'type') IN ('snapshot', 'update')
            AND JSONType(body, 'data') = 'Array' AND JSONLength(body, 'data') > 0
            AND arrayAll(x -> under_plain(x), JSONExtractArrayRaw(body, 'data'))
            AND isValidJSON(quoted) AND JSONLength(quoted, 'data') = JSONLength(body, 'data') AS kraken_data,
        -- Bitstamp: `{"event":…,"channel":"<name>_<pair>","data":{…}}`.
        NOT unreadable AND under_plain(JSONExtractRaw(body, 'data')) AS bitstamp_data,
        NOT unreadable AND startsWith(stream, 'coinbase-') AS coinbase,
        multiIf(
            kraken_data AND channel = 'trade', 'kraken_trades',
            kraken_data AND channel = 'book'
                AND arrayAll(x -> JSONType(x, 'bids') = 'Array' AND JSONType(x, 'asks') = 'Array', JSONExtractArrayRaw(body, 'data')), 'kraken_book',
            bitstamp_data AND event_name = 'trade' AND match(channel, '^live_trades_.'), 'bitstamp_trades',
            bitstamp_data AND event_name IN ('order_created', 'order_changed', 'order_deleted') AND match(channel, '^live_orders_.'), 'bitstamp_orders',
            bitstamp_data AND event_name = 'data' AND match(channel, '^diff_order_book_.')
                AND JSONType(body, 'data', 'bids') = 'Array' AND JSONType(body, 'data', 'asks') = 'Array', 'bitstamp_book',
            -- The whole book from Bitstamp's REST API, which `tape coins` writes as a line of its own.
            NOT unreadable AND under_key(body, 'type') = 'tape' AND event_name = 'book' AND under_plain(JSONExtractRaw(body, 'book'))
                AND JSONType(body, 'book', 'bids') = 'Array' AND JSONType(body, 'book', 'asks') = 'Array', 'bitstamp_whole_book',
            -- Coinbase's Exchange: one trade, a whole book or the changes of one in a frame.
            coinbase AND under_key(body, 'type') IN ('match', 'last_match'), 'coinbase_trades',
            coinbase AND under_key(body, 'type') = 'snapshot' AND JSONType(body, 'bids') = 'Array' AND JSONType(body, 'asks') = 'Array'
                OR coinbase AND under_key(body, 'type') = 'l2update' AND JSONType(body, 'changes') = 'Array', 'coinbase_book',
            -- Its futures: `{"channel":…,"events":[{"type":…,"updates":[{…}]}]}`.
            coinbase AND channel = 'l2_data' AND JSONLength(body, 'events') > 0
                AND arrayAll(e -> under_plain(e) AND JSONType(e, 'updates') = 'Array'
                    AND arrayAll(x -> under_plain(x), JSONExtractArrayRaw(e, 'updates')), JSONExtractArrayRaw(body, 'events')), 'coinbase_future_book',
            coinbase AND channel = 'market_trades' AND JSONLength(body, 'events') > 0
                AND arrayAll(e -> under_plain(e) AND JSONLength(e, 'trades') > 0 AND JSONType(e, 'trades') = 'Array'
                    AND arrayAll(x -> under_plain(x), JSONExtractArrayRaw(e, 'trades')), JSONExtractArrayRaw(body, 'events')), 'coinbase_future_trades',
            '') AS known_shape
    FROM
    (
        -- The types of the contract, whatever the loader read the lines with.
        SELECT
            CAST(src_key AS String) AS src_key,
            CAST(assumeNotNull(src_line) AS UInt32) AS src_line,
            CAST(node AS String) AS node,
            CAST(line AS String) AS line
        FROM raw_lines
        -- Every second line of a raw file is empty.
        WHERE line != ''
    )
)
);
