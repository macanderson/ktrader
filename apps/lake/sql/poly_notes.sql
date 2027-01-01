-- poly_notes: the rows that Polymarket's streams add to the table `notes`: every line, and every event of a list,
-- that no poly_* table takes. Columns and their order are those of `notes`. under_frames.sql, part 1, and
-- poly_frames.sql have what all files share.
--
-- `event` says which it is:
--   the recorder's own line (`"type":"tape"`): its event, as `connected` or `disconnected`;
--   `PONG`: Polymarket's answer to the recorder's ping;
--   `lake: unknown type`: an event that no table takes, or a known one in a shape that no row can give back.
--     Somebody has to look;
--   `lake: inexact number`: a frame with a number that its rows could not give back (under_frames.sql, part 1).
--     `body` is the whole frame, also when it is a list of events. Somebody has to look;
--   `lake: unreadable`: not `<time in ns>\t<JSON object or list>`. `body` is then the whole line, the time included.
-- Otherwise `body` is the frame, byte for byte, and `extra` is `{}`. One exception: for an event out of a list `body`
-- is that event alone, as ClickHouse writes it anew (a number through a float: under_frames.sql, part 1), and `extra`
-- is `{"part":<its place in the list, from 1>}`.
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    toInt64(0) AS ts_ms,
    toInt64(0) AS sent_ms,
    if(part = 0, '{}', concat('{"part":', toString(part), '}')) AS extra,
    multiIf(
        recv_ns != 0 AND body = 'PONG', 'PONG',
        unreadable, 'lake: unreadable',
        inexact_frame, 'lake: inexact number',
        under_key(item, 'type') = 'tape' AND under_key(item, 'event') != '', under_key(item, 'event'),
        'lake: unknown type') AS event,
    stream,
    multiIf(recv_ns != 0 AND body = 'PONG', body, unreadable, line, part = 0, body, item) AS body
FROM poly_items
WHERE goes_to = 'notes'
