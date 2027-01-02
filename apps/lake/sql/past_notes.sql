-- Rows of `notes` (the fixed contract of the all-data spec) from the streams `past-trades` and
-- `past-candles`: every line that became no trade and no candle. Run past_frames.sql first.
-- Columns and names are those of notes.sql. `event` says which it is:
--   the walk's own line (`"type":"tape"`): its event. `window` stands at the end of each file
--     with the hour, the rows and the pages, and for the first hour of a day of candles with
--     the markets that have no candle anywhere (`without_candles`);
--   `lake: inexact number`: a trade or a candle with a number that the row would give back changed;
--   `lake: unknown type`: a type that no table takes in this stream. Somebody has to look;
--   `lake: unreadable`: not `<time in ns>\t<JSON object with a type>`. `body` is then the whole
--     line, the time included.
-- Otherwise `body` is the line's JSON, byte for byte. `extra` is always `{}`.
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    toInt64(0) AS ts_ms,
    if(unreadable, 0, sent_ms) AS sent_ms,
    '{}' AS extra,
    multiIf(
        unreadable, 'lake: unreadable',
        inexact, 'lake: inexact number',
        type = 'tape', if(JSONType(frame, 'event') = 'String', JSONExtractString(frame, 'event'), 'tape'),
        'lake: unknown type') AS event,
    stream,
    if(unreadable, line, frame) AS body
FROM past_frames
WHERE goes_to = 'notes'
