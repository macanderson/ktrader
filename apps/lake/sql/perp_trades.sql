-- perp_trades: one row for each `trade` of the `perps` stream. `taker_side` is `bid` when the
-- taker bought and `ask` when the taker sold. `price` is in dollars.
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
        fields, map('ts_ms', ts_ms != 0, 'market_ticker', ticker != '', 'trade_id', trade_id != '',
            'price', price IS NOT NULL, 'count', qty IS NOT NULL, 'taker_side', taker_side IS NOT NULL,
            'is_block_trade', is_block IS NOT NULL)) AS extra,
    lake_key(fields, 'market_ticker') AS ticker,
    lake_key(fields, 'trade_id') AS trade_id,
    lake_decimal4(fields, 'price') AS price,
    lake_decimal2(fields, 'count') AS qty,
    lake_text(fields, 'taker_side') AS taker_side,
    lake_bool(fields, 'is_block_trade') AS is_block,
    lake_int(top, 'sid') AS sid,
    lake_int(top, 'seq') AS seq
FROM frames
WHERE goes_to = 'perp_trades'
