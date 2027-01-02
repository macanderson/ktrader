# lake/sql: raw lines into rows

One `SELECT` for each table that a recorder's files fill. What follows is about the tape (`apps/tape`), unless a
source is named. ClickHouse runs them:
the version in `clickhouse-version.txt`. The loader (`apps/lake`) is the only caller.

Prove it: `node --test "apps/lake/sql/*.test.mjs"`, with `clickhouse` on the path or named in
`CLICKHOUSE`. `convert.test.mjs` sends every made-up frame of `../testdata` through the SQL and
builds the frame again from its row. `every-field.test.mjs` makes frames of its own: each field
of each table broken once, each type in each stream, and odd numbers.

## How to run it

1. Make `raw_lines (src_key String, src_line UInt32, node String, line String)`, a view
   or a table, from one raw file or from many. `src_key` is the file's key in the bucket,
   with its `stream=<s>` part. `src_line` counts from 1, empty lines included.

   ```sql
   CREATE VIEW raw_lines AS
   SELECT '<key>' AS src_key, toUInt32(_row_number + 1) AS src_line, '<node>' AS node, line
   FROM s3('<url of the file>', 'LineAsString')
   ```

   Not for a `.cut.tsv.zst`, the file that a crash left: its zstd stream has no end, and
   ClickHouse refuses it (`ZSTD stream is truncated`, code 561). A `SELECT` then gives no row,
   and an `INSERT` of a long file fails after it has already written a part of the rows. No
   setting was found that changes this. The loader has to:
   - decompress such a file by itself and keep what comes before the error. Go's
     `klauspost/compress/zstd`, which wrote it, gives all text up to the last sync and then
     `io.ErrUnexpectedEOF`. For this file name that error is the normal end, for a
     `.tsv.zst` it is a broken file;
   - give ClickHouse the text as a plain file (`.tsv`), with `src_key` still the key of the
     `.cut.tsv.zst`, and `src_line` counted in that text;
   - compare its rows with the non-empty lines of that text. The last line is often only a
     part of a frame. It is a row of `notes`, `lake: unreadable`, like any other such line.

2. Run `frames.sql`. It makes the functions `lake_*` and the view `frames`.
3. `INSERT INTO ... SELECT * FROM (<text of <table>.sql>)` for each table that the stream
   feeds. A file ends without `;` so that it can stand in brackets.

| Stream                              | Tables                                        |
| ----------------------------------- | --------------------------------------------- |
| `books-*`                           | `book_changes`, `book_full`, `notes`          |
| `trades`                            | `trades`, `notes`                             |
| `ticker`                            | `quotes`, `notes`                             |
| `life`, `life-combos`, `life-cover` | `life`, `notes`                               |
| `index`                             | `index_1s`, `notes`                           |
| `index-5hz`                         | `index_5hz`, `notes`                          |
| `perps-books`                       | `perp_changes`, `perp_full`, `notes`          |
| `perps`                             | `perp_trades`, `perp_quotes`, `life`, `notes` |
| any other                           | `notes`                                       |

Kraken, Bitstamp and Polymarket have frames files of their own: `frames.sql` gives them
its functions and no rows. `under_frames.sql` has their contract, where it differs: one
line can be many rows.

| Stream                                             | Run first                                           | Tables                                                                                                                                                     |
| -------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kraken-*`, `bitstamp-*`, `coinbase-*` (`live/v1`) | `frames.sql`, `under_frames.sql`                    | `under_book`, `under_orders`, `under_trades`, `under_notes` into `notes`                                                                                   |
| Polymarket's (`poly/v1`)                           | `frames.sql`, `under_frames.sql`, `poly_frames.sql` | `poly_book_changes`, `poly_book_full`, `poly_trades`, `poly_quotes`, `poly_life`, `poly_markets`, `match` (stream `poly-match`), `poly_notes` into `notes` |

`poly_both.sql` makes the view `both` and belongs to no stream: run it once.

The files over REST (`rest/v1`) have two writers. `apps/lake/reference` and `apps/lake/past` say what
their lines hold, and test these files. Never run `notes.sql` over them: it would put every market into `notes`.

| Stream                                              | Run first                       | Tables                                                                                                          |
| --------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `series`, `events`, `markets`, `milestones`, `live` | `ref_frames.sql`                | `ref_series`, `ref_events`, `ref_markets`, `ref_milestones`, `ref_live`, one a stream, `ref_notes` into `notes` |
| `past-trades`, `past-candles`                       | `frames.sql`, `past_frames.sql` | `past_trades` into `trades`, `past_candles` into `candles_1m`, `past_notes` into `notes`                        |

What our own bots wrote down (`lake/v1`) is made by the job `bot-records`: `packages/live/src/jobs/bot-records.ts`. Run
`frames.sql` and `bot_frames.sql` first, then `bot_log.sql` into `bot_log` and `bot_notes.sql` into `notes`.

`../sources.go` has the same as code, and its tests fail when a file here belongs to no source.

**Every non-empty line of the tape is one row of one table.** `goes_to` in `frames.sql` decides, by
the stream and then by the type, and `notes` takes what no other table does. So lines
minus empty ones equals the rows of the stream's tables together, for any file. In the other
sources a line can give several rows, and each line still has at least one: the loader counts
lines, `distinct (src_key, src_line)`, and that no row is there twice (`count` in `../load.go`).

## What a row holds

- The common columns: `recv_ns`, `node`, `src_key`, `src_line`, `ts_ms`, `sent_ms`,
  `extra`. `ts_ms` and `sent_ms` are 0 when the frame has no `ts_ms` or no
  `sending_ts_ms`. A full book never has a `ts_ms`: order by `recv_ns`.
- A column holds a field only when it gives the field back exactly. Otherwise the column
  is NULL and the field is whole in `extra`. Three kinds of column are never NULL and say
  "nothing" otherwise: `''` in `ticker`, `trade_id` and `index_id`, `[]` in a side of a
  book, 0 in the two times.
- `extra` is a JSON object: the fields of `msg` that no column holds by their names, and
  the fields around `msg` under `_frame`. `{}` when there are none.
- `life`, `index_1s`, `index_5hz` and `notes` have `body`: the message byte for byte.
  Their columns are for asking. Their `extra` holds only what raises the alarm: a field
  that is new, and a field that its column cannot hold. A field that Kalshi documents and
  that has no column is in `body` alone.
- The numbers of the two index tables (`value`, `avg_60s`, `avg_60s_15min`) are the one
  place where a column need not give the text back: an index comes with as many decimals
  as its source likes. The column holds the number when it is equal to the text's, with
  at most eight decimals, and is NULL otherwise. It is never a cut or rounded number.
- Prices and sizes are `Decimal`, never a float. The one float is `funding_rate`, which
  is a double at Kalshi. A rate that no double gives back, such as an integer past 2^53,
  is NULL there and whole in `extra`.

## The alarm

`lake_unknown('<table>', extra)` gives the names in `extra` that nobody expects there.
Not empty means: Kalshi added a field, or sends one in a form that its column cannot
hold. Count them for each file. This holds for every table but `notes`, the ones with
`body` included. A row of `notes` with `event = 'lake: unknown type'` is a new message
type, `'lake: unreadable'` a line that is no frame, and `'lake: inexact number'` a frame
with a number that its row could not give back (see "Traps"). Nothing is lost in any of
these cases. Somebody has to look, add the column or the type, and convert again.

Add a field: give it a column in its `.sql` file and name the column in the `map` of
`lake_extra` there, or name the field in `lake_unknown` when it stays in `extra` (in
`in_body` of `life.sql` when it stays in `body`). The test fails until `BACK` and
`COLUMNS` in `testing.mjs` say the same, and `FULL` in `every-field.test.mjs` has the field.

## Traps

- `clickhouse local` keeps views and functions between runs in
  `~/.local/share/clickhouse-local` unless it gets `--path`. Two programs then share one
  `raw_lines`. Give each run a path of its own.
- Kalshi's field forms are taken from its documents (`docs.kalshi.com/asyncapi.yaml`,
  `/perps_asyncapi.yaml`), not from recorded files. Where they differ, the field is in
  `extra` and `lake_unknown` names it, in every table but `notes`. Run it over the first
  real hour before anything else.
- `JSONExtractKeysAndValuesRaw` writes values anew: `1.50` comes back as `1.5`. So the
  values in `extra` are equal to the frame's and not always the same text. `body` is.
- It also reads a JSON number as Int64, UInt64 or a double. A number with more digits
  than a double holds, one below the smallest double, an integer past 64 bits and a zero
  with a minus would come back as another value, and a whole number past 64 bits that is
  written with an exponent (`1e20`) as a text. A frame with such a number, outside its
  texts, goes to `notes` as `lake: inexact number` when its table has no `body`
  (`frames.sql`, part 4), and so does such a trade or candle over REST (`past_frames.sql`). Kalshi sends prices and sizes as text, so none is expected.
- `lake_float` and the number check use `JSONExtractFloat`, which rounds correctly
  whatever `precise_float_parsing` says. The test runs with that setting off.
- A line with a name twice in one object, or with a field `_frame` in `msg`, goes to
  `notes` as `lake: unreadable`: no row could give it back.
