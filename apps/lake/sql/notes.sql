-- notes: every line that is no row of another table. Nothing is left out, so the rows of all
-- tables together are the non-empty lines of the raw files.
--
-- `event` says which of five it is:
--   the recorder's own line (`"type":"tape"`): its event, as `apps/tape/README.md` lists them:
--     `connected`, `disconnected`, `gap`, `refused`, `unreadable`, `stopped`. A book counts
--     only from its next full book after `gap` or `connected`;
--   Kalshi's answer to a command: its type (`subscribed`, `unsubscribed`, `ok`, `error`,
--     and the lists of index names);
--   `lake: unknown type`: a message type that no table takes. Somebody has to look;
--   `lake: inexact number`: a frame of a table without `body`, with a number that the row
--     could not give back equal (`frames.sql`, part 4). Somebody has to look;
--   `lake: unreadable`: not `<time in ns>\t<JSON object with a type>`. `body` is then the whole
--     line, the time included. The last line of a `.cut.tsv.zst` is often one, once the loader
--     has decompressed that file by itself: ClickHouse refuses it (README.md, "How to run it").
-- Otherwise `body` is the message, byte for byte. `extra` is always `{}`: `body` has all of it.
SELECT
    recv_ns,
    node,
    src_key,
    src_line,
    toInt64(0) AS ts_ms,
    if(unreadable, 0, lake_time(top, 'sending_ts_ms')) AS sent_ms,
    '{}' AS extra,
    multiIf(
        unreadable, 'lake: unreadable',
        inexact, 'lake: inexact number',
        type = 'tape', ifNull(lake_text(top, 'event'), 'tape'),
        type IN ('subscribed', 'unsubscribed', 'ok', 'error',
            'cfbenchmarks_value_indexlist', 'cfbenchmarks_value_5hz_indexlist'), type,
        'lake: unknown type') AS event,
    stream,
    if(unreadable, line, body) AS body
FROM frames
WHERE goes_to = 'notes'
