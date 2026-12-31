-- trades: one row for each `trade` of the `trades` stream. Both nodes record every trade:
-- join them by `trade_id`. Left in `extra`: `ts`, the time in whole seconds.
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
            'yes_price_dollars', yes_price IS NOT NULL, 'no_price_dollars', no_price IS NOT NULL,
            'count_fp', qty IS NOT NULL, 'taker_side', taker_side IS NOT NULL,
            'taker_outcome_side', taker_outcome_side IS NOT NULL, 'taker_book_side', taker_book_side IS NOT NULL,
            'is_block_trade', is_block IS NOT NULL)) AS extra,
    lake_key(fields, 'market_ticker') AS ticker,
    lake_key(fields, 'trade_id') AS trade_id,
    lake_decimal4(fields, 'yes_price_dollars') AS yes_price,
    lake_decimal4(fields, 'no_price_dollars') AS no_price,
    lake_decimal2(fields, 'count_fp') AS qty,
    lake_text(fields, 'taker_side') AS taker_side,
    lake_text(fields, 'taker_outcome_side') AS taker_outcome_side,
    lake_text(fields, 'taker_book_side') AS taker_book_side,
    lake_bool(fields, 'is_block_trade') AS is_block,
    lake_int(top, 'sid') AS sid,
    lake_int(top, 'seq') AS seq
FROM frames
WHERE goes_to = 'trades'
