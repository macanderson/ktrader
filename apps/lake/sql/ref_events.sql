-- ref_events: one row for each event that Kalshi's REST API gave, as it was at that moment.
-- A row is a line, not a version: the same event_ticker comes again whenever an answer named it again,
-- changed or not (../reference/README.md, "Tables"). The newest is `argMax(<column>, recv_ns)` by `event_ticker`,
-- and versions are counted as `uniqExact(event_ticker, body)`, never as `count()`.
--
-- Reads `raw_lines (src_key String, src_line UInt32, node String, line String)`: the lines of
-- files below `rest/v1/`, as `LineAsString`. `../reference/lists.go` says what a line holds.
-- Columns carry Kalshi's own field names. `body` is the object byte for byte. `extra` is a
-- JSON object of the fields that have no column: a field that Kalshi adds lands there. Its
-- values are written anew by ClickHouse (`2.50` becomes `2.5`), `body` has them as sent.
-- `../reference/sql_test.go` checks every column against the object of this kind in `../reference/madeup_test.go`.
WITH
    substring(line, position(line, '\t') + 1) AS frame,
    -- Cut out, not parsed: a JSON function would write numbers and escapes anew.
    position(frame, ',"msg":') AS msg_at,
    substring(frame, msg_at + 7, length(frame) - msg_at - 7) AS msg,
    ['event_ticker', 'series_ticker', 'sub_title', 'title', 'collateral_return_type', 'mutually_exclusive', 'category', 'strike_date', 'strike_period', 'markets', 'product_metadata', 'settlement_sources', 'last_updated_ts', 'fee_type_override', 'fee_multiplier_override', 'exchange_index'] AS has_column
SELECT
    toUInt64OrZero(substring(line, 1, position(line, '\t') - 1)) AS recv_ns,
    node,
    src_key,
    src_line,
    ifNull(toUnixTimestamp64Milli(parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'last_updated_ts'), 3, 'UTC')), 0) AS ts_ms,
    JSONExtractInt(frame, 'sent_ms') AS sent_ms,
    concat('{', arrayStringConcat(arrayMap(pair -> concat(toJSONString(pair.1), ':', pair.2),
        arrayFilter(pair -> NOT has(has_column, pair.1), JSONExtractKeysAndValuesRaw(msg))), ','), '}') AS extra,
    JSONExtractString(frame, 'from') AS via,
    JSONExtractString(msg, 'event_ticker') AS event_ticker,
    JSONExtractString(msg, 'series_ticker') AS series_ticker,
    JSONExtractString(msg, 'sub_title') AS sub_title,
    JSONExtractString(msg, 'title') AS title,
    JSONExtractString(msg, 'collateral_return_type') AS collateral_return_type,
    JSONExtract(msg, 'mutually_exclusive', 'Nullable(Bool)') AS mutually_exclusive,
    JSONExtractString(msg, 'category') AS category,
    parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'strike_date'), 6, 'UTC') AS strike_date,
    JSONExtractString(msg, 'strike_period') AS strike_period,
    JSONExtractRaw(msg, 'markets') AS markets,
    JSONExtractRaw(msg, 'product_metadata') AS product_metadata,
    JSONExtractRaw(msg, 'settlement_sources') AS settlement_sources,
    parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'last_updated_ts'), 6, 'UTC') AS last_updated_ts,
    JSONExtractString(msg, 'fee_type_override') AS fee_type_override,
    JSONExtract(msg, 'fee_multiplier_override', 'Nullable(Float64)') AS fee_multiplier_override,
    JSONExtract(msg, 'exchange_index', 'Nullable(Int64)') AS exchange_index,
    msg AS body
FROM raw_lines
WHERE line != '' AND JSONExtractString(frame, 'type') = 'event'
ORDER BY event_ticker, recv_ns, src_line
