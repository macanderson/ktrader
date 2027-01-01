-- Rows of `candles_1m` from the stream `past-candles`: one minute of one market, with the best
-- YES bid and ask at its open, low, high and close, the traded prices, volume and open
-- interest. Run past_frames.sql first. The fixed contract of the all-data spec has no table
-- for candles yet: this file is the proposal for it.
--
-- The live endpoint names a price `open_dollars` and the volume `volume_fp`, the archive `open`
-- and `volume`. Both land in the same columns, and `extra._frame.from` is the path that gave it.
-- `ts_ms` is the start of the minute, `end_ts` Kalshi's `end_period_ts` in seconds.
-- A column holds a field only when it gives the field back exactly: a price is text with four
-- decimals, volume and open interest text with two. A price is also NULL when Kalshi sent
-- null: a minute without a trade has no traded price. `yes_bid`, `yes_ask` or `price` is whole
-- in `extra` as soon as one of its fields has no column or is not exact, and so is every field
-- that has no column. A candle that carries both names of a field fills the column from the
-- live one, and the other is in `extra`: `volume` beside `volume_fp`, and the whole of `yes_bid`
-- when it has `open` beside `open_dollars`. A number that is not text passes ClickHouse's JSON
-- functions as a 64-bit float there: 2.50 is 2.5. The raw file keeps every letter.
WITH
    text -> if(toDecimalString(toDecimal64OrNull(text, 4), 4) = text, toDecimal64OrNull(text, 4), NULL) AS exact4,
    text -> if(toDecimalString(toDecimal64OrNull(text, 2), 2) = text, toDecimal64OrNull(text, 2), NULL) AS exact2,
    (part, name) -> exact4(if(JSONHas(msg, part, concat(name, '_dollars')),
        JSONExtractString(msg, part, concat(name, '_dollars')), JSONExtractString(msg, part, name))) AS price,
    (part, names) -> arrayAll(
        f -> has(names, replaceRegexpOne(f.1, '_dollars$', '')) AND (f.2 = 'null' OR exact4(JSONExtractString(f.2)) IS NOT NULL)
            -- `open` beside `open_dollars`: the column takes the second, so nothing holds the first.
            AND NOT (f.1 NOT LIKE '%\\_dollars' AND JSONHas(msg, part, concat(f.1, '_dollars'))),
        JSONExtractKeysAndValuesRaw(JSONExtractRaw(msg, part))) AS held,
    ['open', 'low', 'high', 'close'] AS quote_names,
    ['open', 'low', 'high', 'close', 'mean', 'previous'] AS price_names,
    map('end_period_ts', end_ts IS NOT NULL,
        'yes_bid', held('yes_bid', quote_names), 'yes_ask', held('yes_ask', quote_names), 'price', held('price', price_names),
        'volume', volume IS NOT NULL AND NOT JSONHas(msg, 'volume_fp'), 'volume_fp', volume IS NOT NULL,
        'open_interest', open_interest IS NOT NULL AND NOT JSONHas(msg, 'open_interest_fp'), 'open_interest_fp', open_interest IS NOT NULL) AS taken
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    ifNull((end_ts - 60) * 1000, 0) AS ts_ms,
    sent_ms,
    concat('{', arrayStringConcat(arrayConcat(
        arrayMap(f -> concat(toJSONString(f.1), ':', f.2), arrayFilter(f -> NOT taken[f.1], JSONExtractKeysAndValuesRaw(msg))),
        if(empty(around), [], [concat('"_frame":{', arrayStringConcat(around, ','), '}')])), ','), '}') AS extra,
    JSONExtractString(frame, 'ticker') AS ticker,
    JSONExtract(msg, 'end_period_ts', 'Nullable(Int64)') AS end_ts,
    price('yes_bid', 'open') AS bid_open,
    price('yes_bid', 'low') AS bid_low,
    price('yes_bid', 'high') AS bid_high,
    price('yes_bid', 'close') AS bid_close,
    price('yes_ask', 'open') AS ask_open,
    price('yes_ask', 'low') AS ask_low,
    price('yes_ask', 'high') AS ask_high,
    price('yes_ask', 'close') AS ask_close,
    price('price', 'open') AS price_open,
    price('price', 'low') AS price_low,
    price('price', 'high') AS price_high,
    price('price', 'close') AS price_close,
    price('price', 'mean') AS price_mean,
    price('price', 'previous') AS price_previous,
    exact2(if(JSONHas(msg, 'volume_fp'), JSONExtractString(msg, 'volume_fp'), JSONExtractString(msg, 'volume'))) AS volume,
    exact2(if(JSONHas(msg, 'open_interest_fp'), JSONExtractString(msg, 'open_interest_fp'), JSONExtractString(msg, 'open_interest'))) AS open_interest
FROM past_frames
WHERE goes_to = 'candles_1m'
