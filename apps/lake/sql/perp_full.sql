-- perp_full: one row for each `orderbook_snapshot` of the `perps-books` stream: the whole book
-- of a perpetual future, `bid` and `ask` with prices in dollars. Kalshi gives a full book no
-- time of its own, so `ts_ms` is 0: order by `recv_ns`. Left in `extra`: the frame's `id`.
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    lake_time(fields, 'ts_ms') AS ts_ms,
    lake_time(top, 'sending_ts_ms') AS sent_ms,
    lake_extra(
        top, map('type', 1, 'msg', notEmpty(fields), 'sending_ts_ms', sent_ms != 0,
            'sid', sid IS NOT NULL, 'seq', seq IS NOT NULL),
        fields, map('ts_ms', ts_ms != 0, 'market_ticker', ticker != '', 'market_id', market_id IS NOT NULL,
            'bid', notEmpty(bid), 'ask', notEmpty(ask), 'clock', clock IS NOT NULL)) AS extra,
    lake_key(fields, 'market_ticker') AS ticker,
    lake_text(fields, 'market_id') AS market_id,
    lake_levels(fields, 'bid') AS bid,
    lake_levels(fields, 'ask') AS ask,
    lake_int(fields, 'clock') AS clock,
    lake_int(top, 'sid') AS sid,
    lake_int(top, 'seq') AS seq
FROM frames
WHERE goes_to = 'perp_full'
