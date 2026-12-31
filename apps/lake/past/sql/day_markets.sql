-- The list of one UTC day's markets, for `past markets <day>`: every market that was open at
-- some moment of that day and ever traded. It comes from `ref_markets`, which
-- apps/lake/reference fills from Kalshi's lists of markets, and never from `trades`: with it
-- the walk asks candles for a market whose trades are all missing too (../markets.go).
-- Parameter: day, like --param_day=2026-11-03. One ticker a row, in order.
--
-- `ref_markets` has a row for each time Kalshi named a market. The earliest `open_time`, the
-- latest `close_time` and the largest `volume_fp` of them count, and what cannot be read is
-- asked for and not left out: a market that closed early has a version with a later close, and
-- one more request costs less than a market that the check does not see.
-- A market is named only when `ref_markets` has it: `reference cover` brings what its lists
-- lacked. Run this with the login that reads sealed rows, or the sealed markets are missing
-- and the check names them as not on the list. It gives tickers and no price.
SELECT ticker
FROM
(
    SELECT ticker, min(open_time) AS opened, max(close_time) AS closed, max(volume_fp) AS traded
    FROM ref_markets
    WHERE ticker != ''
    GROUP BY ticker
)
WHERE (opened IS NULL OR opened < toDateTime64({day:Date} + 1, 6, 'UTC'))
    AND (closed IS NULL OR closed >= toDateTime64({day:Date}, 6, 'UTC'))
    AND (traded IS NULL OR traded > 0)
ORDER BY ticker
