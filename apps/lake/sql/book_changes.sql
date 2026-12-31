-- book_changes: one row for each `orderbook_delta` of the `books-*` streams.
-- `side: "no"` carries a YES price (`apps/tape/README.md`, "Format"). `sid` and `seq` belong to
-- one connection of one node. Left in `extra`: `ts` (the time to the microsecond), and
-- `client_order_id` and `subaccount` when the change came from an order of the recorder's own key.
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
            'side', side IS NOT NULL, 'price_dollars', price IS NOT NULL, 'delta_fp', delta IS NOT NULL,
            'clock', clock IS NOT NULL)) AS extra,
    lake_key(fields, 'market_ticker') AS ticker,
    lake_text(fields, 'market_id') AS market_id,
    lake_text(fields, 'side') AS side,
    lake_decimal4(fields, 'price_dollars') AS price,
    lake_decimal2(fields, 'delta_fp') AS delta,
    lake_int(fields, 'clock') AS clock,
    lake_int(top, 'sid') AS sid,
    lake_int(top, 'seq') AS seq
FROM frames
WHERE goes_to = 'book_changes'
