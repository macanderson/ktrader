-- under_notes: the rows that the streams of Kraken, Bitstamp and Coinbase add to the table `notes`: every line that under_book,
-- under_orders and under_trades do not take. Columns and their order are those of `notes`.
-- under_frames.sql has what all files share.
--
-- `event` says which it is:
--   the recorder's own line (`"type":"tape"`): its event, `connected`, `disconnected`, `no book`, `stopped`. A book
--     counts only from its next whole book after `connected`;
--   what an exchange says beside prices: Kraken's `heartbeat` and `status` (its channel), its answer to `subscribe` and
--     `unsubscribe` (its method, with `success` in the body), Bitstamp's events that start with `bts:`, and Coinbase's
--     `heartbeat`, `heartbeats` (its futures), `subscriptions` and `error`;
--   `instrument`: Kraken's list of every asset and pair, with the steps of price and size, the status and how much
--     of a share one token is (the stream `kraken-instrument`: whole at `snapshot`, what changed at `update`). No
--     table of the contract takes it, and `body` has all of it: read it with the JSON functions;
--   `lake: unknown type`: a kind of message that no table takes, or a known kind in a shape that no row can give back.
--     Somebody has to look;
--   `lake: inexact number`: a frame of a known kind with a number that its row could not give back
--     (under_frames.sql, part 1). Nothing is lost: `body` is the frame. Somebody has to look;
--   `lake: unreadable`: not `<time in ns>\t<JSON object>`, or an object with a name twice. `body` is then the whole
--     line, the time included.
-- Otherwise `body` is the message, byte for byte. `extra` is always `{}`: `body` has all of it.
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
        shape = 'inexact', 'lake: inexact number',
        -- A whole book of the recorder that is here has a shape that no row of under_orders can give back.
        under_key(body, 'type') = 'tape' AND event_name NOT IN ('', 'book'), event_name,
        startsWith(event_name, 'bts:'), event_name,
        channel IN ('heartbeat', 'status'), channel,
        startsWith(stream, 'coinbase-') AND under_key(body, 'type') IN ('heartbeat', 'subscriptions', 'error'), under_key(body, 'type'),
        startsWith(stream, 'coinbase-') AND channel IN ('heartbeats', 'subscriptions'), channel,
        channel = 'instrument' AND under_key(body, 'type') IN ('snapshot', 'update') AND JSONType(body, 'data') = 'Object', channel,
        under_key(body, 'method') IN ('subscribe', 'unsubscribe') AND JSONHas(body, 'success'), under_key(body, 'method'),
        'lake: unknown type') AS event,
    stream,
    if(unreadable, line, body) AS body
FROM under_frames
WHERE goes_to = 'notes'
