-- poly_book_changes: every change of a price level (`price_change`). One row for each entry of `price_changes`.
-- poly_frames.sql says what `part` and condition_id are. under_frames.sql, part 1: the common columns, `extra`.
-- change: place of the entry in `price_changes`, from 1. asset_id is the entry's: one event can change both outcomes.
-- size is what stands at the price now: 0 takes the level away. side: `BUY` (a bid) or `SELL` (an ask).
-- best_bid and best_ask: the outcome's best prices after the change. So a row with side `BUY` and price = best_bid
-- says the volume at the bid, and one with side `SELL` and price = best_ask the volume at the ask.
-- `extra`: the entry's left-over fields by their names, the event's under `_frame`.
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    ifNull(poly_ms(item, 'timestamp'), 0) AS ts_ms,
    toInt64(0) AS sent_ms,
    under_extra(
        under_left(c, map('asset_id', asset_id != '', 'side', side IS NOT NULL, 'price', price IS NOT NULL, 'size', size IS NOT NULL,
            'best_bid', best_bid IS NOT NULL, 'best_ask', best_ask IS NOT NULL, 'hash', hash IS NOT NULL,
            'epoch', epoch IS NOT NULL, 'seq', seq IS NOT NULL)),
        under_left(item, map('event_type', 1, 'price_changes', 1, 'timestamp', ts_ms != 0, 'market', condition_id != '')), '') AS extra,
    under_key(item, 'market') AS condition_id,
    under_key(c, 'asset_id') AS asset_id,
    stream,
    part,
    toUInt32(n) AS change,
    under_text(c, 'side') AS side,
    under_text_decimal(c, 'price') AS price,
    under_text_decimal(c, 'size') AS size,
    under_text_decimal(c, 'best_bid') AS best_bid,
    under_text_decimal(c, 'best_ask') AS best_ask,
    under_text(c, 'hash') AS hash,
    under_text(c, 'epoch') AS epoch,
    under_uint(c, 'seq') AS seq
FROM poly_items
ARRAY JOIN JSONExtractArrayRaw(item, 'price_changes') AS c, arrayEnumerate(JSONExtractArrayRaw(item, 'price_changes')) AS n
WHERE goes_to = 'poly_book_changes'
