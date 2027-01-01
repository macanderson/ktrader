# The lake: every recorded row, asked in SQL

Everything that the recorders keep (`apps/tape`) becomes rows: Parquet in a bucket for good, and the
newest months on the fast disk of one ClickHouse server. This page is for whoever wants to ask it.

| Folder       | Holds                                                                             |
| ------------ | --------------------------------------------------------------------------------- |
| `sql/`       | Raw lines of the tape into rows: one `SELECT` a table, and what each column holds |
| `reference/` | Kalshi's series, events and markets over REST, and their tables `ref_*`           |
| `past/`      | Kalshi's trades and candles from before the tape                                  |
| `door/`      | The three logins, and which rows each may read                                    |
| `ask/`       | `lake ask`: a question from a cloud session to the server. How a row is sealed    |
| `testdata/`  | Made-up frames of every kind. No real data lies in this repository                |

The server, its bucket and its alarms: `terraform/live/lake/README.md`.

## Ask

```bash
apps/lake/ask/lake ask "SELECT count() FROM lake.trades" --purpose "issue 251: how many trades the lake holds"
```

- **The answer** comes on the output with tabs between the columns and their names in the first line.
  `--format <name>` takes any format of ClickHouse (`TSV` has no line of names, `JSONEachRow`,
  `PrettyCompact`), and `--parquet <file>` writes a Parquet file.
- **A value in the question**: write `{day:Date}` into the SQL and `--param_day=2026-12-31` after it.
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
  has it, and it is the clock of the hold. `sql/README.md` says what a column holds.
- **Open** to `author` whole: `trades`, `perp_trades`, `under_trades`, `poly_trades`, candles,
  `index_1s`, `index_5hz`, `life`, `poly_life`, `poly_markets`, `ref_*`, `match`, `loaded`.
  **Held**, so only old days: every other table, the books and `quotes` among them.
- **`trades` has one row a trade.** Both recorders hear every trade and both are loaded, so that a trade
  which one of them missed is there. The view joins their rows by `ticker` and `trade_id` and gives the
  one that was received first. A condition on `ticker` or `ts_ms` is applied before that join and is
  fast. Any other one, `recv_ns` too, is applied after it, over every trade the lake has: give a span of
  `ts_ms` as well. `trades_heard` has every recorder's row, with its `node`.
- Prices are YES prices in dollars and sizes are contracts, both as exact decimals. A series is the
  part of a ticker before its first `-`.
- A `ref_*` table has one row for each time an answer of Kalshi named the object: take the newest with
  `argMax(<column>, recv_ns)`, and never count versions with `count()` (`reference/README.md`).

## Ten questions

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
FROM lake.trades
```

### 3. What traded most on a day?

`--param_day=2026-12-31`

```sql
SELECT
    splitByChar('-', ticker)[1] AS series,
    uniqExact(ticker) AS markets,
    uniqExact(trade_id) AS trades,
    sum(qty) AS contracts
FROM lake.trades
WHERE toDate(fromUnixTimestamp64Nano(recv_ns), 'UTC') = {day:Date}
GROUP BY series
ORDER BY contracts DESC
LIMIT 20
```

### 4. What did one market trade at, trade by trade?

`--param_ticker=<a market's ticker>`

```sql
SELECT
    fromUnixTimestamp64Nano(recv_ns, 'UTC') AS at,
    yes_price,
    qty,
    taker_side
FROM lake.trades
WHERE ticker = {ticker:String}
ORDER BY recv_ns, trade_id
```

### 5. How fast did buyers of YES and of NO come, minute by minute?

`--param_ticker=<a market's ticker>`

```sql
SELECT
    toStartOfMinute(fromUnixTimestamp64Nano(recv_ns, 'UTC')) AS minute,
    count() AS trades,
    sumIf(qty, taker_side = 'yes') AS yes_bought,
    sumIf(qty, taker_side = 'no') AS no_bought
FROM lake.trades
WHERE ticker = {ticker:String}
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
