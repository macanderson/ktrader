-- under_orders: every single order that Bitstamp says: placed, changed, taken away (`live_orders_<pair>`), and the
-- whole book that `tape coins` asks its REST API for after `connected` and at each full hour (the recorder's own line,
-- `"event":"book"`). One row an order. Kraken publishes no single orders.
-- under_frames.sql has what all files share: the input, the common columns, `extra`.
-- kind: `order_created`, `order_changed`, `order_deleted` or `book`. side: `buy` or `sell` (Bitstamp says `order_type`
-- 0 or 1, and `bids` or `asks` in the whole book). qty: what is left of the order.
-- part: place in `bids` or `asks` of the whole book, from 1, else 0. A whole book without an order still gets one
-- row, with side NULL. pair of a whole book is the recorder's `pair` beside `book`. A recorder from before
-- all-data R1 names none: pair is then '', and `stream` says which coin it is.
-- To follow the book: start at a whole book and drop the changes whose ts_us is not later than its ts_us.
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    intDiv(ts_us, 1000) AS ts_ms,
    toInt64(0) AS sent_ms,
    extra,
    'bitstamp' AS exchange,
    pair,
    side,
    price,
    qty,
    order_id,
    kind,
    stream,
    part,
    ts_us,
    qty_traded,
    qty_at_create,
    order_subtype,
    is_liquidation,
    event_id,
    pre_event_id,
    order_source
FROM
(
    SELECT
        recv_ns, node, src_key, src_line, stream,
        toUInt32(0) AS part,
        ifNull(under_bitstamp_micros(JSONExtractRaw(body, 'data') AS d, 'datetime'), 0) AS ts_us,
        substring(channel, length('live_orders_') + 1) AS pair,
        CAST(multiIf(under_int(d, 'order_type') = 0, 'buy', under_int(d, 'order_type') = 1, 'sell', NULL) AS Nullable(String)) AS side,
        under_twice(d, 'price_str', 'price') AS price,
        under_twice(d, 'amount_str', 'amount') AS qty,
        -- `id_str` is the same number as text. One column holds both while they agree.
        if(under_text(d, 'id_str') = toString(under_uint(d, 'id')), under_uint(d, 'id'), NULL) AS order_id,
        event_name AS kind,
        under_text_decimal(d, 'amount_traded') AS qty_traded,
        under_text_decimal(d, 'amount_at_create') AS qty_at_create,
        under_int(d, 'order_subtype') AS order_subtype,
        under_bool(d, 'is_liquidation') AS is_liquidation,
        under_text(body, 'event_id') AS event_id,
        under_text(body, 'pre_event_id') AS pre_event_id,
        under_text(body, 'order_source') AS order_source,
        under_extra(
            under_left(d, map('price_str', price IS NOT NULL, 'price', price IS NOT NULL, 'amount_str', qty IS NOT NULL, 'amount', qty IS NOT NULL,
                'order_type', side IS NOT NULL, 'id', order_id IS NOT NULL, 'id_str', order_id IS NOT NULL,
                'amount_traded', qty_traded IS NOT NULL, 'amount_at_create', qty_at_create IS NOT NULL,
                'order_subtype', order_subtype IS NOT NULL, 'is_liquidation', is_liquidation IS NOT NULL,
                'microtimestamp', ts_us != 0, 'datetime', ts_us != 0)),
            under_left(body, map('event', 1, 'channel', 1, 'data', 1, 'event_id', event_id IS NOT NULL,
                'pre_event_id', pre_event_id IS NOT NULL, 'order_source', order_source IS NOT NULL)), '') AS extra
    FROM under_frames
    WHERE shape = 'bitstamp_orders'
    UNION ALL
    SELECT
        recv_ns, node, src_key, src_line, stream,
        toUInt32(o.2) AS part,
        ifNull(under_bitstamp_micros(d, 'timestamp'), 0) AS ts_us,
        under_key(body, 'pair') AS pair,
        CAST(if(part = 0, NULL, o.1) AS Nullable(String)) AS side,
        -- An order is `["<price>","<amount>","<order id>"]`. In any other form it stays whole under `_level`.
        if(JSONType(o.3) = 'Array' AND JSONLength(o.3) = 3 AND under_text_decimal(o.3, 2) IS NOT NULL
            AND match(ifNull(under_text(o.3, 3), ''), '^(0|[1-9][0-9]{0,18})$'), under_text_decimal(o.3, 1), NULL) AS price,
        if(price IS NOT NULL, under_text_decimal(o.3, 2), NULL) AS qty,
        if(price IS NOT NULL, toUInt64OrNull(under_text(o.3, 3)), NULL) AS order_id,
        'book' AS kind,
        CAST(NULL AS Nullable(Decimal(38, 18))) AS qty_traded,
        CAST(NULL AS Nullable(Decimal(38, 18))) AS qty_at_create,
        CAST(NULL AS Nullable(Int64)) AS order_subtype,
        CAST(NULL AS Nullable(Bool)) AS is_liquidation,
        CAST(NULL AS Nullable(String)) AS event_id,
        CAST(NULL AS Nullable(String)) AS pre_event_id,
        CAST(NULL AS Nullable(String)) AS order_source,
        under_extra(
            under_left(d, map('bids', 1, 'asks', 1, 'microtimestamp', ts_us != 0, 'timestamp', ts_us != 0)),
            under_left(body, map('type', 1, 'event', 1, 'book', 1, 'pair', pair != '')),
            if(part = 0 OR price IS NOT NULL, '', o.3)) AS extra
    FROM
    (
        SELECT
            recv_ns, node, src_key, src_line, stream, body, JSONExtractRaw(body, 'book') AS d,
            arrayConcat(
                arrayMap((x, n) -> ('buy', n, x), JSONExtractArrayRaw(d, 'bids'), arrayEnumerate(JSONExtractArrayRaw(d, 'bids'))),
                arrayMap((x, n) -> ('sell', n, x), JSONExtractArrayRaw(d, 'asks'), arrayEnumerate(JSONExtractArrayRaw(d, 'asks')))) AS orders
        FROM under_frames
        WHERE shape = 'bitstamp_whole_book'
    )
    LEFT ARRAY JOIN orders AS o
)
