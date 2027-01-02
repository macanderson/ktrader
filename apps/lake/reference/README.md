# reference: what Kalshi tells only over REST

A Go process that asks Kalshi's public REST API for every series, event, market and
milestone with all fields, and for the live data of games in play, and stores each object
unchanged. Then `../sql/ref_*.sql` turns the lines into the tables `ref_*`: the loader runs them. It needs no key, places no
order and holds no market logic. `main.go` maps the files. A module of its own, so that it
builds without the rest of `apps/lake`.

The tape (`apps/tape`) has every frame of the sockets. Titles, rules, strikes, fees,
settlement sources and results are in no frame: they are here.

## What is asked

| Stream       | `type` of a line | Asked whole                                                                                                           | Asked every round, for what is newer                                                                            |
| ------------ | ---------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `series`     | `series`         | `GET /series`, with `product_metadata` and volume                                                                     | `min_updated_ts`                                                                                                |
| `events`     | `event`          | `GET /events`, `GET /events/multivariate` (combos)                                                                    | `min_updated_ts`. Combo events have no such parameter: the next whole pass finds a new one                      |
| `markets`    | `market`         | `GET /markets` twice, `mve_filter=exclude` and `only` (combos), and once `GET /historical/markets` (Kalshi's archive) | `min_updated_ts`, `min_created_ts`, `min_settled_ts`. Of combos the last two, in rounds of their own            |
| `milestones` | `milestone`      | `GET /milestones`                                                                                                     | `min_updated_ts`                                                                                                |
| `live`       | `live_data`      |                                                                                                                       | `GET /live_data/batch` for each milestone in play, 100 at once. Written only when it differs from the last time |

`lists.go` holds this table as code, with the page size of each list. A whole list is asked
once, and again every `REFERENCE_WHOLE_DAYS`: it catches what a list of changes did not
name. The archive is asked once, a market in it does not change.

Combos have rounds of their own (`comboLists`), because Kalshi makes up to 1.4 million an
hour, and 4,000 other markets. In one round with the others they held up every result and
strike for more than seven hours.
Another change of a combo, such as a new closing time, comes with the next whole list. The
tape has it at once.

A milestone is in play from 5 minutes before its `start_date`. It is asked for every
`REFERENCE_LIVE_SECONDS` during its first 6 hours and for as long as its data changed in
the last 10 minutes, then every 5 minutes, until 2 hours after its `end_date` (48 hours
after its start when it has none). `live.go` holds these numbers.

A market that a trade names and no list gave is asked for by name: `reference cover` reads
tickers from its input, one a line, and hands them to the recorder on this machine, which
asks `GET /markets?tickers=` and then `GET /historical/markets?tickers=`. It prints the
tickers that Kalshi knows in neither, and ends with 1 when there is one.

## Format

`rest/v1/date=<UTC>/hour=<UTC>/stream=<s>/<ns>.tsv.zst`, a new file every five minutes of a
stream that got lines. One line is `<receive time in ns>\t<JSON>`, as on the tape.

- A line of Kalshi's is `{"type":<kind>,"from":<path>,"sent_ms":<ms>,"msg":<object>}`.
  `msg` is one object of the answer, byte for byte. Only a line break between its tokens is
  taken out. `from` is the path that gave it, `sent_ms` the `Date` header of the answer.
- A line of live data has `"event_tickers":[<event>, ...]` before `msg`: the events of its milestone, as the
  milestone last had them. Kalshi names none in live data, and the lake has to know whose row it is ("Kept shut").
- Lines with `"type":"tape"` are the recorder's own. `page` stands after the objects of each
  answer, with `list`, `path`, `query`, `rows` and `more`: it shows that a list was asked, also
  when nothing came. `failed` says why a list stopped, `refused` names what Kalshi turned
  down when asked for by name, `unknown` counts tickers that Kalshi does not know.
- `unlisted` keeps what an answer held beside its list and its cursor, in `fields`, each
  value as sent: a field that Kalshi adds to an answer, or one that nobody asked for. It
  stands before the `page` note of that answer. Live data gets one only when it differs from
  the last one. `/health` names such fields in `unlisted`, and the log says each name once.
  What they hold is sealed ("Kept shut").
- All lines of one answer have the same receive time.
- `.cut.tsv.zst` was left by a crash, or by a write that the disk did not take. It reads to the
  last answer on the disk, then the decoder reports an unexpected end. After such a write the
  answer is asked for again and goes into a new file.
- The same object comes more than once: from a whole list and a list of changes, after a
  start that goes on with a page it had already written, and with every new version. No
  answer is ever missing between two that are there: a page is on the disk before
  `state.json` names the next one.

## Tables

One file `../sql/<table>.sql` for each table: a `SELECT` over
`raw_lines (src_key String, src_line UInt32, node String, line String)`, the lines of the
files as `LineAsString`. Empty lines are skipped, as the tape's files need it.

| Table            | Of lines with `type` | Sorted by               |
| ---------------- | -------------------- | ----------------------- |
| `ref_series`     | `series`             | `ticker, recv_ns`       |
| `ref_events`     | `event`              | `event_ticker, recv_ns` |
| `ref_markets`    | `market`             | `ticker, recv_ns`       |
| `ref_milestones` | `milestone`          | `id, recv_ns`           |
| `ref_live`       | `live_data`          | `milestone_id, recv_ns` |
| `notes`          | every other          | `stream, recv_ns`       |

- A row is one line: the object as one answer gave it at `recv_ns`. It is not one version.
  The same version comes in several rows: about three times from the lists of changes, which
  reach 2 minutes back and run every minute, from several lists (`markets-changed`,
  `markets-new`, `markets-settled`, `combos-new`, `combos-settled`), and again with every whole pass. `ref_live` repeats
  only after a start. So never count rows: versions of a market are `uniqExact(ticker, body)`, and
  the newest one is `argMax(<column>, recv_ns)` by `ticker`. Repeats are kept because every
  way to drop them can lose a change: an object that goes back to an earlier state has the
  same body twice, and the loader may take files in any order.
- Beside the columns that every table of the lake has, each field that Kalshi documents has
  a column of its own name: text as `String`, times as `DateTime64(6, 'UTC')`, `*_dollars`
  and `*_fp` as `Decimal(18, 6)`, whole numbers as `Int64`, JSON numbers as `Float64`, lists
  of texts as `Array(String)`, every other list or object as its JSON text. What is missing
  or `null` is `NULL`, or empty for a text.
- `ts_ms` is `updated_time` of a market and `last_updated_ts` of the others, 0 for live data.
- `via` is `from` of the line. `series` of `ref_markets` is the ticker up to its first `-`.
- `body` is the object byte for byte. `extra` is a JSON object of the fields without a
  column, written anew by ClickHouse (`2.50` becomes `2.5`). `{}` when Kalshi sent nothing new.
  In `ref_live` it has `event_tickers` of the line too, and nothing else when Kalshi sent nothing new.
- `../sql/ref_notes.sql` makes rows of the lake's table `notes` out of every line that is left. The
  events that `ref_open_note` names (`../sql/ref_frames.sql`) are open, every other row goes to the
  sealed `notes`. So each non-empty line is one row of one of these tables. Never run
  `../sql/notes.sql` over these files: it knows none of their types and sends every market to
  `notes`.

`sql/missing_ref_markets.sql` names the tickers of one day's trades without a row in
`ref_markets`. It names no database: sealed rows lie in one of their own, so ask there too
(`--database`). The work is done for a day when it gives no row:

```bash
lake ask "$(cat sql/missing_ref_markets.sql)" --param_day=2026-12-31 --format TSV \
  --purpose "all-data S5: tickers of one day without a row in ref_markets" | reference cover
```

## Kept shut

The files hold results, last prices and volumes of the Bitcoin markets that are held back
for the sealed-weeks test, the 15-minute and 5-minute ones among them, and no seal stops a
reader of the raw files. The list of what is sealed is the lake's, not this folder's. The
loader sends to `v1-sealed/`:

- rows of a sealed market that were received from the list's moment on, or whose `ts_ms` lies there
  (`../sources.go`, `../seal.go`): by `series` of `ref_markets`, by `series_ticker` and `event_ticker`
  of `ref_events` and by `ticker` of `ref_series` (its `volume_fp` adds up sealed days). So the last
  row of a market that closed before that moment is shut too when Kalshi named it again later;
- a row of any `ref_*` whose `body` names a sealed series in another place. A combo does, in
  `mve_selected_legs`, and `yes_settlement_value_dollars` of a leg is that market's result;
- a row of `ref_milestones` with anything in `extra`, and a row of `ref_live` with anything there but the events
  of its milestone: a field that nobody knows can name a market in a form that no search finds. Give the field a
  column and the rows open. A row of `ref_live` without events is shut, so all that were recorded before the
  recorder wrote them;
- every row of `../sql/ref_notes.sql` that `ref_open_note` does not name, whatever it holds. What stood beside a list (`unlisted`)
  may be markets with their results, and no column says so. Only `loader` reads it.

This program logs counts and names of fields, and never an object.

## Settings

| Name                             | Default  | Meaning                                                                                                      |
| -------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------ |
| `REFERENCE_BUCKET`, `AWS_REGION` | required | Where files go, below `rest/v1/`                                                                             |
| `REFERENCE_DIR`                  | required | Folder for files until the bucket has them, and for `state.json`. Made at the first start when it is missing |
| `REFERENCE_SPACING_MS`           | 700      | The least wait between two requests, all lists together                                                      |
| `REFERENCE_ROUND_SECONDS`        | 60       | The wait between two rounds of the lists of changes                                                          |
| `REFERENCE_WHOLE_DAYS`           | 7        | After this many days a whole list is asked again. 0: only once                                               |
| `REFERENCE_LIVE_SECONDS`         | 10       | How often a game in play is asked for. 0: no live data                                                       |
| `REFERENCE_HEALTH_PORT`          | 8789     | `GET 127.0.0.1:<port>/health`, and where `reference cover` hands over                                        |

Wrong settings end the process with code 78. `/health` answers 503 with the reason in
`problems` when for 30 minutes no round of changes has ended (6 hours for the combos), a file has waited for the
bucket, a whole list or the list of games in play (`milestones-near`, asked once after each
start) has failed every try, or Kalshi has given one request no answer of 200. It answers 503
at once while a file with lines in it cannot be renamed for the bucket.
The machine's role needs `s3:PutObject` below `rest/v1/` of the bucket and nothing else.

## Limits it lives with

- No key. Kalshi counts requests without one against the address of the machine, in a
  bucket of tokens of its own, so the bot's budget is not touched. Kalshi's documentation
  names no numbers for it. Seen on 31 December 2026 and 1 January 2027: 600 tokens that fill at
  200 a second, and a page of a list costs 100 of them (`GET /events/multivariate`: 10). So a
  page every 500 ms is all that the bucket gives, and the default of 700 ms leaves 1.4 times
  that, not more.
- Most answers of 200 say nothing of the bucket: what a shared cache may keep carries no
  `X-RateLimit-*` header, and that is most market data. `GET /events` names its cost alone, a
  429 names all. The next request waits until the bucket has the cost of the last one back,
  by the numbers that an answer named last, and by the ones above until one did. So a
  `REFERENCE_SPACING_MS` below 500 makes lists of markets no faster.
- When an answer says that under a quarter of the bucket is left, the next
  request waits until half is back. After a 429 it waits as long as `Retry-After` says, else
  1 second, doubling to a minute, and asks again for ever: a pass that gives up has a hole.
  Any other refusal ends the list for this round.
- A whole list, or the list of games in play, starts at its first page again when Kalshi refused
  a page, so the pages before it come twice. It is tried again after a minute, then after twice as long
  each time, up to 6 hours, and `/health` turns bad after 30 minutes of that.
- Run one on a machine that shares its address with no other reader of Kalshi's REST API.
- The first whole pass takes hours: Kalshi had 7.7 million open markets on 31 December 2026,
  nearly all of them combos, 1,000 to a page, and its archive on top.
- Kalshi's lists come from a cache and lag by seconds. A list of changes reaches 2 minutes
  further back than the round before, so a late change is asked for twice, not missed.
- A cursor that Kalshi cannot read gives the first page again without an error. That costs
  rows twice. A cursor that comes back unchanged ends the pass, and the next one starts anew.
- Without `state.json` a start asks for everything again. Nothing is lost.
- A market whose only change is its result may be named by no list of changes: Kalshi's
  `min_updated_ts` "tracks non-trading changes only". `min_settled_ts` is asked for that.
- Not recorded: live data by event (`GET /live_data/event/...`), play by play
  (`GET /live_data/.../game_stats`), candlesticks, scheduled fee changes, and the list of
  perpetual futures (`GET /margin/markets`).
- Recordings are Kalshi's data. They never go into this repository or to a customer.

## Tests

```bash
env -i HOME="$HOME" PATH="$PATH" CI=1 go test -race ./...
```

Every object in `madeup_test.go` and in the tests is made up. `sql_test.go` runs
`../sql/ref_*.sql` and `sql/` in ClickHouse: the program `clickhouse` in `PATH`, or its path in `CLICKHOUSE`. With
`CI` set a missing ClickHouse fails the tests, without it they are skipped with a note.
