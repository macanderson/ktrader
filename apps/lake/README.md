# The lake: every recorded row, asked in SQL

Everything that the recorders keep (`apps/tape`) becomes rows: Parquet in a bucket for good, and the
newest months on the fast disk of one ClickHouse server. This page is for whoever wants to ask it.

| Folder       | Holds                                                                             |
| ------------ | --------------------------------------------------------------------------------- |
| `sql/`       | Raw lines into rows, of every recorder: one `SELECT` a table, what a column holds |
| `reference/` | Kalshi's series, events and markets over REST, and their tables `ref_*`           |
| `past/`      | Kalshi's trades and candles from before the tape                                  |
| `door/`      | The three logins, and which rows each may read                                    |
| `ask/`       | `lake ask`: a question from a cloud session to the server. How a row is sealed    |
| `testdata/`  | Made-up frames of every kind. No real data lies in this repository                |

The server, its bucket and its alarms: `terraform/live/lake/README.md`. One command switches it on and checks it:
"Switch it on" there. The loader is the Go program of this folder: `main.go` maps its files, and `sources.go` says
where raw files lie, which tables they fill by which SQL, and what of each table is kept shut. A new source is one
more entry there and its SQL in `sql/`.

## Ask

```bash
apps/lake/ask/lake ask "SELECT count() FROM lake.loaded" --purpose "issue 251: how many raw files the lake holds"
```

- **The answer** comes on the output with tabs between the columns and their names in the first line.
  `--format <name>` takes any format of ClickHouse (`TSV` has no line of names, `JSONEachRow`,
  `PrettyCompact`), and `--parquet <file>` writes a Parquet file.
- **A value in the question**: write `{day:Date}` into the SQL and `--param_day=2026-12-31` after it. It
  arrives as it was written. A list, a tuple or a map is written as SQL writes it: `--param_ids="['a','b']"`.
- **One statement a question**, in SQL. The commands of ClickHouse's own client are none, and
  `INTO OUTFILE` writes nothing: the answer comes back to whoever asked.
- **A purpose with every read**, 20 characters or more: an issue, plan or run and why. The server
  refuses a read without one and logs every read with it (`door/README.md`).
- **Nobody chooses a login.** A cloud session reads as `author`: open tables whole, and of the held
  ones only days that ended `HOLD_DAYS` ago. No login of `lake ask` reads a sealed row.
- **Trouble**: `ask/README.md` has what a cloud session needs and what each exit code means.

## What to know before the first question

- Every table lies in the database `lake`. `<table>` is a view over `<table>_fast` (the newest months,
  on the fast disk) and `<table>_older` (Parquet in the bucket, slower). Ask the view.
- Every table has `recv_ns` (when our recorder got the row, in ns), `ts_ms` (the source's own time,
  0 when it sent none), `node`, `src_key`, `src_line` and `extra`. Ask and sort by `recv_ns`: every row
  has it, and it is the clock of the hold. Only trades are asked by `ts_ms`: the next point but one.
  `sql/README.md` says what a column holds.
- **Open** to `author` whole: `trades`, `perp_trades`, `under_trades`, `poly_trades`, candles,
  `index_1s`, `index_5hz`, `life`, `poly_life`, `poly_markets`, `ref_*`, `match`, `loaded`.
  **Held**, so only old days: every other table, the books, `quotes` and our own `bot_log` among them.
- **Trades have two views.** Both recorders hear every trade and both are loaded, so that a trade which one
  of them missed is there. Ask both by `ts_ms`, the moment of the trade and the same for both nodes, or by
  `ticker`:
  - `trades` has one row a trade, the one that was received first: for the trades of a market, or of an
    hour. ClickHouse joins the nodes' rows by sorting them. A condition on `ticker`, `trade_id` or `ts_ms` is
    applied before that. One on any other column, `recv_ns` too, is applied after it, over every trade the
    lake has: never ask `trades` without one on `ticker` or `ts_ms`.
  - `trades_heard` has every recorder's row, with its `node`: for the newest row, and for whole days or
    weeks of all markets. Count each trade once with `GROUP BY ticker, trade_id, ts_ms`, as question 3.
  - Trades from before the tape came over REST (`node = 'rest'`): their `recv_ns` is when they were fetched,
    and says nothing of when they happened.
  - A trade without a `trade_id` cannot be joined: both views have every node's row of it, and the questions
    below leave it out.

  Measured on two made-up days of 19 million trades, each heard by two nodes, with 4 processors:

  | Question                         | Through `trades` | Through `trades_heard` |
  | -------------------------------- | ---------------- | ---------------------- |
  | 2, the newest row                | 71 s, 6.1 GB     | 0.14 s, 4 MB           |
  | 3, a whole day by `ts_ms`        | 16 s, 5.1 GB     | 3.6 s, 3.8 GB          |
  | One hour of all markets          | 1.4 s, 0.3 GB    |                        |
  | 4 and 5, one market of 300 × 150 | 0.1 s, 12 MB     |                        |

- **A gap of one recorder is filled from the other** (`fill.go`). A stream is loaded from one node an hour, and where that
  one was away the messages that it lacks come from the other, each once. They keep their own `node` and `src_key`, so a
  row whose `node` is not that of its neighbours was filled in. `lake.notes` has the notes of the picked node alone.
  `lake holes <day>` on the server says when each node was away or lacked books, and when both did.
- **Build a book from one node at a time.** In a filled gap a change of one node can be received a moment after the
  whole book of the other that already holds it. Start from a `book_full` of a node and take `book_changes` of that
  node, until `gap`, `disconnected` or `connected`.
- **Lag.** `recv_ns / 1e6 - sent_ms` is the way from Kalshi to the recorder, and `clock` in `lake.notes` how far that
  machine's clock was off (`offset_us`, in `extra` or `body`). When a row was safe on the recorder's disk: the first note
  `saved` of its `src_key` at or after its `recv_ns`. Older files have neither. `apps/tape/README.md` has both.
- **Coinbase** is in `under_book` and `under_trades` with `exchange = 'coinbase'`. `side` is the taker's there as for the others.
- **Polymarket: what is not there is not missing.** A market of Polymarket is kept shut as the Kalshi market
  is whose twin it is (`match`), and also while `match` names no twin of it, because nobody can tell then. So
  `poly_*` shows fewer markets than were recorded, and a market appears when its twin is known (`twins.go`).
- **The books are in the bucket only** (`LAKE_FAST_BOOK_DAYS` is 0), and their view opens every file of them that was ever
  written, whatever you say about `recv_ns`. Ask `<table>_older`, which has every day, and say which files with `_path`:
  `extract(_path, 'date=([0-9-]+)') = '2026-12-31'` opens one day after a list of all. `_path IN (...)` with up to 1,000
  names lists nothing: `packages/live/src/variables/lake/market-rows.sql` works the names out from `lake.loaded_fast`.
- **A file can be away for a while.** When the list of what is kept shut grows, or the loader has learned to sort
  better, nobody reads a row of a file until it is sorted again, newest first (`hidden.go`). Until then a day
  has fewer rows than were recorded: compare with a day before when a count looks low.
- Prices are YES prices in dollars and sizes are contracts, both as exact decimals. A series is the
  part of a ticker before its first `-`.
- **`bot_log`** is what our own bots wrote down: decisions, orders, fills, and the turns without an order
  (`sql/bot_log.sql`). It is a copy, up to two hours old, made by the job `bot-records` (`docs/jobs.md`): without the
  runs that were deleted, and never what an account is judged by. Count a fill by `bot` and `client_id`.
- A `ref_*` table has one row for each time an answer of Kalshi named the object: take the newest with
  `argMax(<column>, recv_ns)`, and never count versions with `count()` (`reference/README.md`).

## How the Parquet is written

One file for each raw file and table, sorted by ticker and time, zstd level 9, no bloom filters (`loaderSettings` in
`pass.go`). Files from before 2 January 2027 have level 3 and bloom filters: the same rows, so nothing converts them
again. Tried on files of 1 January 2027, in bytes, with one processor:

| Table                          | Level 3, bloom filters | Level 3    | Level 9    | Level 19         |
| ------------------------------ | ---------------------- | ---------- | ---------- | ---------------- |
| `book_changes`, five minutes   | 5,360,907              | 3,891,995  | 3,692,738  | 3,394,644, 1.7 s |
| `quotes`, five minutes         | 16,580,397             | 12,754,187 | 11,929,674 | 11,087,257, 10 s |
| `under_orders`, five minutes   | 2,841,362              | 2,084,664  | 2,021,717  |                  |
| `book_changes`, an hour in one | 60,749,478             | 38,301,118 | 36,373,756 | 32,827,565       |
| The same hour in twelve files  | 70,730,265             |            |            |                  |

A bloom filter says that a file lacks a market. The dictionary of the sorted column says so too: for a market that is
not in a file, ClickHouse read 180 KB without the filter and 135 KB with it, in three requests either way. Level 19 takes
eight times the processor time for 8 percent, and the loader would fall behind on a busy evening.

## Eleven questions

`ask/ask.test.mjs` runs every one of them as `author` on made-up rows, so a question that stops
working fails a check. A new question goes under a heading of the same form.

### 1. Which tables are there, and which columns does each have?

```sql
SELECT table, name, type
FROM system.columns
WHERE database = 'lake' AND NOT match(table, '_(fast|older)$')
ORDER BY table, position
```

### 2. How new is the newest row?

```sql
SELECT
    fromUnixTimestamp64Nano(max(recv_ns), 'UTC') AS newest,
    dateDiff('minute', newest, now('UTC')) AS minutes_old
FROM lake.trades_heard
WHERE node != 'rest'
```

### 3. What traded most on a day?

`--param_day=2026-12-31`

```sql
SELECT
    splitByChar('-', ticker)[1] AS series,
    uniqExact(ticker) AS markets,
    count() AS trades,
    sum(contracts_of_trade) AS contracts
FROM
(
    SELECT ticker, any(qty) AS contracts_of_trade
    FROM lake.trades_heard
    WHERE trade_id != ''
        AND ts_ms >= toUnixTimestamp64Milli(toDateTime64({day:Date}, 3, 'UTC'))
        AND ts_ms < toUnixTimestamp64Milli(toDateTime64({day:Date} + 1, 3, 'UTC'))
    GROUP BY ticker, trade_id, ts_ms
)
GROUP BY series
ORDER BY contracts DESC
LIMIT 20
```

### 4. What did one market trade at, trade by trade?

`--param_ticker=<a market's ticker>`

```sql
SELECT
    fromUnixTimestamp64Milli(ts_ms, 'UTC') AS at,
    yes_price,
    qty,
    taker_side
FROM lake.trades
WHERE ticker = {ticker:String} AND trade_id != ''
ORDER BY ts_ms, recv_ns, trade_id
```

### 5. How fast did buyers of YES and of NO come, minute by minute?

`--param_ticker=<a market's ticker>`

```sql
SELECT
    toStartOfMinute(fromUnixTimestamp64Milli(ts_ms, 'UTC')) AS minute,
    count() AS trades,
    sumIf(qty, taker_side = 'yes') AS yes_bought,
    sumIf(qty, taker_side = 'no') AS no_bought
FROM lake.trades
WHERE ticker = {ticker:String} AND trade_id != ''
GROUP BY minute
ORDER BY minute
```

### 6. How much waited at the bid and at the ask of a market?

Held. `--param_ticker=<a market's ticker> --param_day=2026-12-01`

```sql
SELECT
    fromUnixTimestamp64Nano(recv_ns, 'UTC') AS at,
    bid,
    ask,
    ask - bid AS spread,
    bid_size,
    ask_size
FROM lake.quotes
WHERE ticker = {ticker:String} AND toDate(fromUnixTimestamp64Nano(recv_ns), 'UTC') = {day:Date}
ORDER BY recv_ns
```

### 7. What was the whole book of a market at a moment?

Held. The last full book at or before the moment: `yes` and `no` are lists of price and size, and
`no` levels carry YES prices. Changes after it are in `book_changes`.
`--param_ticker=<a market's ticker> --param_at='2026-12-01 14:30:00'`

```sql
SELECT
    fromUnixTimestamp64Nano(recv_ns, 'UTC') AS at,
    yes,
    no
FROM lake.book_full
WHERE ticker = {ticker:String} AND recv_ns <= toUnixTimestamp64Nano({at:DateTime64(9, 'UTC')})
ORDER BY recv_ns DESC
LIMIT 1
```

### 8. When did a market open and close, and how did it end?

`--param_ticker=<a market's ticker>`

```sql
SELECT
    fromUnixTimestamp64Nano(recv_ns, 'UTC') AS at,
    event_type,
    open_ts,
    close_ts,
    result,
    settlement_value
FROM lake.life
WHERE ticker = {ticker:String}
ORDER BY recv_ns
```

### 9. What was the price behind a contract, second by second?

The index that Kalshi relays. `--param_index=<an index's id> --param_day=2026-12-31`

```sql
SELECT
    fromUnixTimestamp64Nano(recv_ns, 'UTC') AS at,
    value,
    avg_60s
FROM lake.index_1s
WHERE index_id = {index:String} AND toDate(fromUnixTimestamp64Nano(recv_ns), 'UTC') = {day:Date}
ORDER BY recv_ns
```

### 10. Where did a recorder miss something on a day?

Held. A book counts only from its next full book after `gap` or `connected`.
`--param_day=2026-12-01`

```sql
SELECT
    fromUnixTimestamp64Nano(recv_ns, 'UTC') AS at,
    node,
    stream,
    event
FROM lake.notes
WHERE event IN ('gap', 'disconnected', 'connected')
    AND toDate(fromUnixTimestamp64Nano(recv_ns), 'UTC') = {day:Date}
ORDER BY recv_ns
```

### 11. How much waited before our own orders when they went out?

Held. Every order of our bots for a market, with the best prices and the size at its price at that moment: the
last full book, and every change after it. A change with our own order in it comes later, so it is not counted.
`--param_ticker=<a market's ticker> --param_day=2026-12-31`

```sql
SELECT
    fromUnixTimestamp64Nano(ours.recv_ns, 'UTC') AS at,
    ours.bot,
    ours.client_id,
    ours.book_side,
    ours.price,
    ours.qty,
    ours.bid,
    ours.ask,
    arraySum(level -> if(level.1 = ours.price, level.2, 0), if(ours.book_side = 'bid', full.yes, full.no))
        + ifNull(sum(changes.delta), 0) AS waited,
    (ours.recv_ns - full.recv_ns) / 1e9 AS full_book_age_s
FROM (SELECT * FROM lake.bot_log
    WHERE ticker = {ticker:String} AND toDate(fromUnixTimestamp64Nano(recv_ns), 'UTC') = {day:Date}
        AND type = 'signal_log' AND kind = 'signal' AND client_id IS NOT NULL) AS ours
ASOF INNER JOIN (SELECT ticker, recv_ns, yes, no FROM lake.book_full WHERE ticker = {ticker:String}) AS full
    ON full.ticker = ours.ticker AND full.recv_ns <= ours.recv_ns
LEFT JOIN (SELECT ticker, recv_ns, side, price, delta FROM lake.book_changes WHERE ticker = {ticker:String}) AS changes
    ON changes.ticker = ours.ticker AND changes.price = ours.price
        AND changes.side = if(ours.book_side = 'bid', 'yes', 'no')
        AND changes.recv_ns > full.recv_ns AND changes.recv_ns <= ours.recv_ns
GROUP BY ALL
ORDER BY at
```

What an order filled is the row of `bot_log` with `kind = 'fill'` and the same `bot` and `client_id`, and `signal` is the
`seq` of its decision. A turn without an order has `type = 'turn'` and why in `status`.
