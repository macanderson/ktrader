-- bot_log: what our own bots wrote down, one row a record. Run bot_frames.sql first.
--
-- `type` says which of their records it is, and `kind` what happened:
--   signal_log  `SignalLine` in packages/core/src/bot.ts: `run`, `limits`, `signal` (a decision to buy, with its
--               order or why the limits refused it), `fill`, `order` (over), `quote` (the price minutes later), `stop`
--   turn        a turn in which the bot sent no order. `status` says what became of it
--   study       notes for studies, by their own `kind`: `StudyLine` in packages/core/src/records/study-log.ts
--   frame       how long the bot's work took
-- `seq`, `prev` and `hash` of a line of the signal log are in `body`, and `seq` is a column too.
--
-- `recv_ns` is the bot's clock when it wrote the record, in whole milliseconds. `ts_ms` is the exchange's time of a
-- fill and 0 otherwise. `signal` of a fill, an order or a quote is the `seq` of its signal, of the same bot.
-- `side` is 'yes' or 'no', `book_side` 'bid' or 'ask', and prices are YES prices, as in `quotes`. `price` and `qty` are
-- those of the order that a signal sent, of a fill what it paid, and `qty` of an order that is over what was filled.
-- `bid` and `ask` are what the bot saw then. Odds are floats, as the bot's are.
--
-- `body` is the whole record, byte for byte. The columns are for asking, and one that cannot hold its field is NULL.
-- `extra` is `{}` unless a field stands around the record that nobody knows here.
WITH
    if(type = 'signal_log', JSONExtractRaw(msg, 'line'), msg) AS line_of,
    JSONExtractRaw(line_of, 'order') AS order_of,
    -- What the bot saw: in a note for studies of a turn it is called `input`.
    JSONExtractRaw(line_of, if(type = 'study', 'input', 'quote')) AS quote_of,
    (object, name) -> if(JSONType(object, name) = 'String', JSONExtractString(object, name), NULL) AS text_in,
    (object, name) -> if(JSONType(object, name) IN ('Int64', 'UInt64'), JSONExtract(object, name, 'Nullable(Int64)'), NULL) AS int_in,
    (object, name) -> if(JSONType(object, name) IN ('Int64', 'UInt64', 'Double'), JSONExtract(object, name, 'Nullable(Float64)'), NULL) AS float_in,
    -- The bot counts in 1/10,000 dollar, 1/100 contract and 1/1,000,000 dollar: packages/core/src/units.ts.
    number -> CAST(toDecimal64OrNull(toString(number), 4) / 10000 AS Nullable(Decimal(18, 4))) AS price_of,
    number -> CAST(toDecimal64OrNull(toString(number), 2) / 100 AS Nullable(Decimal(18, 2))) AS qty_of
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    if(type = 'signal_log' AND kind = 'fill', ifNull(int_in(line_of, 'fillTs'), 0), 0) AS ts_ms,
    toInt64(0) AS sent_ms,
    concat('{', arrayStringConcat(around, ','), '}') AS extra,
    type,
    multiIf(type IN ('turn', 'frame'), type, ifNull(text_in(line_of, 'kind'), '')) AS kind,
    JSONExtractString(frame, 'bot') AS bot,
    JSONExtractString(frame, 'run') AS run_id,
    JSONExtractString(frame, 'ticker') AS ticker,
    int_in(frame, 'seq') AS seq,
    int_in(line_of, 'signal') AS signal,
    text_in(line_of, 'leg') AS leg,
    coalesce(text_in(line_of, 'clientId'), text_in(order_of, 'clientId')) AS client_id,
    text_in(line_of, 'side') AS side,
    coalesce(text_in(line_of, 'book'), text_in(order_of, 'book')) AS book_side,
    price_of(coalesce(int_in(line_of, 'price'), int_in(order_of, 'price'))) AS price,
    qty_of(coalesce(int_in(line_of, 'qty'), int_in(line_of, 'filledQty'), int_in(order_of, 'qty'))) AS qty,
    CAST(toDecimal64OrNull(toString(int_in(line_of, 'fee')), 6) / 1000000 AS Nullable(Decimal(18, 6))) AS fee,
    CAST(if(JSONType(line_of, 'maker') = 'Bool', JSONExtractBool(line_of, 'maker'), NULL) AS Nullable(Bool)) AS maker,
    -- Of an order how it ended, of a turn what became of it.
    coalesce(text_in(line_of, 'status'), text_in(line_of, 'outcome')) AS status,
    coalesce(text_in(line_of, 'refused'), text_in(line_of, 'error'), text_in(line_of, 'why')) AS problem,
    text_in(line_of, 'reason') AS reason,
    float_in(line_of, 'model') AS model,
    float_in(line_of, 'blended') AS blended,
    float_in(line_of, 'index') AS index_value,
    price_of(int_in(quote_of, 'bid')) AS bid,
    price_of(int_in(quote_of, 'ask')) AS ask,
    qty_of(int_in(quote_of, 'bidQty')) AS bid_size,
    qty_of(int_in(quote_of, 'askQty')) AS ask_size,
    int_in(line_of, 'closeTs') AS close_ms,
    msg AS body
FROM bot_frames
WHERE goes_to = 'bot_log'
