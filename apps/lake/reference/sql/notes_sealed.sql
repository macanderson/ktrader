-- notes, the sealed part, of files below `rest/v1/`: goes below `v1-sealed/notes/` and into the
-- `notes` of the sealed database, never into an open table.
--
-- A row is a line that is no object of a `ref_*` table and no event that `notes.sql` knows:
--   `unlisted`: what Kalshi sent beside a list. Nobody knows what it holds. It may be markets
--     with their results, and no column says which, so it counts as sealed whatever it is;
--   `lake: unknown type`: a kind of line that no table takes;
--   `lake: unreadable`: no JSON object with a type. `body` is then the whole line, the time
--     included. The last line of a `.cut.tsv.zst` can be one, and it can be half a market.
-- So each non-empty line is one row of `ref_*`, `notes.sql` or this, and of one only.
--
-- Reads `raw_lines`, as the other files here do.
WITH
    substring(line, position(line, '\t') + 1) AS frame,
    JSONExtractString(frame, 'type') AS type,
    JSONExtractString(frame, 'event') AS named
SELECT
    toUInt64OrZero(substring(line, 1, position(line, '\t') - 1)) AS recv_ns,
    node,
    src_key,
    src_line,
    toInt64(0) AS ts_ms,
    toInt64(0) AS sent_ms,
    '{}' AS extra,
    multiIf(type = '', 'lake: unreadable', type = 'tape', named, 'lake: unknown type') AS event,
    extract(src_key, 'stream=([^/]+)') AS stream,
    if(type = '', line, frame) AS body
FROM raw_lines
WHERE line != '' AND type NOT IN ('series', 'event', 'market', 'milestone', 'live_data')
    AND NOT (type = 'tape' AND named IN ('page', 'failed', 'refused', 'unknown'))
ORDER BY recv_ns, src_key, src_line
