-- match: which outcome of Polymarket is which side of which Kalshi market, as the matcher said it (apps/tape/match,
-- README.md, "The row"). One row for each row of its list that `tape poly` wrote down: the whole list when it starts
-- and with each new UTC day, and a row again when it is new or has changed. So a pair comes several times: the newest
-- row (recv_ns, then src_line) is its word. `kind` `no` says that the pair never was one.
-- poly_frames.sql says what condition_id and asset_id are. Columns and order are the contract's.
-- `extra`: every other field of the row, `kalshi_side`, `family` and `outcome` today. poly_both.sql reads the first.
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    toInt64(0) AS ts_ms,
    toInt64(0) AS sent_ms,
    concat('{', under_left(item, map('condition_id', 1, 'asset_id', 1, 'kalshi_ticker', 1, 'kind', 1, 'differs', 1, 'why', 1,
        'checked_by', 1, 'from_ts', 1, 'to_ts', 1)), '}') AS extra,
    under_key(item, 'condition_id') AS condition_id,
    under_key(item, 'asset_id') AS asset_id,
    under_key(item, 'kalshi_ticker') AS kalshi_ticker,
    under_key(item, 'kind') AS kind,
    under_key(item, 'differs') AS differs,
    under_key(item, 'why') AS why,
    under_key(item, 'checked_by') AS checked_by,
    JSONExtractInt(item, 'from_ts') AS from_ts,
    JSONExtractInt(item, 'to_ts') AS to_ts
FROM poly_items
WHERE goes_to = 'match'
