-- What Kalshi said of the contracts of one series themselves, and the notes of the line that carried it: `../lake-facts.ts`
-- reads it. Ask with FORMAT JSONEachRow. Ask by itself: it has to begin a month before the other rows, `LISTED_AHEAD_MS` there.
--
--   asset               the series: "KXMADEUP15M"
--   from_ns, until_ns   by `recv_ns`, the first included and the second not
--
-- Of the stream `life` alone, the channel that a bot hears. One node for each hour: the loader picks it. What the other node
-- had in a gap of that one (`.fill-` in `loaded`, apps/lake/fill.go) is left out: the reader forgets every contract when the
-- node changes, so rows of two nodes in turn would cost it more than the gap did.
--
-- It asks the view, unlike `market-rows.sql`: the messages are few, and the newest `LAKE_FAST_DAYS` days of them lie on the
-- fast disk, sorted by market, so a month of one series reads its own rows and little more. A month that begins before those
-- days is read from the bucket, where the view opens every older file of the table.
SELECT * FROM
(
    SELECT 'life' AS table, recv_ns, node, src_key, src_line, ticker, ifNull(event_ticker, '') AS event_ticker,
        '' AS event, '' AS stream, body
    FROM lake.life
    -- A change of an event's fees names no market, and the rows without one lie together.
    WHERE (startsWith(ticker, concat({asset:String}, '-'))
            OR (ticker = '' AND startsWith(ifNull(event_ticker, ''), concat({asset:String}, '-'))))
        AND kind IN ('market_lifecycle_v2', 'event_fee_update') AND src_key LIKE '%/stream=life/%'
        AND src_key NOT IN (SELECT src_key FROM lake.loaded_fast WHERE position(version, '.fill-') > 0 AND src_key LIKE '%/stream=life/%')
        AND recv_ns >= {from_ns:UInt64} AND recv_ns < {until_ns:UInt64}
    UNION ALL
    SELECT 'notes', recv_ns, node, src_key, src_line, '', '', event, stream, body
    FROM lake.notes
    WHERE stream = 'life' AND event IN ('connected', 'disconnected', 'gap', 'subscribed')
        AND recv_ns >= {from_ns:UInt64} AND recv_ns < {until_ns:UInt64}
)
ORDER BY recv_ns, src_key, src_line
