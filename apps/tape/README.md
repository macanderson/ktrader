# tape: every Kalshi market, as Kalshi sends it

A Go process that reads Kalshi's public channels for every open market and stores each
frame unchanged. It places no orders and holds no market logic. `main.go` maps the files.
`terraform/` creates its machines.

## What is recorded

| Stream                 | Channel                         | Covers                                            |
| ---------------------- | ------------------------------- | ------------------------------------------------- |
| `books-00`, `books-01` | `orderbook_delta`               | Every open market, split by a hash of its ticker  |
| `trades`               | `trade`                         | Every trade                                       |
| `ticker`               | `ticker`                        | Every change of price, volume and open interest   |
| `life`                 | `market_lifecycle_v2`           | Markets that open, change, are decided or settled |
| `life-combos`          | `multivariate_market_lifecycle` | The same for combos (`KXMVE`)                     |
| `index`                | `cfbenchmarks_value_5hz`        | The index, five times a second                    |

This is the finest that Kalshi offers: changes per price level with a time in
milliseconds. Kalshi publishes no single orders.

## Format

`tape/v1/node=<n>/date=<UTC>/hour=<UTC>/stream=<s>/<ns>.tsv.zst`, a new file every five
minutes. One line is `<receive time in ns>\t<Kalshi's JSON>`.

- Lines with `"type":"tape"` are the recorder's own: `connected`, `disconnected`, `gap`,
  `refused`, `unreadable`, `stopped`. After `gap` or `connected` a book counts only from its next
  `orderbook_snapshot`.
- Every full hour each book is asked for in full, so an hour can be read alone.
- `.cut.tsv.zst` was left by a crash. It reads to its last sync, then the decoder reports
  an unexpected end.
- Two nodes record the same. A gap in one is filled from the other by `sid`-free fields:
  ticker, time and content. `sid` and `seq` belong to one connection.

## Settings

| Name                                      | Default  | Meaning                                                              |
| ----------------------------------------- | -------- | -------------------------------------------------------------------- |
| `KALSHI_API_KEY_ID`, `KALSHI_PRIVATE_KEY` | required | The key. PEM, or base64 of the PEM                                   |
| `TAPE_BUCKET`, `AWS_REGION`               | required | Where files go                                                       |
| `TAPE_NODE`                               | required | Name of this machine in the path                                     |
| `TAPE_DIR`                                | required | Folder for files until the bucket has them                           |
| `TAPE_BOOK_CONNECTIONS`                   | 16       | Connections that share the books. A change moves markets between them |
| `TAPE_COMBOS`                             | on       | `false` leaves combos out                                            |
| `TAPE_INDEX_IDS`                          | none     | Index names, separated by commas                                     |
| `TAPE_HEALTH_PORT`                        | 8788     | `GET 127.0.0.1:<port>/health`, 503 when something is wrong           |

Wrong settings end the process with code 78, and systemd leaves it stopped.

## Limits it lives with

- REST budget is shared with the bot: 200 tokens a second, 10 a page. Lists wait 300 ms
  between pages.
- Kalshi ends a connection whose reader is 15 seconds late, so frames go to a queue first.
- A market leaves only when the news says `determined` or `settled`, never because a list
  lacks it.
- Recordings are Kalshi's data. They never go into this repository or to a customer.
