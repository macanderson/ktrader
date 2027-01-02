-- index_1s: one row for each `cfbenchmarks_value` of the `index` stream: the index that
-- Kalshi's contracts settle on, about once a second, with Kalshi's two running averages.
-- `value` and `source_ts_ms` come out of `data`, the frame of CF Benchmarks that Kalshi passes
-- on as text. `ts_ms` is `received_at`: when Kalshi got it. `body` is the whole message, byte
-- for byte. The three numbers are equal to the text's or NULL (`lake_number18`).
-- `extra` is `{}` unless the message has a field that is new, or one that its column cannot
-- hold: `lake_unknown('index_1s', extra)` names both. `data` and the two averages exist to
-- carry a value, so each counts as held only with a value that its column holds.
WITH
    JSONExtractKeysAndValuesRaw(ifNull(lake_text(fields, 'data'), '')) AS data
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    lake_time(fields, 'received_at') AS ts_ms,
    lake_time(top, 'sending_ts_ms') AS sent_ms,
    lake_extra(
        top, map('type', 1, 'msg', notEmpty(fields), 'sending_ts_ms', sent_ms != 0, 'sid', 1, 'seq', 1),
        fields, map('index_id', index_id != '', 'received_at', ts_ms != 0,
            'data', value IS NOT NULL AND (NOT lake_has(data, 'time') OR source_ts_ms IS NOT NULL),
            'avg_60s_data', avg_60s IS NOT NULL,
            'last_60s_windowed_average_15min', avg_60s_15min IS NOT NULL)) AS extra,
    lake_key(fields, 'index_id') AS index_id,
    lake_number18(data, 'value') AS value,
    lake_int(data, 'time') AS source_ts_ms,
    lake_number18(lake_object(fields, 'avg_60s_data'), 'value') AS avg_60s,
    lake_number18(lake_object(fields, 'last_60s_windowed_average_15min'), 'value') AS avg_60s_15min,
    body
FROM frames
WHERE goes_to = 'index_1s'
