-- ref_series: one row for each series that Kalshi's REST API gave, as it was at that moment.
-- A row is a line, not a version: the same ticker comes again whenever an answer named it again,
-- changed or not (../reference/README.md, "Tables"). The newest is `argMax(<column>, recv_ns)` by `ticker`,
-- and versions are counted as `uniqExact(ticker, body)`, never as `count()`.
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
    ['ticker', 'frequency', 'title', 'category', 'categories', 'tags', 'settlement_sources', 'contract_url', 'contract_terms_url', 'product_metadata', 'fee_type', 'fee_multiplier', 'additional_prohibitions', 'volume_fp', 'last_updated_ts', 'exchange_index'] AS has_column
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
    JSONExtractString(msg, 'ticker') AS ticker,
    JSONExtractString(msg, 'frequency') AS frequency,
    JSONExtractString(msg, 'title') AS title,
    JSONExtractString(msg, 'category') AS category,
    JSONExtract(msg, 'categories', 'Array(String)') AS categories,
    JSONExtract(msg, 'tags', 'Array(String)') AS tags,
    JSONExtractRaw(msg, 'settlement_sources') AS settlement_sources,
    JSONExtractString(msg, 'contract_url') AS contract_url,
    JSONExtractString(msg, 'contract_terms_url') AS contract_terms_url,
    JSONExtractRaw(msg, 'product_metadata') AS product_metadata,
    JSONExtractString(msg, 'fee_type') AS fee_type,
    JSONExtract(msg, 'fee_multiplier', 'Nullable(Float64)') AS fee_multiplier,
    JSONExtract(msg, 'additional_prohibitions', 'Array(String)') AS additional_prohibitions,
    toDecimal64OrNull(JSONExtractString(msg, 'volume_fp'), 6) AS volume_fp,
    parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'last_updated_ts'), 6, 'UTC') AS last_updated_ts,
    JSONExtract(msg, 'exchange_index', 'Nullable(Int64)') AS exchange_index,
    msg AS body
FROM raw_lines
WHERE line != '' AND JSONExtractString(frame, 'type') = 'series'
ORDER BY ticker, recv_ns, src_line
