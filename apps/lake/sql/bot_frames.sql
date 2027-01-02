-- bot_frames: every line of the files that `packages/live/src/jobs/bot-records.ts` writes (`lake/v1/` in the
-- documents' bucket), parsed once. Run it first, then bot_log.sql and bot_notes.sql: together they give one row
-- for each line.
--
-- A line is `<time in ns>\t{"type":…,"bot":…,"run":…,"ticker":…,"seq":…,"msg":<the record>}`. As in past_frames.sql
-- `msg` stands last and is cut out of the line, so it is the record as the bot wrote it, byte for byte.
CREATE OR REPLACE VIEW bot_frames AS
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
    -- The fields around `msg` that no column holds, for `extra`: none is known.
    arrayMap(f -> concat(toJSONString(f.1), ':', f.2), arrayFilter(
        f -> f.1 NOT IN ('type', 'bot', 'run', 'ticker', 'seq', 'msg'), JSONExtractKeysAndValuesRaw(frame))) AS around,
    recv_ns = 0 OR type = '' AS unreadable,
    -- A damaged line of a bot's log is copied as a text, so any JSON will do.
    if(NOT unreadable AND type IN ('signal_log', 'turn', 'frame', 'study') AND msg_at > 0 AND isValidJSON(msg),
        'bot_log', 'notes') AS goes_to
FROM raw_lines
WHERE line != ''
