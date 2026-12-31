-- under_frames: every non-empty line of Kraken's and Bitstamp's streams (`live/v1/`, written by `tape coins`),
-- parsed once and sent to exactly one table. These are prices behind Kalshi's contracts, not the prices it settles on.
-- Run this file first, then under_book.sql, under_orders.sql, under_trades.sql and under_notes.sql. The rows of
-- under_notes.sql go to the table `notes`. The Polymarket files (poly_frames.sql) use the functions of this file too.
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
--   that is so for every frame as the docs of the three sources describe it. Anything else is news: somebody looks.
-- What ClickHouse writes anew goes through a float, because its JSON functions read every number as one: a number
--   in `extra`, and a `body` or `event` that is a part of a frame (poly_markets, an event out of a list in poly_life
--   and poly_notes). A number that a double holds comes back as the same number, so up to 15 digits are safe. One
--   with more digits comes back rounded, and a whole number beyond 64 bits as a text. Not so the fields of Kraken's
--   own objects in `extra`: they keep the digits that came, but a number deeper inside, in a list or an object, and
--   a price level of Kraken in an unknown form under `_level` do not. None of the three sources sends such a number
--   in a place without a column today. The raw line has every digit, and a `body` that is a whole frame is its text.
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
-- both while they agree. Otherwise NULL, and both stay in `extra`.
CREATE OR REPLACE FUNCTION under_bitstamp_micros AS (o, seconds_name) ->
    if(JSONType(o, 'microtimestamp') = 'String' AND match(JSONExtractString(o, 'microtimestamp'), '^[1-9][0-9]{0,17}$')
            AND JSONType(o, seconds_name) = 'String'
            AND JSONExtractString(o, seconds_name) = toString(intDiv(toInt64OrZero(JSONExtractString(o, 'microtimestamp')), 1000000)),
        toInt64OrNull(JSONExtractString(o, 'microtimestamp')), NULL);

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

-- No row could give back an object with a name twice or with a field called as a part of `extra`.
CREATE OR REPLACE FUNCTION under_plain AS (o) ->
    JSONType(o) = 'Object' AND length(arrayDistinct(JSONExtractKeys(o))) = length(JSONExtractKeys(o))
        AND NOT hasAny(JSONExtractKeys(o), ['_frame', '_level']);

-- 4 The view. `shape` is the only place that decides which table a line belongs to.

CREATE OR REPLACE VIEW under_frames AS
SELECT
    *,
    multiIf(
        shape IN ('kraken_trades', 'bitstamp_trades'), 'under_trades',
        shape IN ('kraken_book', 'bitstamp_book'), 'under_book',
        shape IN ('bitstamp_orders', 'bitstamp_whole_book'), 'under_orders',
        'notes') AS goes_to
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
            '') AS shape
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
);
