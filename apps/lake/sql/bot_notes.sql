-- Rows of `notes` from the files with our bots' records: every line that is no record. Run bot_frames.sql first.
-- Columns and names are those of notes.sql. `event` is `copied` for the note at the end of each file, which counts
-- its lines, `lake: unknown type` for one that bot_log.sql does not know, and `lake: unreadable`.
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    toInt64(0) AS ts_ms,
    toInt64(0) AS sent_ms,
    '{}' AS extra,
    multiIf(
        unreadable, 'lake: unreadable',
        type = 'tape', if(JSONType(frame, 'event') = 'String', JSONExtractString(frame, 'event'), 'tape'),
        'lake: unknown type') AS event,
    stream,
    if(unreadable, line, frame) AS body
FROM bot_frames
WHERE goes_to = 'notes'
