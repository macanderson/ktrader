-- both: Kalshi's and Polymarket's best prices and the volume at them, side by side, for each second in which one of
-- the two said something about a pair of the table `match` (package R3: which Polymarket outcome is which side of
-- which Kalshi market). A view over the tables `quotes`, `match`, poly_quotes, poly_book_changes and poly_book_full.
-- It is no file of a stream: run it once, after those tables are there. For studies only: no order goes to Polymarket.
-- Prove it: `node --test apps/lake/sql/poly_under.test.mjs`, the tests whose names start with `both`.
--
-- One row for each pair and second: (kalshi_ticker, asset_id, second) is there once.
-- A pair is (kalshi_ticker, asset_id). R3 writes its whole list again on every run, and each line is a row of
--   `match`, so a pair is there once for each run: its newest row (recv_ns, then src_line) is its word, here in
--   condition_id, kind, differs and kalshi_side. A pair that a later run no longer lists keeps its last word.
--   It counts from its `from_ts` to its `to_ts` (milliseconds, as R3 writes them. `to_ts` 0: no end yet).
-- second: the start of the second, by our own clock (recv_ns), because the two sources' clocks differ.
--   Trap: the row holds the LAST word of that second, so it is known only when the second is over. A study that
--   takes `second` as the time of the row looks up to one second ahead. Take `second + 1` as the time from which
--   the whole row is known, or kalshi_recv_ns and poly_recv_ns: when each side's word of this row came.
-- kalshi_recv_ns, poly_recv_ns: NULL means that this side said nothing in this second. A price that is NULL beside a
--   recv_ns that is not NULL was said: there is no bid, or no ask. So do not carry prices forward with
--   `last_value(...) IGNORE NULLS`: it brings back a bid that is gone. Carry the last row in which the side spoke:
--     argMaxIf(tuple(poly_bid, poly_ask, poly_bid_size, poly_ask_size), second, poly_recv_ns IS NOT NULL)
--         OVER (PARTITION BY kalshi_ticker, asset_id ORDER BY second)
-- kalshi_side: `yes` when the outcome asset_id wins with YES of kalshi_ticker, `no` when it wins with NO (R3 writes
--   it into `match.extra`). '' when `match` does not say. A market with two outcomes has two pairs, one for each side.
-- kalshi_bid, kalshi_ask, kalshi_bid_size, kalshi_ask_size: the last `ticker` message of the second, YES prices of
--   kalshi_ticker in dollars, sizes in contracts. With kalshi_side `no` they are the other side of what poly_* says.
-- kalshi_side_bid, kalshi_side_ask, kalshi_side_bid_size, kalshi_side_ask_size: the same message as prices of the
--   side kalshi_side. COMPARE THESE with poly_*. For `no`: the bid is 1 - the YES ask with the size at the YES ask,
--   the ask is 1 - the YES bid with the size at the YES bid, which is exact on Kalshi, where a NO bid is a YES ask.
--   NULL when kalshi_side is ''. How the two contracts differ beside that is in `kind` and `differs`.
-- poly_bid, poly_ask: the last best prices of the second for the outcome asset_id, as Polymarket says them for that
--   outcome. Sizes in shares.
-- poly_bid_size and poly_ask_size are NULL when no frame of the second said what stands at that price: Polymarket's
--   `best_bid_ask` names no size, a `price_change` names the size of one level, a `book` of all. A size counts only
--   when it was said for the price that is the best one at the end of the second.
--
-- Ask with `WHERE kalshi_ticker = … AND asset_id = …` and a range of `second`: the three reach the sort keys of the
-- tables below, (ticker, recv_ns) and (asset_id, recv_ns), so only that pair's rows of that time are read. With one
-- of the two names the other side is read for every market of that time, and without a time for all time. That is
-- why the two sides meet in UNION ALL and GROUP BY and not in a FULL JOIN: no filter goes through a FULL JOIN.
CREATE OR REPLACE VIEW both AS
WITH
    pairs AS
    (
        SELECT
            kalshi_ticker,
            asset_id,
            argMax(tuple(condition_id, kind, differs, from_ts, to_ts, JSONExtractString(extra, 'kalshi_side')), tuple(recv_ns, src_line)) AS word
        FROM `match`
        WHERE kalshi_ticker != '' AND asset_id != ''
        GROUP BY kalshi_ticker, asset_id
    ),
    kalshi AS
    (
        SELECT
            ticker,
            toInt64(intDiv(recv_ns, 1000000000)) AS s,
            max(recv_ns) AS said_ns,
            argMax(tuple(bid, ask, bid_size, ask_size), tuple(recv_ns, src_line)) AS last
        FROM quotes
        WHERE ticker != ''
        GROUP BY ticker, s
    ),
    poly_said AS
    (
        SELECT asset_id, recv_ns, src_line, part, toUInt32(0) AS change,
            best_bid AS bid, best_ask AS ask,
            CAST(NULL AS Nullable(Decimal(38, 18))) AS bid_size, CAST(NULL AS Nullable(Decimal(38, 18))) AS ask_size
        FROM poly_quotes
        UNION ALL
        SELECT asset_id, recv_ns, src_line, part, change,
            best_bid AS bid, best_ask AS ask,
            if(side = 'BUY' AND price = best_bid, size, NULL) AS bid_size,
            if(side = 'SELL' AND price = best_ask, size, NULL) AS ask_size
        FROM poly_book_changes
        -- A change that names no best price says nothing about them: the word before it stands.
        WHERE best_bid IS NOT NULL OR best_ask IS NOT NULL
        UNION ALL
        SELECT asset_id, recv_ns, src_line, part, toUInt32(0) AS change,
            if(empty(bids), NULL, arrayMax(x -> x.1, bids)) AS bid,
            if(empty(asks), NULL, arrayMin(x -> x.1, asks)) AS ask,
            if(empty(bids), NULL, arrayFirst(x -> x.1 = arrayMax(y -> y.1, bids), bids).2) AS bid_size,
            if(empty(asks), NULL, arrayFirst(x -> x.1 = arrayMin(y -> y.1, asks), asks).2) AS ask_size
        FROM poly_book_full
    ),
    poly AS
    (
        SELECT
            asset_id,
            toInt64(intDiv(recv_ns, 1000000000)) AS s,
            max(recv_ns) AS said_ns,
            -- One frame can speak of an outcome more than once: `part` and `change` say which word came last.
            argMax(tuple(bid, ask), tuple(recv_ns, src_line, part, change)) AS last,
            -- The last size that was said, with the price it stood at. It counts only while that price is still the best.
            argMaxIf(tuple(bid, bid_size), tuple(recv_ns, src_line, part, change), bid_size IS NOT NULL) AS sized_bid,
            argMaxIf(tuple(ask, ask_size), tuple(recv_ns, src_line, part, change), ask_size IS NOT NULL) AS sized_ask
        FROM poly_said
        WHERE asset_id != ''
        GROUP BY asset_id, s
    ),
    -- Each side's seconds with their pair: at most one row of each side for a pair and second. The types of the
    -- Kalshi columns are those of quotes.sql.
    spoken AS
    (
        SELECT
            p.kalshi_ticker AS kalshi_ticker, p.asset_id AS asset_id, p.word AS word, kalshi.s AS s,
            CAST(kalshi.said_ns AS Nullable(UInt64)) AS k_ns,
            kalshi.last.1 AS k_bid, kalshi.last.2 AS k_ask, kalshi.last.3 AS k_bid_size, kalshi.last.4 AS k_ask_size,
            multiIf(p.word.6 = 'yes', kalshi.last.1, p.word.6 = 'no', 1 - kalshi.last.2, NULL) AS k_side_bid,
            multiIf(p.word.6 = 'yes', kalshi.last.2, p.word.6 = 'no', 1 - kalshi.last.1, NULL) AS k_side_ask,
            multiIf(p.word.6 = 'yes', kalshi.last.3, p.word.6 = 'no', kalshi.last.4, NULL) AS k_side_bid_size,
            multiIf(p.word.6 = 'yes', kalshi.last.4, p.word.6 = 'no', kalshi.last.3, NULL) AS k_side_ask_size,
            CAST(NULL AS Nullable(UInt64)) AS p_ns,
            CAST(NULL AS Nullable(Decimal(38, 18))) AS p_bid, CAST(NULL AS Nullable(Decimal(38, 18))) AS p_ask,
            CAST(NULL AS Nullable(Decimal(38, 18))) AS p_bid_size, CAST(NULL AS Nullable(Decimal(38, 18))) AS p_ask_size
        FROM kalshi
        INNER JOIN pairs AS p ON kalshi.ticker = p.kalshi_ticker
        WHERE kalshi.s * 1000 >= p.word.4 AND (p.word.5 <= 0 OR kalshi.s * 1000 < p.word.5)
        UNION ALL
        SELECT
            p.kalshi_ticker AS kalshi_ticker, p.asset_id AS asset_id, p.word AS word, poly.s AS s,
            CAST(NULL AS Nullable(UInt64)) AS k_ns,
            CAST(NULL AS Nullable(Decimal(18, 4))) AS k_bid, CAST(NULL AS Nullable(Decimal(18, 4))) AS k_ask,
            CAST(NULL AS Nullable(Decimal(18, 2))) AS k_bid_size, CAST(NULL AS Nullable(Decimal(18, 2))) AS k_ask_size,
            CAST(NULL AS Nullable(Decimal(18, 4))) AS k_side_bid, CAST(NULL AS Nullable(Decimal(18, 4))) AS k_side_ask,
            CAST(NULL AS Nullable(Decimal(18, 2))) AS k_side_bid_size, CAST(NULL AS Nullable(Decimal(18, 2))) AS k_side_ask_size,
            CAST(poly.said_ns AS Nullable(UInt64)) AS p_ns,
            poly.last.1 AS p_bid, poly.last.2 AS p_ask,
            if(poly.sized_bid.1 = poly.last.1, poly.sized_bid.2, NULL) AS p_bid_size,
            if(poly.sized_ask.1 = poly.last.2, poly.sized_ask.2, NULL) AS p_ask_size
        FROM poly
        INNER JOIN pairs AS p ON poly.asset_id = p.asset_id
        WHERE poly.s * 1000 >= p.word.4 AND (p.word.5 <= 0 OR poly.s * 1000 < p.word.5)
    )
SELECT
    toDateTime(s, 'UTC') AS second,
    kalshi_ticker,
    any(word.1) AS condition_id,
    asset_id,
    any(word.2) AS kind,
    any(word.3) AS differs,
    any(word.6) AS kalshi_side,
    max(k_ns) AS kalshi_recv_ns,
    max(k_bid) AS kalshi_bid,
    max(k_ask) AS kalshi_ask,
    max(k_bid_size) AS kalshi_bid_size,
    max(k_ask_size) AS kalshi_ask_size,
    max(k_side_bid) AS kalshi_side_bid,
    max(k_side_ask) AS kalshi_side_ask,
    max(k_side_bid_size) AS kalshi_side_bid_size,
    max(k_side_ask_size) AS kalshi_side_ask_size,
    max(p_ns) AS poly_recv_ns,
    max(p_bid) AS poly_bid,
    max(p_ask) AS poly_ask,
    max(p_bid_size) AS poly_bid_size,
    max(p_ask_size) AS poly_ask_size
FROM spoken
GROUP BY kalshi_ticker, asset_id, s;
