-- under_book: every price level that Kraken (`book`), Bitstamp (`diff_order_book_<pair>`) and Coinbase
-- (`level2_batch`, `level2`) say. One row a level.
-- under_frames.sql has what all files share: the input, the common columns, `extra`.
-- kind: Kraken's `snapshot` (the whole book, after `connected` and at each full hour) or `update`, Bitstamp's `data`
-- (a change). qty is what stands at the price now: 0 takes the level away. side: `bid` or `ask`.
-- level: place in `bids` or `asks`, from 1. part: place in Kraken's `data`, from 1, and 0 at Bitstamp.
-- A frame without a level still gets one row, with side '' and level 0. order_id is always NULL: levels have none.
-- Bitstamp's whole book has single orders and lies in under_orders, kind `book`: add up qty by price to get its levels.
-- Coinbase: kind `snapshot` (the whole book, after `connected` and at each full hour) or `l2update`, part 0. At `l2update`
-- level is the place in `changes`, both sides together. Of its futures kind `snapshot` or `update`, part is the place of
-- the event in the frame and level that of the update. `timestamp` and `sequence_num` of such a frame are in `extra` of its first row.
-- checksum: Kraken's CRC32 of its ten best levels on each side after the change.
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
    CAST(NULL AS Nullable(UInt64)) AS order_id,
    kind,
    stream,
    part,
    level,
    ts_us,
    checksum
FROM
(
    SELECT
        recv_ns, node, src_key, src_line, stream,
        'kraken' AS exchange,
        part,
        toUInt32(l.2) AS level,
        ifNull(under_kraken_micros(e, 'timestamp'), 0) AS ts_us,
        under_key(e, 'symbol') AS pair,
        l.1 AS side,
        -- A level is `{"price":…,"qty":…}`.
        if(under_plain(l.3), under_number(l.3, l.4, 'price'), NULL) AS price,
        if(under_plain(l.3), under_number(l.3, l.4, 'qty'), NULL) AS qty,
        kind,
        under_uint(e, 'checksum') AS checksum,
        under_extra(
            under_left_exact(e, q, map('bids', 1, 'asks', 1, 'symbol', pair != '', 'checksum', checksum IS NOT NULL, 'timestamp', ts_us != 0)),
            under_left_exact(body, quoted, map('channel', 1, 'type', 1, 'data', 1)),
            multiIf(level = 0, '', NOT under_plain(l.3), l.3,
                price IS NOT NULL AND qty IS NOT NULL AND JSONLength(l.3) = 2, '',
                concat('{', under_left_exact(l.3, l.4, map('price', price IS NOT NULL, 'qty', qty IS NOT NULL)), '}'))) AS extra
    FROM
    (
        SELECT
            recv_ns, node, src_key, src_line, stream, body, quoted, e, q, toUInt32(i) AS part,
            under_key(body, 'type') AS kind,
            arrayConcat(
                arrayMap((x, y, n) -> ('bid', n, x, y), JSONExtractArrayRaw(e, 'bids'), JSONExtractArrayRaw(q, 'bids'), arrayEnumerate(JSONExtractArrayRaw(e, 'bids'))),
                arrayMap((x, y, n) -> ('ask', n, x, y), JSONExtractArrayRaw(e, 'asks'), JSONExtractArrayRaw(q, 'asks'), arrayEnumerate(JSONExtractArrayRaw(e, 'asks')))) AS levels
        FROM under_frames
        ARRAY JOIN JSONExtractArrayRaw(body, 'data') AS e, JSONExtractArrayRaw(quoted, 'data') AS q, arrayEnumerate(JSONExtractArrayRaw(body, 'data')) AS i
        WHERE shape = 'kraken_book'
    )
    LEFT ARRAY JOIN levels AS l
    UNION ALL
    SELECT
        recv_ns, node, src_key, src_line, stream,
        'bitstamp' AS exchange,
        toUInt32(0) AS part,
        toUInt32(l.2) AS level,
        ifNull(under_bitstamp_micros(d, 'timestamp'), 0) AS ts_us,
        pair,
        l.1 AS side,
        -- A level is `["<price>","<amount>"]`. In any other form it stays whole under `_level`.
        if(JSONType(l.3) = 'Array' AND JSONLength(l.3) = 2 AND under_text_decimal(l.3, 2) IS NOT NULL, under_text_decimal(l.3, 1), NULL) AS price,
        if(price IS NOT NULL, under_text_decimal(l.3, 2), NULL) AS qty,
        'data' AS kind,
        CAST(NULL AS Nullable(UInt64)) AS checksum,
        under_extra(
            under_left(d, map('bids', 1, 'asks', 1, 'microtimestamp', ts_us != 0, 'timestamp', ts_us != 0)),
            under_left(body, map('event', 1, 'channel', 1, 'data', 1)),
            if(level = 0 OR price IS NOT NULL, '', l.3)) AS extra
    FROM
    (
        SELECT
            recv_ns, node, src_key, src_line, stream, body, JSONExtractRaw(body, 'data') AS d,
            substring(channel, length('diff_order_book_') + 1) AS pair,
            arrayConcat(
                arrayMap((x, n) -> ('bid', n, x), JSONExtractArrayRaw(d, 'bids'), arrayEnumerate(JSONExtractArrayRaw(d, 'bids'))),
                arrayMap((x, n) -> ('ask', n, x), JSONExtractArrayRaw(d, 'asks'), arrayEnumerate(JSONExtractArrayRaw(d, 'asks')))) AS levels
        FROM under_frames
        WHERE shape = 'bitstamp_book'
    )
    LEFT ARRAY JOIN levels AS l
    UNION ALL
    SELECT
        recv_ns, node, src_key, src_line, stream,
        'coinbase' AS exchange,
        toUInt32(0) AS part,
        toUInt32(l.2) AS level,
        ifNull(under_kraken_micros(body, 'time'), 0) AS ts_us,
        under_key(body, 'product_id') AS pair,
        l.1 AS side,
        if(l.1 != '' AND JSONType(l.3) = 'Array' AND JSONLength(l.3) = l.4 AND under_text_decimal(l.3, l.4) IS NOT NULL, under_text_decimal(l.3, l.4 - 1), NULL) AS price,
        if(price IS NOT NULL, under_text_decimal(l.3, l.4), NULL) AS qty,
        kind,
        CAST(NULL AS Nullable(UInt64)) AS checksum,
        under_extra(
            under_left(body, map('type', 1, 'product_id', pair != '', 'time', ts_us != 0, 'bids', kind = 'snapshot', 'asks', kind = 'snapshot', 'changes', kind = 'l2update')),
            '', if(level = 0 OR price IS NOT NULL, '', l.3)) AS extra
    FROM
    (
        -- A level of a whole book is `["<price>","<size>"]`, and a change `["buy","<price>","<size>"]`. The last number says which.
        SELECT
            recv_ns, node, src_key, src_line, stream, body, under_key(body, 'type') AS kind,
            if(kind = 'snapshot',
                arrayConcat(
                    arrayMap((x, n) -> ('bid', n, x, 2), JSONExtractArrayRaw(body, 'bids'), arrayEnumerate(JSONExtractArrayRaw(body, 'bids'))),
                    arrayMap((x, n) -> ('ask', n, x, 2), JSONExtractArrayRaw(body, 'asks'), arrayEnumerate(JSONExtractArrayRaw(body, 'asks')))),
                arrayMap((x, n) -> (multiIf(JSONExtractString(x, 1) = 'buy', 'bid', JSONExtractString(x, 1) = 'sell', 'ask', ''), n, x, 3),
                    JSONExtractArrayRaw(body, 'changes'), arrayEnumerate(JSONExtractArrayRaw(body, 'changes')))) AS levels
        FROM under_frames
        WHERE shape = 'coinbase_book'
    )
    LEFT ARRAY JOIN levels AS l
    UNION ALL
    SELECT
        recv_ns, node, src_key, src_line, stream,
        'coinbase' AS exchange,
        toUInt32(l.1) AS part,
        toUInt32(l.3) AS level,
        ifNull(under_short_micros(l.4, 'event_time'), 0) AS ts_us,
        under_key(l.2, 'product_id') AS pair,
        multiIf(under_key(l.4, 'side') = 'bid', 'bid', under_key(l.4, 'side') = 'offer', 'ask', '') AS side,
        under_text_decimal(l.4, 'price_level') AS price,
        under_text_decimal(l.4, 'new_quantity') AS qty,
        under_key(l.2, 'type') AS kind,
        CAST(NULL AS Nullable(UInt64)) AS checksum,
        under_extra('', under_future_frame(body, l.2, l.1, row_no, 'updates'), if(level = 0 OR rest = '', '', concat('{', rest, '}'))) AS extra
    FROM
    (
        SELECT
            recv_ns, node, src_key, src_line, stream, body, l, row_no,
            under_left(l.4, map('side', under_key(l.4, 'side') IN ('bid', 'offer'), 'price_level', under_text_decimal(l.4, 'price_level') IS NOT NULL,
                'new_quantity', under_text_decimal(l.4, 'new_quantity') IS NOT NULL, 'event_time', under_short_micros(l.4, 'event_time') IS NOT NULL)) AS rest
        FROM
        (
            -- (place of the event, the event, place of the update, the update). An event without an update has one row, with level 0.
            SELECT
                recv_ns, node, src_key, src_line, stream, body,
                arrayFlatten(arrayMap((e, n) -> if(JSONLength(e, 'updates') = 0, [(toUInt32(n), e, toUInt32(0), '{}')],
                    arrayMap((x, m) -> (toUInt32(n), e, toUInt32(m), x), JSONExtractArrayRaw(e, 'updates'), arrayEnumerate(JSONExtractArrayRaw(e, 'updates')))),
                    JSONExtractArrayRaw(body, 'events'), arrayEnumerate(JSONExtractArrayRaw(body, 'events')))) AS levels
            FROM under_frames
            WHERE shape = 'coinbase_future_book'
        )
        ARRAY JOIN levels AS l, arrayEnumerate(levels) AS row_no
    )
)
