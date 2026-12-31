# tape: every Kalshi market, as Kalshi sends it

A Go process that reads Kalshi's public channels for every open market, perpetual futures
included, and stores each frame unchanged. It places no orders and holds no market logic. `main.go` maps the files.
`terraform/` creates its machines.

## What is recorded

| Stream                                 | Channel                                                                                            | Covers                                                                                                      |
| -------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `books-00`, `books-01` and so on       | `orderbook_delta`                                                                                  | Every open market, split by a hash of its ticker                                                            |
| `trades`                               | `trade`                                                                                            | Every trade, without cover markets (`KXRFQ...`)                                                             |
| `ticker`                               | `ticker`                                                                                           | Price, volume and open interest of each changed market, combined about once a second, without cover markets |
| `life`, `life-combos` and `life-cover` | `market_lifecycle_v2`, `multivariate_market_lifecycle` and `cover_market_lifecycle`                | Markets that open, change, are decided or settled                                                           |
| `index` and `index-5hz`                | `cfbenchmarks_value` and `cfbenchmarks_value_5hz`                                                  | The index, once and five times a second                                                                     |
| `pyth`, only when it is switched on    | `pyth_value`                                                                                       | The other underlying prices that Kalshi relays                                                              |
| `perps-books`                          | `orderbook_delta` of the margin exchange                                                           | Every perpetual future: crypto, stocks, metals                                                              |
| `perps`                                | Its `trade`, `ticker`, `market_lifecycle_v2`, `auction`, `exchange_status` and `corporate_actions` | The rest of that exchange, funding rates included                                                           |

Kalshi sends trades and tickers of cover markets only to a subscription that names them, and
naming some narrows it to those. Every change of a book is in the books.

This is the finest that Kalshi offers: changes per price level with a time in
milliseconds. Kalshi publishes no single orders.

What Kalshi refuses for a reason that passes (its codes 10, 18 and 27) is asked for again,
after a wait that doubles up to 30 seconds and has a random part. Any other refusal of a
channel stands until the next connection. Both show in `/health`.

`/health` answers 503 while something stops the recording: a line that is not connected or
that Kalshi makes wait, a stream of books, trades or tickers that is silent for three
minutes, no listed market, under 90% of them with a book, a bucket that has taken no file
for ten minutes, or a nearly full disk. `/health/complete` answers 503 while Kalshi refuses
a channel or more than 10% of the markets, while a connection is over 90% full, or while a
stream of the perpetual futures is silent for three minutes. `watch.go` holds the limits.

## Format

`tape/v1/node=<n>/date=<UTC>/hour=<UTC>/stream=<s>/<ns>.tsv.zst`, a new file every five
minutes. One line is `<receive time in ns>\t<Kalshi's JSON>`.

- Lines with `"type":"tape"` are the recorder's own: `connected`, `disconnected`, `gap`,
  `refused`, `unreadable`, `stopped`. After `gap` or `connected` a book counts only from its next
  `orderbook_snapshot`.
- `refused` has Kalshi's `code` and `why`, and what was asked: `channels`, or an `action` and
  the number of `markets`. With `again_after_ms` the same is asked again. Without it,
  `add_markets` and `get_snapshot` go on in halves, until the one that spoils them stands
  alone as `market`. With `add_markets` that one is not recorded until it is asked for again:
  when the list of open markets has it (every 10 minutes, combos every hour), when the news
  says `created` or `activated`, or after the next `connected`. Kalshi sends no news when a
  market opens for the first time.
- Books of all markets except perpetual futures are subscribed with `use_yes_price`, which is
  not Kalshi's default and stands in no frame. So `no` levels and `side: "no"` deltas carry
  YES prices: the best YES bid is the highest `yes` level, and the best YES ask is the LOWEST
  `no` level, never 1 minus the highest.
- Every full hour each book is asked for in full, so an hour can be read alone. A `market` that
  was refused for `get_snapshot` has no full book before the next full hour.
- `.cut.tsv.zst` was left by a crash. It reads to its last sync, then the decoder reports
  an unexpected end.
- Two nodes record the same. A gap in one is filled from the other by matching ticker,
  time and content. `sid` and `seq` belong to one connection, so they do not match.
- Books of perpetual futures have `bid` and `ask` sides with prices in dollars, no YES or NO.
  Their times are `ts_ms`. A price times 1/`contract_size` (`GET /margin/markets`) is the
  price of the underlying.

## Settings

| Name                                      | Default  | Meaning                                                                                        |
| ----------------------------------------- | -------- | ---------------------------------------------------------------------------------------------- |
| `KALSHI_API_KEY_ID`, `KALSHI_PRIVATE_KEY` | required | The key. PEM, or base64 of the PEM                                                             |
| `TAPE_BUCKET`, `AWS_REGION`               | required | Where files go                                                                                 |
| `TAPE_NODE`                               | required | Name of this machine in the path                                                               |
| `TAPE_DIR`                                | required | Folder for files until the bucket has them                                                     |
| `TAPE_BOOK_CONNECTIONS`                   | 32       | Connections that share the books. A change moves markets between them                          |
| `TAPE_COMBOS`                             | on       | `false` leaves combos out                                                                      |
| `TAPE_INDEX_IDS`                          | none     | Index names, separated by commas, or `all`                                                     |
| `TAPE_PERPS`                              | on       | `false` leaves the perpetual futures out                                                       |
| `TAPE_PYTH`                               | off      | `true` records the `pyth` stream. Kalshi sells that feed: $1,000 a month after seven free days |
| `TAPE_HEALTH_PORT`                        | 8788     | `GET 127.0.0.1:<port>/health`, 503 when something is wrong                                     |

Wrong settings end the process with code 78, and systemd leaves it stopped. Each machine asks
its health pages once a minute, and the owner gets an e-mail when something is wrong for
five of ten minutes (`terraform/README.md`).

## Limits it lives with

- REST budget is shared with the bot: 200 tokens a second, 10 a page. All lists of one
  node together ask for one page every 700 ms.
- Kalshi ends a connection whose reader is 15 seconds late, so frames go to a queue first.
- Kalshi turns down connections that are opened too fast. All connections of a node go
  through one gate, 200 ms apart, also when a cut has ended all of them at once.
- A market leaves only when the news says `determined` or `settled`, never because a list
  lacks it. It is then taken out of the subscription, which holds at most 500,000.
  Perpetual futures are the exception. Their news does not name them, so one leaves when
  Kalshi's list lacks it. An empty or failed list takes nothing out.
- Kalshi had 6.8 million open markets on 30 December 2026, nearly all of them combos. 32
  connections have room for 16 million, and `/health/complete` answers 503 when one is 90%
  full. Kalshi allows 200 connections for all machines of the account together. A start needs
  about 85 minutes to list every combo, and 4 minutes for all other markets.
- Kalshi makes the 15-minute windows of a day about a day ahead, and the news names a market
  only when it is made. So the lists ask for unopened markets too, and a book is followed
  before its market opens.
- A market that ended while the news connection was down stays wanted until a restart.
- Recordings are Kalshi's data. They never go into this repository or to a customer.
- They hold Bitcoin's markets of the weeks that are held back for the sealed-weeks test, the
  15-minute and the 5-minute ones among them, and no seal stops a reader. No study may read
  those before the test has been run, which is due on 17 January 2027. Its plan is
  `notes/specs/SEALED-WEEKS-PLAN.md` in `macanderson/ktrader-data`.

## The coins

`tape coins` is a second recorder in the same program, on a machine of its own (`terraform/live/market`). It needs no
key and reads the public feeds of Kraken and Bitstamp, one connection per coin and exchange:

| Stream         | Holds                                                                                                                                                                                                          |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kraken-BTC`   | `book`, 1,000 prices on each side and every change, with Kraken's checksum. `trade`, with buyer or seller and market or limit order                                                                              |
| `bitstamp-BTC` | `live_orders`, every single order when it is placed, changed or taken away. `diff_order_book`, every change of a price. `live_trades`, with the ids of both orders                                               |

Files, lines and notes are as above, under `live/v1/date=<UTC>/hour=<UTC>/stream=<s>/`. The time of receipt comes first,
the exchange's own time is in the frame. A book is whole again after `connected` and every full hour: Kraken sends a new
`snapshot`, and for Bitstamp the line `"event":"book"` holds the answer of its REST API with every order. Drop the
changes whose `microtimestamp` is not later than the one in it.

Settings: `TAPE_BUCKET`, `AWS_REGION`, `TAPE_DIR`, and `TAPE_COINS`, for example `BTC,ETH,SOL,XRP`. `/health` is on port 8788.
Four coins write about 0.05 MB a second after compression, so about 140 GB a month. Never add an exchange that
`apps/recorder/src/sources.ts` refuses.
