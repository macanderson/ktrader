# past: every trade and one-minute candle that Kalshi still gives

A Go process that walks through Kalshi's public REST API, oldest first: every trade of every
market, hour by hour, and behind it the one-minute candles of each market that traded or
that the day's list names, day by day. It stores each object unchanged below `rest/v1/`, and `../sql/past_*.sql` turns the lines into rows of
`trades` and `candles_1m`. It needs no key, places no order and holds no market logic.
`walk.go` maps the files. A module of its own, so that it builds without the rest of `apps/lake`.

It runs on a machine of its own, `terraform/live/past`, which says which days are fetched in which order.

The tape (`apps/tape`) has every trade from 30 December 2026 on. This is what came before.
Order books of the past are not here: Kalshi does not publish them.

Prove it: `go test ./...` in this folder, with `clickhouse` in PATH or named in `CLICKHOUSE`
(the version that `../sql/clickhouse-version.txt` names). `pnpm lake-past` fetches it. Without it the
tests of the SQL are skipped, and with `CI` set they fail instead.

## What is asked

| For                     | Request                                                                                               | Costs     |
| ----------------------- | ----------------------------------------------------------------------------------------------------- | --------- |
| The first day           | `GET /historical/trades?max_ts=<midnight>&limit=1`, about eleven times, by halves                     | 10        |
| Where the archive ends  | `GET /historical/cutoff`, again every ten minutes                                                     | 10        |
| An hour of trades       | `GET /historical/trades` or `GET /markets/trades` with `min_ts`, `max_ts`, `limit=1000`, page by page | 10 a page |
| A day of candles, young | `GET /markets/candlesticks`, 6 markets at once                                                        | 50        |
| A day of candles, old   | `GET /historical/markets/{ticker}/candlesticks`, one market                                           | 50        |

- **Trades.** An hour before Kalshi's cutoff is in the archive, one after it on the live
  endpoint. Within seven days of the cutoff both are asked and a trade counts once, by
  `trade_id`: Kalshi copies before it deletes and moves the cutoff without notice.
- **The edges of an hour.** An hour is asked with `min_ts` 12:00:00 and `max_ts` 13:00:00, and
  every trade that comes is kept in the hour's file. Kalshi's documents say of the two only that
  they are seconds, "at or after" and "at or before", and not which time of a trade they are
  compared with. Seen on 1 January 2027 on both endpoints, in the 514 trades of six requests: it is
  `created_time` with its fraction. Asked up to second 1, trades came until 0.98 and none
  after 1.00, and asked from second 1 on they began at 1.00. So a trade on 13:00:00 sharp comes
  for two hours and stands in both files. What was seen is no promise, and the walk does not
  need it: a trade that Kalshi files under another time than its `created_time` comes for one
  hour only, and is kept there too.
- **Count a `trade_id` once.** That follows from the line above, for the files and for `trades`.
  The hour's note counts the trades outside [12:00, 13:00) by `created_time`: `edge` by less
  than a second, `outside` by more. Their rows have the right time, since `ts_ms` is made from
  `created_time`. `outside` was not seen from Kalshi.
- **Candles.** For each UTC day that is at most `PAST_CANDLE_DAYS` old, once its 24 hours of
  trades are stored: the markets with a trade on that day by its `created_time`, and the
  markets of the day's list when the store has one ("The list of a day's markets"). Nothing in a
  trade says whether its market is archived. A day up to 40 days old asks the batch first and
  the archive for what the batch lacked; an older day the other way round. The batch was seen
  to reach back 45 to 57 days (`research/README.md`). A market without a candle in either is
  named in the day's note. A day is asked with one minute more at its end: Kalshi gives the
  candle that ends at `start_ts`, and does not say whether it gives the one at `end_ts`.
  Markets whose ticker begins as `PAST_CANDLE_LEAVE_OUT` says are not asked.
- **What a request costs.** The table has what was seen. A batch of candles with one market
  cost 50 on 31 December 2026, and whether one with six costs more was not seen.
- **The pace.** One request at a time, never more than `PAST_TOKENS` a second, with a bucket
  of one second. When an answer names its cost in `X-RateLimit-Cost`, that number counts from
  then on. A refusal (429) is asked again after `Retry-After`, or after the seconds of
  `X-RateLimit-Reset`, which is when the address has all its tokens again. Without both, and
  after an error of Kalshi's (5xx) or a broken line, the wait doubles from 1 second to a
  minute, for as long as it takes. Any other answer stops the walk with its status, and
  systemd starts it again.
- Kalshi's allowance belongs to the address, also for requests without a key: 600 tokens and
  200 more a second, seen in `X-RateLimit-Limit` on 31 December 2026. Everything else on the
  address spends the same tokens.

## How long candles take

An old market costs a request of 50 tokens for each day on which it traded, so 180 tokens a second are 3.6 markets a
second. Counted on 2 January 2027 from `GET /historical/trades`, two days whole and the others from one minute in
twenty, times 2.8 (what the two whole days gave):

| Day               | Markets with a trade | Of those no combos (`KXMVE`) | Hours for these |
| ----------------- | -------------------- | ---------------------------- | --------------- |
| 10 December 2025  |                      | about 8,000                  | 0.6             |
| 10 March, whole   | 119,627              | 17,607                       | 1.4             |
| 16 June           |                      | about 25,000                 | 1.9             |
| 12 August         |                      | about 32,000                 | 2.5             |
| 25 October, whole | 2,228,516            | 61,517                       | 4.7             |
| 11 November       |                      | about 48,000                 | 3.7             |

- Twelve such days, one a month, have 28,000 on average: **about five weeks for the 371 days** from December 2025 on.
- With combos 25 October alone takes 172 hours. A combo had two trades on that day, and its price follows from its
  legs. So leave them out, and ask for the candles of single ones when a study needs them.
- A day is stored at once, when all its markets are asked. Until then the program renews the file `answered` in
  `PAST_DIR` once a minute while Kalshi answers.

## The list of a day's markets

`rest/v1/_lists/past-markets/date=<UTC>.txt`: one ticker a line, every market that was open at
some moment of that day and ever traded. It must not come from the stored trades. It comes from
`ref_markets`, which `apps/lake/reference` fills from Kalshi's lists of markets:

```bash
lake ask "$(cat sql/day_markets.sql)" --param_day=2026-11-03 | past markets 2026-11-03
```

- **Why.** Without it, candles are asked only for markets with a stored trade. A market whose
  trades are all missing is then in neither sum of the check, and the day passes. With the
  list its candles are asked too, and they show a volume that no stored trade explains.
- **Before the candles.** The walk reads the list when it asks the candles of the day. A day
  whose candles were asked without one says so in its note, and its check does not pass. Store
  the list and run the day again: "Settings" has the command for one month.
- **Whole.** Make it with the login that reads sealed rows, after `reference cover` has brought
  the markets that its lists lacked. A market with a stored trade that the list lacks fails the
  day: such a list may lack others.
- **What it costs.** A market on the list without a stored trade costs a request like any
  other. When it has a candle in the first place that is asked: a sixth of a batch, about 8
  tokens, for a young day, and 50 for an old one. A quiet market without a candle is asked in
  both places, whatever the age of the day: about 58 tokens, so at 100 tokens a second 1,000 of
  them take almost ten minutes. How many markets a day's list names was not measured: count
  them before a list is stored for the whole past.
- A list without a ticker is a list: it says that no market could trade.

## Format

`rest/v1/date=<UTC>/hour=<UTC>/stream=<s>/<start of the hour in ns>.tsv.zst`: one file for
each hour of `past-trades` and of `past-candles`. Date and hour are those of the trades and
candles inside, not of the download. One line is `<receive time in ns>\t<JSON>`, as on the
tape and as `apps/lake/reference` writes below `rest/v1/`.

- A trade is `{"type":"trade","from":<path>,"sent_ms":<ms>,"msg":<object>}`. `msg` is the
  object as Kalshi sent it, byte for byte, and stands last so that it can be cut out. `from`
  is the path that gave it, `sent_ms` the `Date` header of the answer.
- A candle is the same with `"type":"candle"` and `"ticker":<market>` before `msg`: Kalshi
  names the market beside the list, not in the candle. It stands in the hour in which its
  minute starts. `end_period_ts` is the end of the minute.
- The last line of every file is the walk's own: `{"type":"tape","event":"window",...}` with
  `stream`, `start`, `end`, `rows`. For trades also `pages`, `sources`, `cutoff`, `unreadable`
  (trades without a `trade_id` or a time, kept as they came), `edge` and `outside` (of `rows`,
  those of another hour, "What is asked"). For candles also `walk`, a name made by chance that
  the 24 files of one day share when one walk wrote them all. For the first hour of a day of candles
  also `markets` (with a stored trade, and asked) and `without_candles` (of those, with no candle
  anywhere), when the walk leaves some out `left_out` (how many with a stored trade) and
  `left_out_by` (the beginnings of their tickers), and when the day had a list `listed` (markets on
  it, without those left out) and `not_listed` (markets with a stored trade that it lacks).
- A file is whole or not there: it reaches the store only when its hour is done. An hour
  without a trade has a file with the note alone. So "the file is there" means "the hour was
  asked", and the same hour asked again replaces the file.
- `rest/v1/_state/past-<name>.json` remembers the walk: `trades_next` (the next hour),
  `candles_next` (the next day), `trades` and `candles` (lines so far), `updated`. It is
  written after the files of each step. Killed anywhere, a new start asks the last hour or day
  again and ends with the same files.

## Tables

The first three files lie in `../sql`, where the loader takes them from, and the others in `sql/`.
Run `../sql/past_frames.sql` first, over
`raw_lines (src_key String, src_line UInt32, node String, line String)` as `../sql/README.md`
describes it. Then each file is one `SELECT` without `;`, to stand in brackets.

| File               | Gives rows of                                                         | From lines                          |
| ------------------ | --------------------------------------------------------------------- | ----------------------------------- |
| `past_trades.sql`  | `trades`, columns and types of `apps/lake/sql/trades.sql`             | `trade` in `past-trades`            |
| `past_candles.sql` | `candles_1m`                                                          | `candle` in `past-candles`          |
| `past_notes.sql`   | `notes`                                                               | every other line of the two streams |
| `have_trades.sql`  | `trades`, from the Parquet files of `research/fetch/kalshi_trades.py` | a view `have`                       |
| `check_day.sql`    | one row: a day's trades against Kalshi's volume                       | `trades`, `candles_1m` and `notes`  |
| `day_markets.sql`  | the list of a day's markets, one ticker a row                         | the table `ref_markets`             |

- Every non-empty line is one row of one table.
- A column holds a field only when it gives the field back exactly: a price is text with four
  decimals, a count text with two. Otherwise the column is NULL and the field is whole in
  `extra`, with every field that has no column. `extra._frame.from` is the path.
- `created_time` of a trade is always in `extra`: `ts_ms` cuts it to milliseconds.
- `candles_1m` is not in the fixed contract of the all-data spec yet. Its columns beside the
  common ones: `ticker`, `end_ts`, `bid_` and `ask_` with `open`, `low`, `high`, `close`,
  `price_` with those four and `mean`, `previous`, then `volume`, `open_interest`.
  `../sql/past_candles.sql` has their order. `ts_ms` is the start of the minute.
- The tape has the same trades from 30 December 2026 on. Join by `trade_id`.

## The check

`past check <UTC day>` reads the 48 files of a day, and the trades in the files of the hour
before and the hour after when they are there. It compares, market by market, the contracts in
the trades with the volume in Kalshi's candles. The differences are added up, whichever way
they point. A trade counts on the day of its `created_time`, and once by market and `trade_id`.
One without a `trade_id` cannot be told from another, so each line of it counts. The day passes
when all of this holds, and ends with 1 otherwise:

- the differences are at most 0.1% of the volume. The markets that are apart are named;
- no hour lacks a file, and each file ends with its note;
- the candles were asked with the list of the day's markets, and every market with a stored
  trade is on it. Otherwise a market whose trades are all missing would not be seen;
- one walk wrote all 24 files of candles. A run that asks a day again replaces them one after
  another. When it ends in between, the list may not count for the files that are still old:
  run the day again;
- every trade has a time, and a count that is the same wherever the trade stands;
- every count and every volume is text with two decimals and no needless zero in front, from
  0.00 to 4611686018427.38, and every line is a trade, a candle or a note of the walk. The check
  says how many are not. They are in no sum.

Markets that the walk left out (`left_out_by` in the day's note) are not compared. The check prints how many they are
and their contracts, and `ok` says nothing of them. When only the list is missing, its last line says so.

`sql/check_day.sql` says the same from the tables, column for field. Tests hold the two together
for each case above. They differ where one sees what the other cannot, or reads less strictly:

- The tables have the tape's trades too. One that only the tape has counts in SQL and is missing
  in the files, and one without a `trade_id` counts in SQL for REST and again for the tape.
- A trade that Kalshi gave for an hour far from its own day is in SQL's sum for its day. The
  files of that day do not have it, so there the day is apart by it.
- SQL takes a `created_time` in any form that ClickHouse reads, the files only RFC 3339. In
  another form the trade has no time there, and the day does not pass.

The check keeps a key and the count of each trade of the day in memory: 640 MB for ten million
made-up trades. How many a real day has was not counted here.

A day older than `PAST_CANDLE_DAYS` has no candles and cannot be checked this way.

Kalshi's volume of a minute was the sum of `count_fp` of its trades, to the contract, in each
of the six busiest markets of one day of 2022 on 31 December 2026. Nothing wider was seen yet.

## What was there before

- `data/kalshi/trades` of `macanderson/ktrader-data`: trades of single Bitcoin series as
  Parquet with floating point. `sql/have_trades.sql` makes exact rows of them (`node = 'data'`)
  for the time until the walk has reached their days. Copy the files to the lake's bucket
  first. Where a trade is there from both, take `node = 'rest'`.
- Everything else under `data/` (quotes, ladders, the index, candles of three series) and the
  market bucket's Parquet of Kraken's trades have no SQL here. Kraken's history stays where
  `ktrader-data#230` keeps it: ClickHouse reads Parquet in place.

## Kept shut

The files hold the trades and candles of the Bitcoin markets that are held back for the
sealed-weeks test, the 15-minute and 5-minute ones from 6 December 2026 among them, and no
seal stops a reader of the raw files. The loader sends rows of a sealed market to
`v1-sealed/`: the list of what is sealed is the lake's, not this folder's. `have_trades.sql`
does not know it either, and files of `KXBTC15M` can hold such days: run it only through the
loader. This program logs counts and tickers and never a price, and so does the check.
No study may read those rows before the test has run (due 17 January 2027,
`notes/specs/SEALED-WEEKS-PLAN.md` in `macanderson/ktrader-data`).

## Settings

| Name                        | Default  | Meaning                                                                                                                                                                       |
| --------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PAST_BUCKET`, `AWS_REGION` | required | Where files go, below `rest/v1/`. Or `PAST_FOLDER`, a folder for a trial                                                                                                      |
| `PAST_DIR`                  | required | Folder for files until the store has them                                                                                                                                     |
| `PAST_NAME`                 | `all`    | Names the walk's document. Two walks with two names can run side by side                                                                                                      |
| `PAST_FROM`, `PAST_TO`      | none     | UTC days like `2026-11-01`. Without `PAST_FROM`: the oldest day with a trade. Without `PAST_TO`: for ever. They count only for a walk that has no document yet                |
| `PAST_TOKENS`               | 100      | Kalshi's tokens a second, of the 200 that the address has                                                                                                                     |
| `PAST_CANDLE_DAYS`          | 730      | Candles for days that are at most this old. 0: no candles                                                                                                                     |
| `PAST_ONLY_CANDLES`         | `no`     | `yes`: other walks stored the trades of these days, so only candles are asked. Needs `PAST_FROM` and `PAST_TO`. An hour without its file of trades ends the run with an error |
| `PAST_CANDLE_LEAVE_OUT`     | none     | Beginnings of tickers, with commas between them, whose candles are not asked: `KXMVE` for combos                                                                              |
| `KALSHI_API_URL`            | Kalshi's | The host for reads                                                                                                                                                            |

`past run` goes on until it is stopped, or until `PAST_TO`. `past status` prints the walk's
document. `past ended` ends with 0 when the walk has reached `PAST_TO`, and with 1 otherwise. Wrong settings end the process with code 78, and systemd leaves it stopped.

`past markets <UTC day>` reads tickers from its input, one a line, and stores them as the list
of that day's markets.

One month for the check, beside the long walk: `past markets` for each of its days, then
`PAST_NAME=2026-11 PAST_FROM=2026-11-01 PAST_TO=2026-12-01 past run`, then `past check` for each day.

## Limits it lives with

- An hour is taken an hour after it ended, so the walk never asks for the running hour. A
  trade that Kalshi adds to an older hour later is missed, and the tape has the present anyway.
- A busy hour of late 2026 has several hundred thousand trades: several hundred pages, one
  file, and one `trade_id` of each in memory until the hour is done.
- Without a list of a day's markets, candles are asked only for markets with a trade on that
  day: a market that was quoted all day and never traded has no candle here, and the day's
  check does not pass. The long walk has no lists unless somebody stores them.
- The list is as good as `ref_markets`. A market that Kalshi's lists never named, with no
  stored trade either, is seen by nothing here.
- Recordings are Kalshi's data. They never go into this repository or to a customer.
