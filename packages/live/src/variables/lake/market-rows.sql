-- What the variables of one series hear, out of the lake, in the order of arrival: `../lake-events.ts` reads it and
-- says what it wants of the rows. Ask with FORMAT JSONEachRow. A column that is of another table is empty.
--
--   asset               the series: "KXMADEUP15M"
--   from_ns, until_ns   by `recv_ns`, the first included and the second not
--
-- The books and their notes come from one node for each stream and hour: the loader picks it. Trades come from both, and
-- the reader counts each once. `apps/lake/sql/variables.test.mjs` runs this on a real ClickHouse.
SELECT * FROM
(
    SELECT 'book_full' AS table, recv_ns, node, src_key, src_line, ts_ms, sent_ms, ticker,
        yes, no, '' AS side, NULL AS price, NULL AS delta,
        '' AS trade_id, NULL AS yes_price, NULL AS qty, '' AS taker_outcome_side, false AS is_block,
        '' AS event, '' AS stream
    FROM lake.book_full
    WHERE startsWith(ticker, concat({asset:String}, '-')) AND recv_ns >= {from_ns:UInt64} AND recv_ns < {until_ns:UInt64}
    UNION ALL
    SELECT 'book_changes', recv_ns, node, src_key, src_line, ts_ms, sent_ms, ticker,
        [], [], ifNull(side, ''), price, delta, '', NULL, NULL, '', false, '', ''
    FROM lake.book_changes
    WHERE startsWith(ticker, concat({asset:String}, '-')) AND recv_ns >= {from_ns:UInt64} AND recv_ns < {until_ns:UInt64}
    UNION ALL
    SELECT 'trades', recv_ns, node, src_key, src_line, ts_ms, sent_ms, ticker,
        [], [], '', NULL, NULL, trade_id, yes_price, qty, ifNull(taker_outcome_side, ''), ifNull(is_block, false), '', ''
    FROM lake.trades_heard
    -- A trade that came over REST later, or one without a name, was heard by nobody at its moment.
    WHERE startsWith(ticker, concat({asset:String}, '-')) AND recv_ns >= {from_ns:UInt64} AND recv_ns < {until_ns:UInt64}
        AND node != 'rest' AND trade_id != ''
    UNION ALL
    SELECT 'notes', recv_ns, node, src_key, src_line, ts_ms, sent_ms, '',
        [], [], '', NULL, NULL, '', NULL, NULL, '', false, event, stream
    FROM lake.notes
    WHERE recv_ns >= {from_ns:UInt64} AND recv_ns < {until_ns:UInt64}
        AND (stream = 'trades' OR startsWith(stream, 'books-'))
        AND event IN ('connected', 'disconnected', 'gap', 'subscribed')
)
ORDER BY recv_ns, src_key, src_line
