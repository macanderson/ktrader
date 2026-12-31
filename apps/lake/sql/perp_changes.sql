-- perp_changes: one row for each `orderbook_delta` of the `perps-books` stream.
-- `side` is `bid` or `ask` and `price` is in dollars: no YES or NO here. A price times
-- 1/`contract_size` is the price of the underlying (`apps/tape/README.md`, "Format").
-- Kalshi documents no `market_id` and no `clock` for these: the columns are there so that
-- the table reads like `book_changes`. Left in `extra`: `ts`, and what marks an order of the
-- recorder's own key (`last_update_reason`, `client_order_id`, `subaccount`, `subaccount_type`).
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
            'side', side IS NOT NULL, 'price', price IS NOT NULL, 'delta', delta IS NOT NULL,
            'clock', clock IS NOT NULL)) AS extra,
    lake_key(fields, 'market_ticker') AS ticker,
    lake_text(fields, 'market_id') AS market_id,
    lake_text(fields, 'side') AS side,
    lake_decimal4(fields, 'price') AS price,
    lake_decimal2(fields, 'delta') AS delta,
    lake_int(fields, 'clock') AS clock,
    lake_int(top, 'sid') AS sid,
    lake_int(top, 'seq') AS seq
FROM frames
WHERE goes_to = 'perp_changes'
