-- quotes: one row for each `ticker` of the `ticker` stream: last price, best bid and ask with
-- their sizes (the volume at the bid and at the ask), volume and open interest of one market.
-- Left in `extra`: `ts` (whole seconds), `time` (to the microsecond) and the frame's `sid`.
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    lake_time(fields, 'ts_ms') AS ts_ms,
    lake_time(top, 'sending_ts_ms') AS sent_ms,
    lake_extra(
        top, map('type', 1, 'msg', notEmpty(fields), 'sending_ts_ms', sent_ms != 0),
        fields, map('ts_ms', ts_ms != 0, 'market_ticker', ticker != '', 'market_id', market_id IS NOT NULL,
            'price_dollars', price IS NOT NULL, 'yes_bid_dollars', bid IS NOT NULL, 'yes_ask_dollars', ask IS NOT NULL,
            'yes_bid_size_fp', bid_size IS NOT NULL, 'yes_ask_size_fp', ask_size IS NOT NULL,
            'last_trade_size_fp', last_size IS NOT NULL, 'volume_fp', volume IS NOT NULL,
            'open_interest_fp', open_interest IS NOT NULL, 'dollar_volume', dollar_volume IS NOT NULL,
            'dollar_open_interest', dollar_open_interest IS NOT NULL)) AS extra,
    lake_key(fields, 'market_ticker') AS ticker,
    lake_text(fields, 'market_id') AS market_id,
    lake_decimal4(fields, 'price_dollars') AS price,
    lake_decimal4(fields, 'yes_bid_dollars') AS bid,
    lake_decimal4(fields, 'yes_ask_dollars') AS ask,
    lake_decimal2(fields, 'yes_bid_size_fp') AS bid_size,
    lake_decimal2(fields, 'yes_ask_size_fp') AS ask_size,
    lake_decimal2(fields, 'last_trade_size_fp') AS last_size,
    lake_decimal2(fields, 'volume_fp') AS volume,
    lake_decimal2(fields, 'open_interest_fp') AS open_interest,
    lake_int(fields, 'dollar_volume') AS dollar_volume,
    lake_int(fields, 'dollar_open_interest') AS dollar_open_interest
FROM frames
WHERE goes_to = 'quotes'
