-- What the variables of one series hear, out of the lake, in the order of arrival: `../lake-events.ts` reads it and
-- says what it wants of the rows. Ask with FORMAT JSONEachRow. A column that is of another table is empty.
--
--   asset               the series: "KXMADEUP15M"
--   from_ns, until_ns   by `recv_ns`, the first included and the second not
--
-- The books and their notes come from one node for each stream and hour: the loader picks it. What the other node had in
-- a gap of that one (`.fill-` in `loaded`, apps/lake/fill.go) is left out: the reader starts every book of a stream anew when
-- the node changes, so rows of two nodes in turn would cost it more than the gap did. Trades come from both, and
-- the reader counts each once.
--
-- It asks `<table>_older`, which has every day, and names the files. The books are never on the fast disk, and a view
-- with a condition on `recv_ns` opens every file of them that was ever written. ClickHouse takes up to 1,000 names of
-- `_path` without a list of the bucket, and passes over those that are not there: a file without a row has no object.
-- apps/lake/variables_test.go runs this on a lake that the loader filled, and counts what is opened.
WITH
    -- https://<bucket>.s3.<region>.amazonaws.com/v1/..., or http://<address>/<bucket>/v1/... in the tests.
    (
        SELECT extract(engine_full, '//(?:[^/.:]+[.:][^/]+/)?([^/.]+)(?:[.]s3[.][^/]+)?/v1/')
        FROM system.tables
        WHERE database = 'lake' AND name = 'book_changes_older'
    ) AS bucket,
    files AS
    (
        -- `lakeKey` in apps/lake/sources.go.
        SELECT replaceRegexpOne(src_key,
            '^tape/v1/node=([^/]+)/(date=[^/]+/hour=[^/]+)/stream=([^/]+)/([0-9]+(?:[.]cut)?)[.]tsv(?:[.]zst)?$', '/\\2/\\3.\\1.\\4.parquet') AS object
        FROM lake.loaded_fast
        WHERE match(src_key, '^tape/v1/node=[^/]+/date=[^/]+/hour=[^/]+/stream=(?:trades|books-[0-9]+)/')
            AND position(version, '.fill-') = 0
            -- A file begins with its first line, whose time is its name, and ends with the five minutes of the clock. A
            -- line that was stamped a moment before another can come after it, so in the next file: that one is read too.
            AND toUInt64OrZero(extract(src_key, '/([0-9]+)[^/]*$')) >= {from_ns:UInt64} - {from_ns:UInt64} % 300000000000
            AND toUInt64OrZero(extract(src_key, '/([0-9]+)[^/]*$')) < {until_ns:UInt64} + 300000000000
    )
SELECT * FROM
(
    SELECT 'book_full' AS table, recv_ns, node, src_key, src_line, ts_ms, sent_ms, ticker,
        yes, no, '' AS side, NULL AS price, NULL AS delta,
        '' AS trade_id, NULL AS yes_price, NULL AS qty, '' AS taker_outcome_side, false AS is_block,
        '' AS event, '' AS stream
    FROM lake.book_full_older
    WHERE _path IN (SELECT concat(bucket, '/v1/book_full', object) FROM files)
        AND startsWith(ticker, concat({asset:String}, '-')) AND recv_ns >= {from_ns:UInt64} AND recv_ns < {until_ns:UInt64}
    UNION ALL
    SELECT 'book_changes', recv_ns, node, src_key, src_line, ts_ms, sent_ms, ticker,
        [], [], ifNull(side, ''), price, delta, '', NULL, NULL, '', false, '', ''
    FROM lake.book_changes_older
    WHERE _path IN (SELECT concat(bucket, '/v1/book_changes', object) FROM files)
        AND startsWith(ticker, concat({asset:String}, '-')) AND recv_ns >= {from_ns:UInt64} AND recv_ns < {until_ns:UInt64}
    UNION ALL
    SELECT 'trades', recv_ns, node, src_key, src_line, ts_ms, sent_ms, ticker,
        [], [], '', NULL, NULL, trade_id, yes_price, qty, ifNull(taker_outcome_side, ''), ifNull(is_block, false), '', ''
    FROM lake.trades_older
    -- A trade that came over REST later is in no file of the tape: nobody heard it at its moment. Nor one without a name.
    WHERE _path IN (SELECT concat(bucket, '/v1/trades', object) FROM files)
        AND startsWith(ticker, concat({asset:String}, '-')) AND recv_ns >= {from_ns:UInt64} AND recv_ns < {until_ns:UInt64}
        AND trade_id != ''
    UNION ALL
    SELECT 'notes', recv_ns, node, src_key, src_line, ts_ms, sent_ms, '',
        [], [], '', NULL, NULL, '', NULL, NULL, '', false, event, stream
    FROM lake.notes_older
    WHERE _path IN (SELECT concat(bucket, '/v1/notes', object) FROM files)
        AND recv_ns >= {from_ns:UInt64} AND recv_ns < {until_ns:UInt64}
        AND event IN ('connected', 'disconnected', 'gap', 'subscribed')
)
ORDER BY recv_ns, src_key, src_line
