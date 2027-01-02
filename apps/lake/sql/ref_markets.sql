-- ref_markets: one row for each market that Kalshi's REST API gave, as it was at that moment.
-- A row is a line, not a version: the same ticker comes again whenever an answer named it again,
-- changed or not (../reference/README.md, "Tables"). The newest is `argMax(<column>, recv_ns)` by `ticker`,
-- and versions are counted as `uniqExact(ticker, body)`, never as `count()`.
--
-- Reads `raw_lines (src_key String, src_line UInt32, node String, line String)`: the lines of
-- files below `rest/v1/`, as `LineAsString`. `../reference/lists.go` says what a line holds.
-- Columns carry Kalshi's own field names. `body` is the object byte for byte. `extra` is a
-- JSON object of the fields that have no column: a field that Kalshi adds lands there. Its
-- values are written anew by ClickHouse (`2.50` becomes `2.5`), `body` has them as sent.
-- `../reference/sql_test.go` checks every column against the object of this kind in `../reference/madeup_test.go`.
WITH
    substring(line, position(line, '\t') + 1) AS frame,
    -- Cut out, not parsed: a JSON function would write numbers and escapes anew.
    position(frame, ',"msg":') AS msg_at,
    substring(frame, msg_at + 7, length(frame) - msg_at - 7) AS msg,
    ['ticker', 'event_ticker', 'market_type', 'title', 'subtitle', 'yes_sub_title', 'no_sub_title', 'created_time', 'updated_time', 'open_time', 'close_time', 'expected_expiration_time', 'latest_expiration_time', 'settlement_timer_seconds', 'status', 'yes_bid_dollars', 'yes_bid_size_fp', 'yes_ask_dollars', 'yes_ask_size_fp', 'no_bid_dollars', 'no_ask_dollars', 'last_price_dollars', 'volume_fp', 'volume_24h_fp', 'result', 'can_close_early', 'open_interest_fp', 'notional_value_dollars', 'previous_yes_bid_dollars', 'previous_yes_ask_dollars', 'previous_price_dollars', 'settlement_value_dollars', 'settlement_ts', 'settlement_bounds_type', 'settlement_floor_dollars', 'expiration_value', 'occurrence_datetime', 'fee_waiver_expiration_time', 'early_close_condition', 'strike_type', 'floor_strike', 'cap_strike', 'custom_strike', 'rules_primary', 'rules_secondary', 'mve_collection_ticker', 'mve_selected_legs', 'allowed_leg_misses', 'primary_participant_key', 'price_level_structure', 'price_ranges', 'is_provisional', 'exchange_index'] AS has_column
SELECT
    toUInt64OrZero(substring(line, 1, position(line, '\t') - 1)) AS recv_ns,
    node,
    src_key,
    src_line,
    ifNull(toUnixTimestamp64Milli(parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'updated_time'), 3, 'UTC')), 0) AS ts_ms,
    JSONExtractInt(frame, 'sent_ms') AS sent_ms,
    concat('{', arrayStringConcat(arrayMap(pair -> concat(toJSONString(pair.1), ':', pair.2),
        arrayFilter(pair -> NOT has(has_column, pair.1), JSONExtractKeysAndValuesRaw(msg))), ','), '}') AS extra,
    JSONExtractString(frame, 'from') AS via,
    splitByChar('-', JSONExtractString(msg, 'ticker'))[1] AS series,
    JSONExtractString(msg, 'ticker') AS ticker,
    JSONExtractString(msg, 'event_ticker') AS event_ticker,
    JSONExtractString(msg, 'market_type') AS market_type,
    JSONExtractString(msg, 'title') AS title,
    JSONExtractString(msg, 'subtitle') AS subtitle,
    JSONExtractString(msg, 'yes_sub_title') AS yes_sub_title,
    JSONExtractString(msg, 'no_sub_title') AS no_sub_title,
    parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'created_time'), 6, 'UTC') AS created_time,
    parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'updated_time'), 6, 'UTC') AS updated_time,
    parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'open_time'), 6, 'UTC') AS open_time,
    parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'close_time'), 6, 'UTC') AS close_time,
    parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'expected_expiration_time'), 6, 'UTC') AS expected_expiration_time,
    parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'latest_expiration_time'), 6, 'UTC') AS latest_expiration_time,
    JSONExtract(msg, 'settlement_timer_seconds', 'Nullable(Int64)') AS settlement_timer_seconds,
    JSONExtractString(msg, 'status') AS status,
    toDecimal64OrNull(JSONExtractString(msg, 'yes_bid_dollars'), 6) AS yes_bid_dollars,
    toDecimal64OrNull(JSONExtractString(msg, 'yes_bid_size_fp'), 6) AS yes_bid_size_fp,
    toDecimal64OrNull(JSONExtractString(msg, 'yes_ask_dollars'), 6) AS yes_ask_dollars,
    toDecimal64OrNull(JSONExtractString(msg, 'yes_ask_size_fp'), 6) AS yes_ask_size_fp,
    toDecimal64OrNull(JSONExtractString(msg, 'no_bid_dollars'), 6) AS no_bid_dollars,
    toDecimal64OrNull(JSONExtractString(msg, 'no_ask_dollars'), 6) AS no_ask_dollars,
    toDecimal64OrNull(JSONExtractString(msg, 'last_price_dollars'), 6) AS last_price_dollars,
    toDecimal64OrNull(JSONExtractString(msg, 'volume_fp'), 6) AS volume_fp,
    toDecimal64OrNull(JSONExtractString(msg, 'volume_24h_fp'), 6) AS volume_24h_fp,
    JSONExtractString(msg, 'result') AS result,
    JSONExtract(msg, 'can_close_early', 'Nullable(Bool)') AS can_close_early,
    toDecimal64OrNull(JSONExtractString(msg, 'open_interest_fp'), 6) AS open_interest_fp,
    toDecimal64OrNull(JSONExtractString(msg, 'notional_value_dollars'), 6) AS notional_value_dollars,
    toDecimal64OrNull(JSONExtractString(msg, 'previous_yes_bid_dollars'), 6) AS previous_yes_bid_dollars,
    toDecimal64OrNull(JSONExtractString(msg, 'previous_yes_ask_dollars'), 6) AS previous_yes_ask_dollars,
    toDecimal64OrNull(JSONExtractString(msg, 'previous_price_dollars'), 6) AS previous_price_dollars,
    toDecimal64OrNull(JSONExtractString(msg, 'settlement_value_dollars'), 6) AS settlement_value_dollars,
    parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'settlement_ts'), 6, 'UTC') AS settlement_ts,
    JSONExtractString(msg, 'settlement_bounds_type') AS settlement_bounds_type,
    toDecimal64OrNull(JSONExtractString(msg, 'settlement_floor_dollars'), 6) AS settlement_floor_dollars,
    JSONExtractString(msg, 'expiration_value') AS expiration_value,
    parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'occurrence_datetime'), 6, 'UTC') AS occurrence_datetime,
    parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'fee_waiver_expiration_time'), 6, 'UTC') AS fee_waiver_expiration_time,
    JSONExtractString(msg, 'early_close_condition') AS early_close_condition,
    JSONExtractString(msg, 'strike_type') AS strike_type,
    JSONExtract(msg, 'floor_strike', 'Nullable(Float64)') AS floor_strike,
    JSONExtract(msg, 'cap_strike', 'Nullable(Float64)') AS cap_strike,
    JSONExtractRaw(msg, 'custom_strike') AS custom_strike,
    JSONExtractString(msg, 'rules_primary') AS rules_primary,
    JSONExtractString(msg, 'rules_secondary') AS rules_secondary,
    JSONExtractString(msg, 'mve_collection_ticker') AS mve_collection_ticker,
    JSONExtractRaw(msg, 'mve_selected_legs') AS mve_selected_legs,
    JSONExtract(msg, 'allowed_leg_misses', 'Nullable(Int64)') AS allowed_leg_misses,
    JSONExtractString(msg, 'primary_participant_key') AS primary_participant_key,
    JSONExtractString(msg, 'price_level_structure') AS price_level_structure,
    JSONExtractRaw(msg, 'price_ranges') AS price_ranges,
    JSONExtract(msg, 'is_provisional', 'Nullable(Bool)') AS is_provisional,
    JSONExtract(msg, 'exchange_index', 'Nullable(Int64)') AS exchange_index,
    msg AS body
FROM raw_lines
WHERE line != '' AND JSONExtractString(frame, 'type') = 'market'
ORDER BY ticker, recv_ns, src_line
