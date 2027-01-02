-- One UTC day: the contracts in `trades` against Kalshi's own volume in `candles_1m`, market by
-- market and then added up. `ok` is 1 when they are at most one part in a thousand apart, which
-- is what the all-data spec asks of R5, and nothing below says that the sums are not whole.
-- Counts only, never a price: sealed markets are counted too, so run it with the login that may
-- read them. Parameter: day, like --param_day=2026-11-03.
-- It counts what `past check` counts from the raw files (../check.go), column for field.
-- ../README.md, "The check", names where the two differ.
--
-- A trade can stand in `trades` more than once, from the tape and from REST, or from the files
-- of two hours (../trades.go): it counts once by market and `trade_id`. One without a `trade_id`
-- cannot be told from another, so each row of it counts.
-- A minute belongs to the day in which it starts, as in ../../sql/past_candles.sql.
WITH
    -- A column can hold more than a count can be: below zero, and above what ../check.go can add up.
    number -> if(number >= 0 AND number <= toDecimal64('4611686018427.38', 2), number, NULL) AS count_of,
    toUnixTimestamp(toDateTime({day:Date}, 'UTC')) AS start,
    -- The walk's note at the end of the day's first hour of candles says which markets it asked
    -- (../candles.go). The newest counts when the day was walked twice.
    (
        SELECT argMax(tuple(JSONExtract(body, 'listed', 'Nullable(Int64)'), length(JSONExtractArrayRaw(body, 'not_listed')), JSONExtract(body, 'left_out_by', 'Array(String)')), recv_ns)
        FROM notes
        WHERE stream = 'past-candles' AND event = 'window' AND JSONHas(body, 'markets') AND JSONExtractInt(body, 'start') = start
    ) AS asked,
    (
        SELECT count() FROM notes
        WHERE stream IN ('past-trades', 'past-candles') AND event LIKE 'lake:%' AND position(src_key, concat('/date=', toString({day:Date}), '/')) > 0
    ) AS stray,
    -- The notes at the ends of the day's files: the hours that each stream has, and how many
    -- walks wrote the candles. The newest file of an hour counts.
    (
        SELECT tuple(uniqExactIf(hour, stream = 'past-trades'), uniqExactIf(hour, stream = 'past-candles'), uniqExactIf(walk, stream = 'past-candles'))
        FROM
        (
            SELECT stream, JSONExtractInt(body, 'start') AS hour,
                argMax(if(JSONExtractString(body, 'walk') = '', toString(hour), JSONExtractString(body, 'walk')), recv_ns) AS walk
            FROM notes
            WHERE stream IN ('past-trades', 'past-candles') AND event = 'window' AND hour >= start AND hour < start + 86400
            GROUP BY stream, hour
        )
    ) AS files,
    -- `ts_ms` is 0 when `created_time` cannot be read. Nobody knows the day of such a trade.
    (SELECT count() FROM trades WHERE ts_ms = 0 AND position(src_key, concat('/date=', toString({day:Date}), '/')) > 0) AS timeless
SELECT
    {day:Date} AS day,
    sum(n) AS trades,
    -- Not 0 in one of the next two means: Kalshi sent a count in a form that its column cannot
    -- hold, and the sums below lack it. `ok` is then 0.
    sum(uncounted) AS trades_without_a_count,
    sum(unmeasured) AS candles_without_a_volume,
    -- Trades that stand there with two different counts. The larger one is in the sum.
    sum(two_counts) AS trades_with_two_counts,
    timeless AS trades_without_a_time,
    countIf(n > 0) AS markets,
    sum(traded) AS contracts_in_trades,
    sum(candle_volume) AS kalshi_volume,
    sum(if(left_out, 0, abs(traded - candle_volume))) AS apart,
    -- Markets with a stored trade for which the walk asked no candles (`PAST_CANDLE_LEAVE_OUT`), and
    -- their contracts. `ok` says nothing of them. One that has candles all the same is compared.
    countIf(left_out) AS markets_left_out,
    sumIf(traded, left_out) AS contracts_left_out,
    -- NULL: the candles were asked without a list of the day's markets (day_markets.sql), so only
    -- for markets with a stored trade. A market whose trades are all missing is then in neither
    -- sum, and `ok` is 0 whatever the sums say.
    asked.1 AS markets_listed,
    -- Markets with a stored trade that the list lacked: the list was not whole.
    asked.2 AS traded_not_listed,
    -- Lines of the day's files that no table took (`lake: ...` in ../../sql/past_notes.sql).
    stray AS lines_without_a_table,
    24 - files.1 AS hours_without_trades,
    24 - files.2 AS hours_without_candles,
    -- More than 1: a run that asked the day again ended before it had replaced every file of
    -- candles, and `markets_listed` speaks for the new ones alone.
    files.3 AS candle_walks,
    apart * 1000 <= kalshi_volume AND trades_without_a_count = 0 AND candles_without_a_volume = 0
        AND markets_listed IS NOT NULL AND traded_not_listed = 0 AND lines_without_a_table = 0
        AND trades_with_two_counts = 0 AND trades_without_a_time = 0
        AND hours_without_trades = 0 AND hours_without_candles = 0 AND candle_walks = 1 AS ok
FROM
(
    SELECT *, minutes = 0 AND arrayExists(prefix -> startsWith(ticker, prefix), asked.3) AS left_out FROM
(
    SELECT ticker, count() AS n, countIf(held IS NULL) AS uncounted, countIf(counts > 1) AS two_counts, sum(ifNull(held, 0)) AS traded
    FROM
    (
        SELECT ticker, max(count_of(qty)) AS held, uniqExact(count_of(qty)) AS counts
        FROM trades
        WHERE ts_ms >= start * 1000 AND ts_ms < (start + 86400) * 1000
        GROUP BY ticker, trade_id, if(trade_id = '', (src_key, src_line), ('', toUInt32(0)))
    )
    GROUP BY ticker
) AS t
FULL OUTER JOIN
(
    SELECT ticker, count() AS minutes, countIf(count_of(volume) IS NULL) AS unmeasured, sum(ifNull(count_of(volume), 0)) AS candle_volume FROM candles_1m WHERE end_ts > start AND end_ts <= start + 86400 GROUP BY ticker
) AS c USING (ticker)
)
