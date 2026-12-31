-- life: one row for each message about a market or an event itself: made, opened, changed,
-- decided, settled. From the streams `life`, `life-combos` and `life-cover`, and from `perps`
-- what the margin exchange says about a perpetual future (opening auction, exchange status,
-- corporate actions). `kind` is Kalshi's message type, `event_type` what happened.
--
-- `body` is the whole message, byte for byte: titles, rules and strikes are in there
-- (`JSONExtractString(body, 'msg', 'additional_metadata', 'title')`). The columns are for what
-- people ask first, and one that cannot hold its field is NULL. `series` is Kalshi's
-- `series_ticker` where the message has one, else the ticker up to its first `-`.
-- `extra` is `{}` unless the message has a field that `known` does not name.
WITH
    ['market_ticker', 'event_ticker', 'series_ticker', 'event_type', 'exchange_index', 'open_ts', 'close_ts',
        'determination_ts', 'settled_ts', 'result', 'settlement_value', 'is_deactivated', 'additional_metadata',
        'price_level_structure', 'price_ranges', 'title', 'subtitle', 'collateral_return_type', 'strike_date',
        'strike_period', 'strike_type', 'floor_strike', 'cap_strike', 'custom_strike', 'yes_sub_title',
        'no_sub_title', 'milestone_id', 'last_updated_ts_us', 'milestone', 'fee_type_override',
        'fee_multiplier_override', 'finalized_ts',
        -- the margin exchange
        'is_pre_open', 'pre_open', 'indicative_opening_price', 'price', 'count', 'ts_ms', 'instrument_type',
        'exchange_active', 'trading_active', 'corporate_action'] AS known,
    lake_object(fields, 'corporate_action') AS action,
    lake_object(fields, 'additional_metadata') AS metadata
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    if(empty(action), lake_time(fields, 'ts_ms'), lake_time(action, 'ts_ms')) AS ts_ms,
    lake_time(top, 'sending_ts_ms') AS sent_ms,
    lake_extra(
        top, map('type', 1, 'msg', 1, 'sending_ts_ms', 1, 'sid', 1, 'seq', 1),
        fields, mapFromArrays(known, arrayMap(name -> 1, known))) AS extra,
    type AS kind,
    if(empty(action), lake_text(fields, 'event_type'), lake_text(action, 'type')) AS event_type,
    if(empty(action), lake_key(fields, 'market_ticker'), lake_key(action, 'market_ticker')) AS ticker,
    coalesce(lake_text(fields, 'event_ticker'), lake_text(metadata, 'event_ticker')) AS event_ticker,
    coalesce(lake_text(fields, 'series_ticker'),
        splitByChar('-', if(ticker != '', ticker, ifNull(event_ticker, '')))[1]) AS series,
    lake_int(fields, 'open_ts') AS open_ts,
    lake_int(fields, 'close_ts') AS close_ts,
    lake_text(fields, 'result') AS result,
    lake_decimal4(fields, 'settlement_value') AS settlement_value,
    body
FROM frames
WHERE goes_to = 'life'
