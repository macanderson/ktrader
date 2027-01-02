-- index_5hz: one row for each `cfbenchmarks_value_5hz` of the `index-5hz` stream: the same
-- index up to five times a second. Kalshi sends no averages here, so `avg_60s` and
-- `avg_60s_15min` are NULL: the columns are there so that the table reads like `index_1s`.
-- `ts_ms` is `received_at`: when Kalshi got it. `body` is the whole message, byte for byte.
-- `value` is equal to the text of `value_usd` or NULL (`lake_number18`).
-- `extra` is `{}` unless the message has a field that is new, or one that its column cannot
-- hold: `lake_unknown('index_5hz', extra)` names both. No column reads `data` here.
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    lake_time(fields, 'received_at') AS ts_ms,
    lake_time(top, 'sending_ts_ms') AS sent_ms,
    lake_extra(
        top, map('type', 1, 'msg', notEmpty(fields), 'sending_ts_ms', sent_ms != 0, 'sid', 1, 'seq', 1),
        fields, map('index_id', index_id != '', 'value_usd', value IS NOT NULL,
            'source_ts_ms', source_ts_ms IS NOT NULL, 'received_at', ts_ms != 0, 'data', 1)) AS extra,
    lake_key(fields, 'index_id') AS index_id,
    lake_number18(fields, 'value_usd') AS value,
    lake_int(fields, 'source_ts_ms') AS source_ts_ms,
    CAST(NULL AS Nullable(Decimal(38, 8))) AS avg_60s,
    CAST(NULL AS Nullable(Decimal(38, 8))) AS avg_60s_15min,
    body
FROM frames
WHERE goes_to = 'index_5hz'
