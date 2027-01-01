-- poly_trades: every trade that Polymarket's market channel says (`last_trade_price`). One row a trade.
-- poly_frames.sql says what `part`, condition_id and asset_id are. under_frames.sql, part 1: the common columns, `extra`.
-- side: the taker's, `BUY` or `SELL`, of the outcome asset_id. fee_rate_bps is no longer the fee that was paid
-- (Polymarket's docs call it deprecated).
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    ifNull(poly_ms(item, 'timestamp'), 0) AS ts_ms,
    toInt64(0) AS sent_ms,
    concat('{', under_left(item, map('event_type', 1, 'timestamp', ts_ms != 0, 'market', condition_id != '', 'asset_id', asset_id != '',
        'price', price IS NOT NULL, 'size', size IS NOT NULL, 'side', side IS NOT NULL, 'fee_rate_bps', fee_rate_bps IS NOT NULL,
        'transaction_hash', transaction_hash IS NOT NULL)), '}') AS extra,
    under_key(item, 'market') AS condition_id,
    under_key(item, 'asset_id') AS asset_id,
    stream,
    part,
    under_text_decimal(item, 'price') AS price,
    under_text_decimal(item, 'size') AS size,
    under_text(item, 'side') AS side,
    under_text_decimal(item, 'fee_rate_bps') AS fee_rate_bps,
    under_text(item, 'transaction_hash') AS transaction_hash
FROM poly_items
WHERE goes_to = 'poly_trades'
