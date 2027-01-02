-- ref_milestones: one row for each milestone that Kalshi's REST API gave, as it was at that moment.
-- A row is a line, not a version: the same id comes again whenever an answer named it again,
-- changed or not (../reference/README.md, "Tables"). The newest is `argMax(<column>, recv_ns)` by `id`,
-- and versions are counted as `uniqExact(id, body)`, never as `count()`.
--
-- Reads `raw_lines (src_key String, src_line UInt32, node String, line String)`: the lines of
-- files below `rest/v1/`, as `LineAsString`. `../reference/lists.go` says what a line holds.
-- Columns carry Kalshi's own field names. `body` is the object byte for byte. `extra` is a
-- JSON object of the fields that have no column: a field that Kalshi adds lands there. Its
-- values are written anew by ClickHouse (`2.50` becomes `2.5`), `body` has them as sent.
-- `../reference/sql_test.go` checks every column against the object of this kind in `../reference/madeup_test.go`.
WITH
    substring(line, position(line, '\t') + 1) AS frame,
    -- Cut out, not parsed: a JSON function would write numbers and escapes anew.
    position(frame, ',"msg":') AS msg_at,
    substring(frame, msg_at + 7, length(frame) - msg_at - 7) AS msg,
    ['id', 'category', 'type', 'start_date', 'end_date', 'related_event_tickers', 'title', 'notification_message', 'source_id', 'source_ids', 'details', 'primary_event_tickers', 'last_updated_ts'] AS has_column
SELECT
    toUInt64OrZero(substring(line, 1, position(line, '\t') - 1)) AS recv_ns,
    node,
    src_key,
    src_line,
    ifNull(toUnixTimestamp64Milli(parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'last_updated_ts'), 3, 'UTC')), 0) AS ts_ms,
    JSONExtractInt(frame, 'sent_ms') AS sent_ms,
    concat('{', arrayStringConcat(arrayMap(pair -> concat(toJSONString(pair.1), ':', pair.2),
        arrayFilter(pair -> NOT has(has_column, pair.1), JSONExtractKeysAndValuesRaw(msg))), ','), '}') AS extra,
    JSONExtractString(frame, 'from') AS via,
    JSONExtractString(msg, 'id') AS id,
    JSONExtractString(msg, 'category') AS category,
    JSONExtractString(msg, 'type') AS type,
    parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'start_date'), 6, 'UTC') AS start_date,
    parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'end_date'), 6, 'UTC') AS end_date,
    JSONExtract(msg, 'related_event_tickers', 'Array(String)') AS related_event_tickers,
    JSONExtractString(msg, 'title') AS title,
    JSONExtractString(msg, 'notification_message') AS notification_message,
    JSONExtractString(msg, 'source_id') AS source_id,
    JSONExtractRaw(msg, 'source_ids') AS source_ids,
    JSONExtractRaw(msg, 'details') AS details,
    JSONExtract(msg, 'primary_event_tickers', 'Array(String)') AS primary_event_tickers,
    parseDateTime64BestEffortOrNull(JSONExtractString(msg, 'last_updated_ts'), 6, 'UTC') AS last_updated_ts,
    msg AS body
FROM raw_lines
WHERE line != '' AND JSONExtractString(frame, 'type') = 'milestone'
ORDER BY id, recv_ns, src_line
