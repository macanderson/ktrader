-- poly_markets: every market of Polymarket's list of events, one row for each time the list was read. So a market
-- has one row for each version: take the newest by recv_ns.
-- poly_frames.sql says what `part` and condition_id are. under_frames.sql, part 1: the common columns.
-- `body` is the whole market and `event` the whole event without its `markets`, both as ClickHouse writes them anew:
-- not always the same text, and a number through a float (under_frames.sql, part 1, says what that can change).
-- The other columns are for asking, NULL or [] when a field is missing.
-- event_no: place of the event in the page's `events`, from 1, and 0 when the line is one event and no page.
-- market_no: place in the event's `markets`, from 1. An event without a market still gets one row, with market_no 0
-- and no body. asset_ids are the outcomes (`clobTokenIds`), in the order of outcomes.
-- tags: the slugs of the event's tags. Package R3 leaves out markets by them.
-- `extra`: the page's fields beside `events` and `next_cursor`, under `_frame`. ts_ms: the market's `updatedAt`.
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    ifNull(toUnixTimestamp64Milli(parseDateTime64BestEffortOrNull(ifNull(under_text(m, 'updatedAt'), ''), 3, 'UTC')), 0) AS ts_ms,
    toInt64(0) AS sent_ms,
    under_extra('', if(is_page, under_left(item, map('events', 1, 'next_cursor', next_cursor IS NOT NULL)), ''), '') AS extra,
    under_key(m, 'conditionId') AS condition_id,
    poly_texts(m, 'clobTokenIds') AS asset_ids,
    stream,
    part,
    event_no,
    toUInt32(n) AS market_no,
    under_text(m, 'id') AS market_id,
    under_text(m, 'question') AS question,
    under_text(m, 'slug') AS slug,
    poly_texts(m, 'outcomes') AS outcomes,
    parseDateTime64BestEffortOrNull(ifNull(under_text(m, 'startDate'), ''), 3, 'UTC') AS start_date,
    parseDateTime64BestEffortOrNull(ifNull(under_text(m, 'endDate'), ''), 3, 'UTC') AS end_date,
    under_bool(m, 'active') AS active,
    under_bool(m, 'closed') AS closed,
    under_bool(m, 'negRisk') AS neg_risk,
    under_text(e, 'id') AS event_id,
    under_text(e, 'slug') AS event_slug,
    under_text(e, 'title') AS event_title,
    arrayMap(t -> under_key(t, 'slug'), if(JSONType(e, 'tags') = 'Array', JSONExtractArrayRaw(e, 'tags'), [])) AS tags,
    if(is_page, under_text(item, 'next_cursor'), NULL) AS next_cursor,
    -- `markets` leaves the event only when rows hold them. An empty list stays, so the event comes back as it was.
    if(empty(markets), e, concat('{', under_left(e, map('markets', 1)), '}')) AS event,
    m AS body
FROM
(
    SELECT
        recv_ns, node, src_key, src_line, stream, part, item, is_page, e, toUInt32(k) AS event_no,
        if(under_plain(e) AND JSONType(e, 'markets') = 'Array', JSONExtractArrayRaw(e, 'markets'), []) AS markets
    FROM
    (
        SELECT *, JSONType(item, 'events') = 'Array' AND JSONLength(item, 'events') > 0 AS is_page
        FROM poly_items
        WHERE goes_to = 'poly_markets'
    )
    ARRAY JOIN
        if(is_page, JSONExtractArrayRaw(item, 'events'), [item]) AS e,
        if(is_page, arrayEnumerate(JSONExtractArrayRaw(item, 'events')), [0]) AS k
)
LEFT ARRAY JOIN markets AS m, arrayEnumerate(markets) AS n
