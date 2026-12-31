-- One UTC day: the contracts in `trades` against Kalshi's own volume in `candles_1m`, market by
-- market and then added up. `ok` is 1 when they are at most one part in a thousand apart, which
-- is what the all-data spec asks of R5. Counts only, never a price: sealed markets are counted too,
-- so run it with the login that may read them. Parameter: day, like --param_day=2026-11-03.
--
-- A trade can stand in `trades` twice, once from the tape and once from REST: it counts once.
-- A minute belongs to the day in which it starts, as in past_candles.sql.
WITH
    toUnixTimestamp(toDateTime({day:Date}, 'UTC')) AS start
SELECT
    {day:Date} AS day,
    sum(n) AS trades,
    -- Not 0 in one of the next two means: Kalshi sent a count in a form that its column cannot
    -- hold, and the sums below lack it. `ok` is then 0.
    sum(uncounted) AS trades_without_a_count,
    sum(unmeasured) AS candles_without_a_volume,
    countIf(n > 0) AS markets,
    sum(traded) AS contracts_in_trades,
    sum(candle_volume) AS kalshi_volume,
    sum(abs(traded - candle_volume)) AS apart,
    apart * 1000 <= kalshi_volume AND trades_without_a_count = 0 AND candles_without_a_volume = 0 AS ok
FROM
(
    SELECT ticker, count() AS n, countIf(qty IS NULL) AS uncounted, sum(ifNull(qty, 0)) AS traded
    FROM (SELECT ticker, trade_id, any(qty) AS qty FROM trades WHERE ts_ms >= start * 1000 AND ts_ms < (start + 86400) * 1000 GROUP BY ticker, trade_id)
    GROUP BY ticker
) AS t
FULL OUTER JOIN
(
    SELECT ticker, countIf(volume IS NULL) AS unmeasured, sum(ifNull(volume, 0)) AS candle_volume FROM candles_1m WHERE end_ts > start AND end_ts <= start + 86400 GROUP BY ticker
) AS c USING (ticker)
