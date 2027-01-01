-- notes, of files below `rest/v1/`: the recorder's own lines that say what was asked and what
-- came of it. They may name a market and hold nothing that Kalshi says of it.
--
-- Only the events named in the WHERE come here. Every other line that is no object of a
-- `ref_*` table is a row of `notes_sealed.sql`: a new event is shut until it is named in both
-- files. `../../sql/notes.sql` is for the tape's files. Run over these, it would put every
-- market into `notes`.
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
WHERE line != '' AND type = 'tape' AND named IN ('page', 'failed', 'refused', 'unknown')
ORDER BY recv_ns, src_key, src_line
