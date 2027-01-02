-- ref_live: one row for each milestone's live data (score, clock, status) that Kalshi's REST API gave, as it was at that moment.
-- A row is a line, not a version: the same milestone_id comes again whenever an answer named it again,
-- changed or not (../reference/README.md, "Tables"). The newest is `argMax(<column>, recv_ns)` by `milestone_id`,
-- and versions are counted as `uniqExact(milestone_id, body)`, never as `count()`.
--
-- Reads `raw_lines (src_key String, src_line UInt32, node String, line String)`: the lines of
-- files below `rest/v1/`, as `LineAsString`. `../reference/lists.go` says what a line holds.
-- Columns carry Kalshi's own field names. `body` is the object byte for byte. `extra` is a
-- JSON object of the fields that have no column: a field that Kalshi adds lands there. Its
-- values are written anew by ClickHouse (`2.50` becomes `2.5`), `body` has them as sent.
-- `extra` also has `event_tickers`, the events of the milestone: Kalshi names none in live data, so the recorder
-- writes them beside the object, as the milestone last had them. By them the loader tells whose row it is
-- (apps/lake/sources.go). `has(JSONExtract(extra, 'event_tickers', 'Array(String)'), <event>)` finds an event's.
-- `../reference/sql_test.go` checks every column against the object of this kind in `../reference/madeup_test.go`.
WITH
    substring(line, position(line, '\t') + 1) AS frame,
    -- Cut out, not parsed: a JSON function would write numbers and escapes anew.
    position(frame, ',"msg":') AS msg_at,
    substring(frame, msg_at + 7, length(frame) - msg_at - 7) AS msg,
    ['milestone_id', 'type', 'details'] AS has_column
SELECT
    toUInt64OrZero(substring(line, 1, position(line, '\t') - 1)) AS recv_ns,
    node,
    src_key,
    src_line,
    toInt64(0) AS ts_ms,
    JSONExtractInt(frame, 'sent_ms') AS sent_ms,
    concat('{', arrayStringConcat(arrayConcat(
        if(JSONHas(frame, 'event_tickers'), [concat('"event_tickers":', JSONExtractRaw(frame, 'event_tickers'))], []),
        arrayMap(pair -> concat(toJSONString(pair.1), ':', pair.2),
            arrayFilter(pair -> NOT has(has_column, pair.1), JSONExtractKeysAndValuesRaw(msg)))), ','), '}') AS extra,
    JSONExtractString(frame, 'from') AS via,
    JSONExtractString(msg, 'milestone_id') AS milestone_id,
    JSONExtractString(msg, 'type') AS type,
    JSONExtractRaw(msg, 'details') AS details,
    msg AS body
FROM raw_lines
WHERE line != '' AND JSONExtractString(frame, 'type') = 'live_data'
ORDER BY milestone_id, recv_ns, src_line
