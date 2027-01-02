-- past_frames: every non-empty line of the streams `past-trades` and `past-candles`, parsed
-- once and sent to exactly one table. Run frames.sql first, for `lake_inexact`, then this file, then
-- past_trades.sql, past_candles.sql and past_notes.sql: together they give one row for each line.
--
-- In: `raw_lines (src_key String, src_line UInt32, node String, line String)`, a view or a
-- table over raw files as `LineAsString`, as every file of this folder reads it.
-- `src_key` holds the file's `stream=<s>` part, `src_line` counts from 1.
--
-- `msg` is cut out of the line and not parsed, so it is Kalshi's object byte for byte: a JSON
-- function would write numbers and escapes anew. ../past/raw.go writes `msg` last for that.
CREATE OR REPLACE VIEW past_frames AS
SELECT
    src_key,
    src_line,
    node,
    line,
    extract(src_key, 'stream=([^/]+)') AS stream,
    position(line, '\t') AS tab,
    if(tab > 1, toUInt64OrZero(substring(line, 1, tab - 1)), 0) AS recv_ns,
    if(tab > 0, substring(line, tab + 1), '') AS frame,
    if(isValidJSON(frame) AND JSONType(frame) = 'Object', JSONExtractString(frame, 'type'), '') AS type,
    position(frame, ',"msg":') AS msg_at,
    if(msg_at > 0, substring(frame, msg_at + 7, length(frame) - msg_at - 7), '') AS msg,
    JSONExtractInt(frame, 'sent_ms') AS sent_ms,
    -- The fields around `msg` that no column holds, for `extra`.
    arrayMap(f -> concat(toJSONString(f.1), ':', f.2),
        arrayFilter(f -> f.1 NOT IN ('type', 'msg', 'sent_ms', 'ticker'), JSONExtractKeysAndValuesRaw(frame))) AS around,
    -- Not `<ns>\t<JSON object with a type>`: no row could give such a line back.
    recv_ns = 0 OR type = '' AS unreadable,
    -- A trade or a candle counts only with an object as `msg`, at the end of the line.
    msg_at > 0 AND isValidJSON(msg) AND JSONType(msg) = 'Object' AND JSONExtractRaw(frame, 'msg') != '' AS whole,
    -- A number that `extra` could not give back, as in frames.sql (part 4): the line goes to `notes` whole. Here the
    -- fields of `msg` are read once, and one that comes back equal after two times does after one.
    NOT unreadable AND lake_inexact(frame) AS inexact,
    -- The stream decides first, then the type, as in frames.sql.
    multiIf(
        unreadable OR inexact, 'notes',
        stream = 'past-trades' AND type = 'trade' AND whole, 'trades',
        stream = 'past-candles' AND type = 'candle' AND whole, 'candles_1m',
        'notes') AS goes_to
FROM raw_lines
-- Every second line of a file of the tape is empty. These files have none, and the same rule holds.
WHERE line != ''
