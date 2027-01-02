-- perp_quotes: one row for each `ticker` of the `perps` stream: last price, best bid and ask
-- with their sizes, volume, open interest, the funding rate, and the mark and reference prices.
-- All prices are in dollars for one contract.
--
-- A price with its time, and the funding rate, are objects in the frame. Such an object is in
-- its columns only when the columns give all of it back. Otherwise all its columns are NULL
-- and the object is whole in `extra`.
-- The three `*_notional` columns: Kalshi documents "dollars" and no number of decimals. Six is
-- a guess. A wrong guess loses nothing: the text is then in `extra`, and `lake_unknown` names it.
-- `ask` is NULL while nobody sells: Kalshi then sends 922337203685477.5807, and that text is in `extra`.
-- Left in `extra`: `time` (to the microsecond) and the frame's `sid`.
WITH
    lake_object(fields, 'reference_price') AS reference,
    length(reference) = 2 AND lake_decimal4(reference, 'price') IS NOT NULL
        AND lake_int(reference, 'ts_ms') IS NOT NULL AS reference_held,
    lake_object(fields, 'settlement_mark_price') AS settlement_mark,
    length(settlement_mark) = 2 AND lake_decimal4(settlement_mark, 'price') IS NOT NULL
        AND lake_int(settlement_mark, 'ts_ms') IS NOT NULL AS settlement_mark_held,
    lake_object(fields, 'liquidation_mark_price') AS liquidation_mark,
    length(liquidation_mark) = 2 AND lake_decimal4(liquidation_mark, 'price') IS NOT NULL
        AND lake_int(liquidation_mark, 'ts_ms') IS NOT NULL AS liquidation_mark_held,
    lake_object(fields, 'funding_rate') AS funding,
    length(funding) = 3 AND lake_float(funding, 'rate') IS NOT NULL
        AND lake_int(funding, 'next_funding_time_ms') IS NOT NULL
        AND lake_int(funding, 'ts_ms') IS NOT NULL AS funding_held
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    lake_time(fields, 'ts_ms') AS ts_ms,
    lake_time(top, 'sending_ts_ms') AS sent_ms,
    lake_extra(
        top, map('type', 1, 'msg', notEmpty(fields), 'sending_ts_ms', sent_ms != 0),
        fields, map('ts_ms', ts_ms != 0, 'market_ticker', ticker != '', 'price', price IS NOT NULL,
            'bid', bid IS NOT NULL, 'ask', ask IS NOT NULL, 'bid_size_fp', bid_size IS NOT NULL,
            'ask_size_fp', ask_size IS NOT NULL, 'last_trade_size_fp', last_size IS NOT NULL,
            'volume', volume IS NOT NULL, 'volume_notional_value_dollars', volume_notional IS NOT NULL,
            'volume_24h', volume_24h IS NOT NULL,
            'volume_24h_notional_value_dollars', volume_24h_notional IS NOT NULL,
            'open_interest', open_interest IS NOT NULL,
            'open_interest_notional_value_dollars', open_interest_notional IS NOT NULL,
            'reference_price', reference_held, 'settlement_mark_price', settlement_mark_held,
            'liquidation_mark_price', liquidation_mark_held, 'funding_rate', funding_held)) AS extra,
    lake_key(fields, 'market_ticker') AS ticker,
    lake_decimal4(fields, 'price') AS price,
    lake_decimal4(fields, 'bid') AS bid,
    lake_decimal4(fields, 'ask') AS ask,
    lake_decimal2(fields, 'bid_size_fp') AS bid_size,
    lake_decimal2(fields, 'ask_size_fp') AS ask_size,
    lake_decimal2(fields, 'last_trade_size_fp') AS last_size,
    lake_decimal2(fields, 'volume') AS volume,
    lake_decimal6(fields, 'volume_notional_value_dollars') AS volume_notional,
    lake_decimal2(fields, 'volume_24h') AS volume_24h,
    lake_decimal6(fields, 'volume_24h_notional_value_dollars') AS volume_24h_notional,
    lake_decimal2(fields, 'open_interest') AS open_interest,
    lake_decimal6(fields, 'open_interest_notional_value_dollars') AS open_interest_notional,
    if(reference_held, lake_decimal4(reference, 'price'), NULL) AS reference_price,
    if(reference_held, lake_int(reference, 'ts_ms'), NULL) AS reference_ts_ms,
    if(settlement_mark_held, lake_decimal4(settlement_mark, 'price'), NULL) AS settlement_mark_price,
    if(settlement_mark_held, lake_int(settlement_mark, 'ts_ms'), NULL) AS settlement_mark_ts_ms,
    if(liquidation_mark_held, lake_decimal4(liquidation_mark, 'price'), NULL) AS liquidation_mark_price,
    if(liquidation_mark_held, lake_int(liquidation_mark, 'ts_ms'), NULL) AS liquidation_mark_ts_ms,
    if(funding_held, lake_float(funding, 'rate'), NULL) AS funding_rate,
    if(funding_held, lake_int(funding, 'next_funding_time_ms'), NULL) AS funding_next_ms,
    if(funding_held, lake_int(funding, 'ts_ms'), NULL) AS funding_ts_ms
FROM frames
WHERE goes_to = 'perp_quotes'
