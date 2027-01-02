-- under_trades: every trade that Kraken (`trade`), Bitstamp (`live_trades_<pair>`) and Coinbase (`match`,
-- `market_trades`) say in public. One row a trade.
-- under_frames.sql has what all files share: the input, the common columns, `extra`.
-- side: the taker's, `buy` or `sell` (Bitstamp says `type` 0 or 1). kind: Kraken's `snapshot` (its last trades, sent
-- after a subscription: they come again, so count by trade_id) or `update`, Bitstamp's `trade`.
-- order_id: the taker's order at Bitstamp. order_type: `limit` or `market` at Kraken.
-- pair is the exchange's own name, `BTC/USD` at Kraken and `btcusd` at Bitstamp. `stream` names the same on both.
-- part: place of the trade in Kraken's `data`, from 1. Bitstamp sends one trade a frame: 0.
-- Coinbase: kind `match`, or `last_match`, the newest trade before a subscription, which comes again. `sequence` and the
-- ids of both orders are texts and stay in `extra`. Of its futures, kind `snapshot` (trades of before, again) or `update`,
-- and part counts through all `events` of a frame. It names the maker's side, and `side` here is the taker's all the same.
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    intDiv(ts_us, 1000) AS ts_ms,
    toInt64(0) AS sent_ms,
    extra,
    exchange,
    pair,
    side,
    price,
    qty,
    order_id,
    kind,
    stream,
    part,
    ts_us,
    trade_id,
    order_type,
    buy_order_id,
    sell_order_id
FROM
(
    SELECT
        recv_ns, node, src_key, src_line, stream,
        'kraken' AS exchange,
        toUInt32(i) AS part,
        ifNull(under_kraken_micros(e, 'timestamp'), 0) AS ts_us,
        under_key(e, 'symbol') AS pair,
        under_text(e, 'side') AS side,
        under_number(e, q, 'price') AS price,
        under_number(e, q, 'qty') AS qty,
        CAST(NULL AS Nullable(UInt64)) AS order_id,
        under_key(body, 'type') AS kind,
        under_uint(e, 'trade_id') AS trade_id,
        under_text(e, 'ord_type') AS order_type,
        CAST(NULL AS Nullable(UInt64)) AS buy_order_id,
        CAST(NULL AS Nullable(UInt64)) AS sell_order_id,
        under_extra(
            under_left_exact(e, q, map('symbol', pair != '', 'side', side IS NOT NULL, 'price', price IS NOT NULL, 'qty', qty IS NOT NULL,
                'ord_type', order_type IS NOT NULL, 'trade_id', trade_id IS NOT NULL, 'timestamp', ts_us != 0)),
            under_left_exact(body, quoted, map('channel', 1, 'type', 1, 'data', 1)), '') AS extra
    FROM under_frames
    ARRAY JOIN JSONExtractArrayRaw(body, 'data') AS e, JSONExtractArrayRaw(quoted, 'data') AS q, arrayEnumerate(JSONExtractArrayRaw(body, 'data')) AS i
    WHERE shape = 'kraken_trades'
    UNION ALL
    SELECT
        recv_ns, node, src_key, src_line, stream,
        'bitstamp' AS exchange,
        toUInt32(0) AS part,
        ifNull(under_bitstamp_micros(JSONExtractRaw(body, 'data') AS d, 'timestamp'), 0) AS ts_us,
        substring(channel, length('live_trades_') + 1) AS pair,
        CAST(multiIf(under_int(d, 'type') = 0, 'buy', under_int(d, 'type') = 1, 'sell', NULL) AS Nullable(String)) AS side,
        under_twice(d, 'price_str', 'price') AS price,
        under_twice(d, 'amount_str', 'amount') AS qty,
        multiIf(side = 'buy', buy_order_id, side = 'sell', sell_order_id, NULL) AS order_id,
        'trade' AS kind,
        under_uint(d, 'id') AS trade_id,
        CAST(NULL AS Nullable(String)) AS order_type,
        under_uint(d, 'buy_order_id') AS buy_order_id,
        under_uint(d, 'sell_order_id') AS sell_order_id,
        under_extra(
            under_left(d, map('price_str', price IS NOT NULL, 'price', price IS NOT NULL, 'amount_str', qty IS NOT NULL, 'amount', qty IS NOT NULL,
                'type', side IS NOT NULL, 'id', trade_id IS NOT NULL, 'buy_order_id', buy_order_id IS NOT NULL,
                'sell_order_id', sell_order_id IS NOT NULL, 'microtimestamp', ts_us != 0, 'timestamp', ts_us != 0)),
            under_left(body, map('event', 1, 'channel', 1, 'data', 1)), '') AS extra
    FROM under_frames
    WHERE shape = 'bitstamp_trades'
    UNION ALL
    SELECT
        recv_ns, node, src_key, src_line, stream,
        'coinbase' AS exchange,
        toUInt32(0) AS part,
        ifNull(under_kraken_micros(body, 'time'), 0) AS ts_us,
        under_key(body, 'product_id') AS pair,
        under_taker_of(under_text(body, 'side')) AS side,
        under_text_decimal(body, 'price') AS price,
        under_text_decimal(body, 'size') AS qty,
        CAST(NULL AS Nullable(UInt64)) AS order_id,
        under_key(body, 'type') AS kind,
        under_uint(body, 'trade_id') AS trade_id,
        CAST(NULL AS Nullable(String)) AS order_type,
        CAST(NULL AS Nullable(UInt64)) AS buy_order_id,
        CAST(NULL AS Nullable(UInt64)) AS sell_order_id,
        under_extra(under_left(body, map('type', 1, 'product_id', pair != '', 'side', side IS NOT NULL, 'price', price IS NOT NULL,
            'size', qty IS NOT NULL, 'trade_id', trade_id IS NOT NULL, 'time', ts_us != 0)), '', '') AS extra
    FROM under_frames
    WHERE shape = 'coinbase_trades'
    UNION ALL
    SELECT
        recv_ns, node, src_key, src_line, stream,
        'coinbase' AS exchange,
        toUInt32(i) AS part,
        ifNull(under_short_micros(t.2, 'time'), 0) AS ts_us,
        under_key(t.2, 'product_id') AS pair,
        under_taker_of(under_text(t.2, 'side')) AS side,
        under_text_decimal(t.2, 'price') AS price,
        under_text_decimal(t.2, 'size') AS qty,
        CAST(NULL AS Nullable(UInt64)) AS order_id,
        under_key(t.1, 'type') AS kind,
        if(match(JSONExtractString(t.2, 'trade_id'), '^(0|[1-9][0-9]{0,18})$') AND JSONType(t.2, 'trade_id') = 'String',
            toUInt64OrNull(JSONExtractString(t.2, 'trade_id')), NULL) AS trade_id,
        CAST(NULL AS Nullable(String)) AS order_type,
        CAST(NULL AS Nullable(UInt64)) AS buy_order_id,
        CAST(NULL AS Nullable(UInt64)) AS sell_order_id,
        under_extra(
            under_left(t.2, map('product_id', pair != '', 'side', side IS NOT NULL, 'price', price IS NOT NULL,
                'size', qty IS NOT NULL, 'trade_id', trade_id IS NOT NULL, 'time', ts_us != 0)),
            under_future_frame(body, t.1, t.3, i, 'trades'), '') AS extra
    FROM under_frames
    ARRAY JOIN
        arrayFlatten(arrayMap((e, n) -> arrayMap(x -> (e, x, toUInt32(n)), JSONExtractArrayRaw(e, 'trades')),
            JSONExtractArrayRaw(body, 'events'), arrayEnumerate(JSONExtractArrayRaw(body, 'events')))) AS t,
        arrayEnumerate(arrayFlatten(arrayMap(e -> JSONExtractArrayRaw(e, 'trades'), JSONExtractArrayRaw(body, 'events')))) AS i
    WHERE shape = 'coinbase_future_trades'
)
