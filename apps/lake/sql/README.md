# lake/sql: raw lines of the tape into rows

One `SELECT` for each table that is filled from `apps/tape`'s files. ClickHouse runs them:
the version in `clickhouse-version.txt`. The loader (`apps/lake`) is the only caller.

Prove it: `node --test apps/lake/sql/convert.test.mjs`, with `clickhouse` on the path or
named in `CLICKHOUSE`. It sends every made-up frame of `../testdata` through the SQL and
builds the frame again from its row.

## How to run it

1. Make `raw_lines (src_key String, src_line UInt32, node String, line String)`, a view
   or a table, from one raw file or from many. `src_key` is the file's key in the bucket,
   with its `stream=<s>` part. `src_line` counts from 1, empty lines included.

   ```sql
   CREATE VIEW raw_lines AS
   SELECT '<key>' AS src_key, toUInt32(_row_number + 1) AS src_line, '<node>' AS node, line
   FROM s3('<url of the file>', 'LineAsString')
   ```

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

Kraken, Bitstamp and Polymarket have frames files of their own, and `frames.sql` is not
for them. `under_frames.sql` has their contract, where it differs: one line can be many rows.

| Stream                               | Run first                             | Tables                                                                                                                      |
| ------------------------------------ | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `kraken-*`, `bitstamp-*` (`live/v1`) | `under_frames.sql`                    | `under_book`, `under_orders`, `under_trades`, `under_notes` into `notes`                                                    |
| Polymarket's (`poly/v1`)             | `under_frames.sql`, `poly_frames.sql` | `poly_book_changes`, `poly_book_full`, `poly_trades`, `poly_quotes`, `poly_life`, `poly_markets`, `poly_notes` into `notes` |

`poly_both.sql` makes the view `both` and belongs to no stream: run it once.

**Every non-empty line is one row of one table.** `goes_to` in `frames.sql` decides, by
the stream and then by the type, and `notes` takes what no other table does. So lines
minus empty ones equals the rows of the stream's tables together, for any file.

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
  Their columns are for asking, and their `extra` names only fields that are new.
- Prices and sizes are `Decimal`, never a float. The one float is `funding_rate`, which
  is a double at Kalshi.

## The alarm

`lake_unknown('<table>', extra)` gives the names in `extra` that nobody expects there.
Not empty means: Kalshi added a field, or sends one in a form that its column cannot
hold. Count them for each file. A row of `notes` with `event = 'lake: unknown type'` is a
new message type, and `'lake: unreadable'` a line that is no frame. Nothing is lost in
any of these cases. Somebody has to look, add the column or the type, and convert again.

Add a field: give it a column in its `.sql` file and name the column in the `map` of
`lake_extra` there, or name the field in `lake_unknown` when it stays in `extra`. The
test fails until `BACK` and `COLUMNS` in `convert.test.mjs` say the same.

## Traps

- `clickhouse local` keeps views and functions between runs in
  `~/.local/share/clickhouse-local` unless it gets `--path`. Two programs then share one
  `raw_lines`. Give each run a path of its own.
- Kalshi's field forms are taken from its documents (`docs.kalshi.com/asyncapi.yaml`,
  `/perps_asyncapi.yaml`), not from recorded files. Where they differ, the field is in
  `extra` and `lake_unknown` names it. Run it over the first real hour before anything
  else.
- `JSONExtractKeysAndValuesRaw` writes values anew: `1.50` comes back as `1.5`. So the
  values in `extra` are equal to the frame's and not always the same text. `body` is.
- A line with a name twice in one object, or with a field `_frame` in `msg`, goes to
  `notes` as `lake: unreadable`: no row could give it back.
