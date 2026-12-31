-- index_5hz: one row for each `cfbenchmarks_value_5hz` of the `index-5hz` stream: the same
-- index up to five times a second. Kalshi sends no averages here, so `avg_60s` and
-- `avg_60s_15min` are NULL: the columns are there so that the table reads like `index_1s`.
-- `ts_ms` is `received_at`: when Kalshi got it. `body` is the whole message, byte for byte.
-- `extra` is `{}` unless the message has a field that `known` does not name.
WITH
    ['index_id', 'value_usd', 'source_ts_ms', 'received_at', 'data'] AS known
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    lake_time(fields, 'received_at') AS ts_ms,
    lake_time(top, 'sending_ts_ms') AS sent_ms,
    lake_extra(
        top, map('type', 1, 'msg', 1, 'sending_ts_ms', 1, 'sid', 1, 'seq', 1),
        fields, mapFromArrays(known, arrayMap(name -> 1, known))) AS extra,
    lake_key(fields, 'index_id') AS index_id,
    toDecimal128OrNull(lake_unquoted(fields, 'value_usd'), 8) AS value,
    lake_int(fields, 'source_ts_ms') AS source_ts_ms,
    CAST(NULL AS Nullable(Decimal(38, 8))) AS avg_60s,
    CAST(NULL AS Nullable(Decimal(38, 8))) AS avg_60s_15min,
    body
FROM frames
WHERE goes_to = 'index_5hz'
