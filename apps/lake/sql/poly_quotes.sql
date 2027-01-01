-- poly_quotes: the best bid and ask of an outcome each time one of them changes (`best_bid_ask`). One row an event.
-- poly_frames.sql says what `part`, condition_id and asset_id are. under_frames.sql, part 1: the common columns, `extra`.
-- The event names no volume. poly_book_changes and poly_book_full say what stands at a price, and the view `both`
-- (poly_both.sql) puts it beside the prices.
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    ifNull(poly_ms(item, 'timestamp'), 0) AS ts_ms,
    toInt64(0) AS sent_ms,
    concat('{', under_left(item, map('event_type', 1, 'timestamp', ts_ms != 0, 'market', condition_id != '', 'asset_id', asset_id != '',
        'best_bid', best_bid IS NOT NULL, 'best_ask', best_ask IS NOT NULL, 'spread', spread IS NOT NULL)), '}') AS extra,
    under_key(item, 'market') AS condition_id,
    under_key(item, 'asset_id') AS asset_id,
    stream,
    part,
    under_text_decimal(item, 'best_bid') AS best_bid,
    under_text_decimal(item, 'best_ask') AS best_ask,
    under_text_decimal(item, 'spread') AS spread
FROM poly_items
WHERE goes_to = 'poly_quotes'
