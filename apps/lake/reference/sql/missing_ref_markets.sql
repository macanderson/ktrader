-- Tickers that traded on one day and have no row in `ref_markets`. No row back: package S5 of
-- the all-data plan is done for that day ("every ticker in one day's trades has a row in
-- ref_markets"). Hand what comes back to `reference cover`, then load and ask again.
--
-- Parameter `day`, a UTC date. It names no database, so it asks the one that is the default.
-- Sealed rows lie in a database of their own (the plan's "The door"): ask a second time with
-- that database as the default (`--database`), as the login that may read it, or the sealed
-- tickers are not looked at. It prints tickers and nothing else, so no price of a sealed
-- market leaves the store.
SELECT DISTINCT ticker
FROM trades
WHERE toDate(fromUnixTimestamp64Nano(recv_ns), 'UTC') = {day:Date}
  AND ticker NOT IN (SELECT ticker FROM ref_markets)
ORDER BY ticker
