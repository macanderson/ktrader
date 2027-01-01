-- poly_book_full: the whole book of an outcome (`book`): after a subscription, and again when a trade changes it.
-- One row a book. poly_frames.sql says what `part`, condition_id and asset_id are. under_frames.sql, part 1: the
-- common columns, `extra`.
-- bids and asks: every level as Polymarket lists it, (price, size). The best bid is the highest price in bids, the
-- best ask the lowest in asks. A side with a level in another form stays in `extra` whole, and its column is [].
-- epoch and seq: Polymarket's counter of changes for one outcome, the same as in poly_book_changes. A new epoch
-- starts the count anew.
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    ifNull(poly_ms(item, 'timestamp'), 0) AS ts_ms,
    toInt64(0) AS sent_ms,
    concat('{', under_left(item, map('event_type', 1, 'timestamp', ts_ms != 0, 'market', condition_id != '', 'asset_id', asset_id != '',
        'bids', poly_levels_fit(item, 'bids'), 'asks', poly_levels_fit(item, 'asks'), 'hash', hash IS NOT NULL,
        'epoch', epoch IS NOT NULL, 'seq', seq IS NOT NULL, 'tick_size', tick_size IS NOT NULL,
        'last_trade_price', last_trade_price IS NOT NULL, 'min_order_size', min_order_size IS NOT NULL,
        'neg_risk', neg_risk IS NOT NULL)), '}') AS extra,
    under_key(item, 'market') AS condition_id,
    under_key(item, 'asset_id') AS asset_id,
    stream,
    part,
    poly_levels(item, 'bids') AS bids,
    poly_levels(item, 'asks') AS asks,
    under_text(item, 'hash') AS hash,
    under_text(item, 'epoch') AS epoch,
    under_uint(item, 'seq') AS seq,
    under_text_decimal(item, 'tick_size') AS tick_size,
    under_text_decimal(item, 'last_trade_price') AS last_trade_price,
    under_text_decimal(item, 'min_order_size') AS min_order_size,
    under_bool(item, 'neg_risk') AS neg_risk
FROM poly_items
WHERE goes_to = 'poly_book_full'
