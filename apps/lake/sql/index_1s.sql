-- index_1s: one row for each `cfbenchmarks_value` of the `index` stream: the index that
-- Kalshi's contracts settle on, about once a second, with Kalshi's two running averages.
-- `value` and `source_ts_ms` come out of `data`, the frame of CF Benchmarks that Kalshi passes
-- on as text. `ts_ms` is `received_at`: when Kalshi got it. `body` is the whole message, byte
-- for byte. `extra` is `{}` unless the message has a field that `known` does not name.
WITH
    ['index_id', 'received_at', 'data', 'avg_60s_data', 'last_60s_windowed_average_15min'] AS known,
    JSONExtractKeysAndValuesRaw(ifNull(lake_text(fields, 'data'), '')) AS data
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
    toDecimal128OrNull(lake_unquoted(data, 'value'), 8) AS value,
    lake_int(data, 'time') AS source_ts_ms,
    lake_decimal8(lake_object(fields, 'avg_60s_data'), 'value') AS avg_60s,
    lake_decimal8(lake_object(fields, 'last_60s_windowed_average_15min'), 'value') AS avg_60s_15min,
    body
FROM frames
WHERE goes_to = 'index_1s'
