-- Rows of `trades` (the fixed contract of the all-data spec) from the stream `past-trades`:
-- one row for each trade that Kalshi's REST API gave. Run past_frames.sql first.
-- The columns and their types are those of apps/lake/sql/trades.sql, so both fill one table.
--
-- A column holds a field only when it gives the field back exactly: a price is text with four
-- decimals, a count text with two. Otherwise the column is NULL and the field is whole in
-- `extra`, like every field that has no column. `created_time` is always in `extra`: `ts_ms`
-- cuts it to milliseconds. The path that gave the trade is `extra._frame.from`.
-- REST has no `sid` and no `seq`. `sent_ms` is the `Date` header of Kalshi's answer.
-- The tape records the same trades from 30 December 2026 on, and a trade on the edge of an hour
-- can stand in the files of two hours (../trades.go): count by `trade_id`.
-- A number that is not text in a field without a column passes ClickHouse's JSON functions as
-- a 64-bit float: 2.50 is 2.5 in `extra`. The raw file keeps every letter.
-- This SELECT does not know which rows are sealed: whoever runs it sorts them, as for every
-- other row of `trades`.
WITH
    name -> if(JSONType(msg, name) = 'String', JSONExtractString(msg, name), NULL) AS text_of,
    name -> if(toDecimalString(toDecimal64OrNull(JSONExtractString(msg, name), 4), 4) = JSONExtractString(msg, name),
        toDecimal64OrNull(JSONExtractString(msg, name), 4), NULL) AS price_of,
    map('trade_id', trade_id != '', 'ticker', ticker != '', 'count_fp', qty IS NOT NULL,
        'yes_price_dollars', yes_price IS NOT NULL, 'no_price_dollars', no_price IS NOT NULL,
        'taker_side', taker_side IS NOT NULL, 'taker_outcome_side', taker_outcome_side IS NOT NULL,
        'taker_book_side', taker_book_side IS NOT NULL, 'is_block_trade', is_block IS NOT NULL) AS taken
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    ifNull(toUnixTimestamp64Milli(parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'created_time'), 3, 'UTC')), 0) AS ts_ms,
    sent_ms,
    concat('{', arrayStringConcat(arrayConcat(
        arrayMap(f -> concat(toJSONString(f.1), ':', f.2), arrayFilter(f -> NOT taken[f.1], JSONExtractKeysAndValuesRaw(msg))),
        if(empty(around), [], [concat('"_frame":{', arrayStringConcat(around, ','), '}')])), ','), '}') AS extra,
    ifNull(text_of('ticker'), '') AS ticker,
    ifNull(text_of('trade_id'), '') AS trade_id,
    price_of('yes_price_dollars') AS yes_price,
    price_of('no_price_dollars') AS no_price,
    if(toDecimalString(toDecimal64OrNull(JSONExtractString(msg, 'count_fp'), 2), 2) = JSONExtractString(msg, 'count_fp'),
        toDecimal64OrNull(JSONExtractString(msg, 'count_fp'), 2), NULL) AS qty,
    text_of('taker_side') AS taker_side,
    text_of('taker_outcome_side') AS taker_outcome_side,
    text_of('taker_book_side') AS taker_book_side,
    CAST(if(JSONType(msg, 'is_block_trade') = 'Bool', JSONExtractBool(msg, 'is_block_trade'), NULL) AS Nullable(Bool)) AS is_block,
    CAST(NULL AS Nullable(Int64)) AS sid,
    CAST(NULL AS Nullable(Int64)) AS seq
FROM past_frames
WHERE goes_to = 'trades'
