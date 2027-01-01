-- Rows of `trades` from what was downloaded before the lake: the Parquet files that
-- research/fetch/kalshi_trades.py wrote, one for each series and UTC day
-- (`<series>/<day>.parquet`: trade_id, ticker, created_time, yes_price, no_price, count,
-- taker_side, taker_price, taker_notional_usd, is_block_trade).
-- In: a table or view `have` with those columns and (src_key String, src_line UInt32).
-- Out: the columns and types of apps/lake/sql/trades.sql.
--
-- These files hold prices and counts as floating point. Kalshi sends prices with four decimals and
-- counts with two, so they are rounded to that and are exact again. The walk of `past` brings the
-- same trades as Kalshi sent them (`node = 'rest'`): where both are there, take that one and
-- join by `trade_id`. `taker_side` in these files is Kalshi's `taker_outcome_side`.
-- This SELECT does not know which rows are sealed, and files of KXBTC15M can hold such days.
-- Run it only through the loader, which sorts every row of `trades`.
SELECT
    toUInt64(0) AS recv_ns,
    'data' AS node,
    src_key,
    src_line,
    toUnixTimestamp64Milli(assumeNotNull(created_time)) AS ts_ms,
    toInt64(0) AS sent_ms,
    concat('{"created_time":', toJSONString(concat(replaceOne(toString(assumeNotNull(created_time), 'UTC'), ' ', 'T'), 'Z')), '}') AS extra,
    ifNull(ticker, '') AS ticker,
    ifNull(trade_id, '') AS trade_id,
    toDecimal64(toInt64(round(yes_price * 10000)), 4) / 10000 AS yes_price,
    toDecimal64(toInt64(round(no_price * 10000)), 4) / 10000 AS no_price,
    toDecimal64(toInt64(round(count * 100)), 2) / 100 AS qty,
    taker_side,
    taker_side AS taker_outcome_side,
    CAST(NULL AS Nullable(String)) AS taker_book_side,
    is_block_trade AS is_block,
    CAST(NULL AS Nullable(Int64)) AS sid,
    CAST(NULL AS Nullable(Int64)) AS seq
FROM have
WHERE created_time IS NOT NULL
