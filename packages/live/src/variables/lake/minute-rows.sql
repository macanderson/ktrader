-- Kalshi's minute bars of one series, by the end of their minute: `../lake-minutes.ts` reads them and says from when on
-- each was known. Ask with FORMAT JSONEachRow.
--
--   asset               the series: "KXMADEUP15M"
--   from_ns, until_ns   by the end of the minute, the first included and the second not
--   still_ns            only markets with a bar that ended then or later. What a contract did since its open needs its
--                       bars from before the day that is filled, and of a contract that had closed by then nobody needs any
--
-- A walk through the past fetched them, long after their day, so `recv_ns` says nothing of when they were known.
WITH {from_ns:UInt64} AS from_ns, {until_ns:UInt64} AS until_ns, {still_ns:UInt64} AS still_ns
SELECT 'candles_1m' AS table, recv_ns, node, src_key, src_line, ticker, end_ts,
    bid_open, bid_high, bid_low, bid_close, ask_open, ask_high, ask_low, ask_close,
    price_open, price_high, price_low, price_close, volume, open_interest, extra
FROM lake.candles_1m
WHERE startsWith(ticker, concat({asset:String}, '-')) AND end_ts IS NOT NULL
    -- The start of the minute, which the table is sorted by.
    AND ts_ms >= intDiv(from_ns, 1000000) - 60000 AND ts_ms < intDiv(until_ns, 1000000) - 60000
    AND ticker IN
    (
        SELECT ticker FROM lake.candles_1m
        WHERE startsWith(ticker, concat({asset:String}, '-')) AND ts_ms >= intDiv(still_ns, 1000000) - 60000
    )
ORDER BY end_ts, recv_ns, src_key, src_line
