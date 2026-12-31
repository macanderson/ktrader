-- both: Kalshi's and Polymarket's best prices and the volume at them, side by side, for each second in which one of
-- the two said something about a pair of the table `match` (package R3: which Polymarket outcome is which Kalshi market).
-- A view over the tables `quotes`, `match`, poly_quotes, poly_book_changes and poly_book_full. It is no file of a
-- stream: run it once, after those tables are there. For studies only: no order goes to Polymarket.
--
-- second: by our own clock (recv_ns), because the two sources' clocks differ. A side that said nothing in a second is
--   NULL in it: carry the last row forward to compare (`ORDER BY second` with `last_value(...) IGNORE NULLS`).
-- kalshi_*: the last `ticker` message of the second, YES prices of kalshi_ticker, sizes in contracts.
-- poly_*: the last best prices of the second for the outcome asset_id, sizes in shares. Whether that outcome is the
--   YES or the NO of the ticker, and how the two contracts differ, is what `match` says (`kind`, `differs`).
-- poly_bid_size and poly_ask_size are NULL when no frame of the second said what stands at that price: Polymarket's
--   `best_bid_ask` names no size, a `price_change` names the size of one level, a `book` of all.
-- A pair counts from its `from_ts` to its `to_ts` (milliseconds, as R3 writes them. `to_ts` 0: no end yet).
--
-- Slow on purpose: it reads every row of the pair's tables. Ask with a filter on kalshi_ticker or asset_id and on time.
CREATE OR REPLACE VIEW both AS
WITH
    kalshi AS
    (
        SELECT
            ticker,
            toInt64(intDiv(recv_ns, 1000000000)) AS s,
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
            argMax(tuple(bid, ask), tuple(recv_ns, src_line, part, change)) AS last,
            -- The last size that was said, with the price it stood at. It counts only while that price is still the best.
            argMaxIf(tuple(bid, bid_size), tuple(recv_ns, src_line, part, change), bid_size IS NOT NULL) AS sized_bid,
            argMaxIf(tuple(ask, ask_size), tuple(recv_ns, src_line, part, change), ask_size IS NOT NULL) AS sized_ask
        FROM poly_said
        WHERE asset_id != ''
        GROUP BY asset_id, s
    ),
    kalshi_pairs AS
    (
        SELECT m.kalshi_ticker AS kalshi_ticker, m.condition_id AS condition_id, m.asset_id AS asset_id, m.kind AS kind, m.differs AS differs,
            kalshi.s AS s, kalshi.last.1 AS kalshi_bid, kalshi.last.2 AS kalshi_ask, kalshi.last.3 AS kalshi_bid_size, kalshi.last.4 AS kalshi_ask_size
        FROM kalshi
        INNER JOIN `match` AS m ON kalshi.ticker = m.kalshi_ticker
        WHERE kalshi.s * 1000 >= m.from_ts AND (m.to_ts <= 0 OR kalshi.s * 1000 < m.to_ts)
    ),
    poly_pairs AS
    (
        SELECT m.kalshi_ticker AS kalshi_ticker, m.condition_id AS condition_id, m.asset_id AS asset_id, m.kind AS kind, m.differs AS differs,
            poly.s AS s, poly.last.1 AS poly_bid, poly.last.2 AS poly_ask,
            if(poly.sized_bid.1 = poly.last.1, poly.sized_bid.2, NULL) AS poly_bid_size,
            if(poly.sized_ask.1 = poly.last.2, poly.sized_ask.2, NULL) AS poly_ask_size
        FROM poly
        INNER JOIN `match` AS m ON poly.asset_id = m.asset_id
        WHERE poly.s * 1000 >= m.from_ts AND (m.to_ts <= 0 OR poly.s * 1000 < m.to_ts)
    )
SELECT
    toDateTime(s, 'UTC') AS second,
    kalshi_ticker,
    condition_id,
    asset_id,
    kind,
    differs,
    kalshi_bid,
    kalshi_ask,
    kalshi_bid_size,
    kalshi_ask_size,
    poly_bid,
    poly_ask,
    poly_bid_size,
    poly_ask_size
FROM kalshi_pairs
FULL JOIN poly_pairs USING (kalshi_ticker, condition_id, asset_id, kind, differs, s)
SETTINGS join_use_nulls = 1;
