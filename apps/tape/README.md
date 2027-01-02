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
`/health/whole` answers 503 until every connection holds every book, more than an hour after a start, and no alarm asks
it: while one node says so, the other must not be restarted.

## Format

`tape/v1/node=<n>/date=<UTC>/hour=<UTC>/stream=<s>/<ns>.tsv.zst`, a new file every five
minutes. One line is `<receive time in ns>\t<Kalshi's JSON>`.

- Lines with `"type":"tape"` are the recorder's own: `connected`, `disconnected`, `gap`,
  `refused`, `unreadable`, `stopped`, `lacking`, `whole`, `saved` and `clock`. After `gap` or `connected` a book counts only from its next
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
- **When a line was received and when it was recorded.** The number before the tab is when this machine had read the
  frame. After every sync of the disk, at most once a second, `saved` follows: its own time is when the disk had
  confirmed the lines before it, `upto` the receive time of the last of them, `lines` how many. So a line was recorded
  at the first `saved` after it in its file. Kalshi's `sending_ts_ms` to the receive time is the lag of the way here.
- `clock`, once a minute in the first stream of a process (`life`, or the first pair of `tape coins`): `offset_us` is
  this clock minus the true time, `bound_us` the most that it can be wrong by, both from chronyd. `why`: it did not say.
- `lacking`, once a minute after `connected` while a connection does not hold every book: how many are `missing`, and
  how many lists of markets are not read yet. `whole` once it has them all. Files of before 3 January 2027 have none of these five.
- `.cut.tsv.zst` was left by a crash. It reads to its last sync, then the decoder reports
  an unexpected end.
- Two nodes record the same. The lake fills a gap in one from the other by content (`apps/lake/fill.go`). `sid` and `seq` belong to one connection, so they do not match.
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

`tape coins` is a second recorder in the same program (`terraform/live/market`). It needs no
key and reads the public feeds of Kraken, Bitstamp and Coinbase (`coinbase.go`): every price that is free there, used or not (the owner's
decision of 31 December 2026). Coins, gold as tokens, pairs of currencies, and every stock and fund that Kraken lists
as a token. `coins.tf` there has the lists of pairs.

**None of these is a price that Kalshi settles on.** Kalshi settles its markets on coins on the index that it relays
(`index` above), and no market on a book of Kraken or Bitstamp. What it relays of the other underlying prices is `pyth`.
A pair here is one exchange's own book. A token of a stock is a claim on a share that trades day and night, and one
token can be more or less than one share (`multiplier` in `kraken-instrument`).

| Stream                              | Connection                                          | Holds                                                                                                                                                              |
| ----------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `kraken-BTC`, `kraken-USDJPY`       | One for each pair of `TAPE_KRAKEN_PAIRS`            | `book`, 1,000 prices on each side and every change, with Kraken's checksum. `trade`, with buyer or seller and market or limit order                                |
| `kraken-tokens-00`, `-01` and so on | All of Kraken's tokens, split by a hash of the pair | The same two channels for each pair of the connection                                                                                                              |
| `kraken-instrument`                 | One                                                 | `instrument`: every asset and pair of Kraken with its steps of price and size, its status and its `multiplier`                                                     |
| `bitstamp-BTC`, `bitstamp-EUR`      | One for each pair of `TAPE_BITSTAMP_PAIRS`          | `live_orders`, every single order when it is placed, changed or taken away. `diff_order_book`, every change of a price. `live_trades`, with the ids of both orders |
| `coinbase-BTC`                      | One for each product of `TAPE_COINBASE_PAIRS`       | `level2_batch`, the whole book and its changes 20 times a second. `matches`, every trade                                                                           |
| `coinbase-BIP-20DEC30-CDE`          | One for each of `TAPE_COINBASE_FUTURES`             | `level2` and `market_trades` of a future                                                                                                                           |

- **The frame names the pair, not the stream.** `symbol` in Kraken's frames, the end of `channel` in Bitstamp's.
  A stream's name is the pair against the dollar without `USD` (`kraken-BTC`, `bitstamp-EUR`), as the first streams
  were named, and both sides otherwise (`kraken-EURGBP`).
- **Spelling.** Kraken's socket says `BTC/USD` and `DOGE/USD`. Its REST API says `XBT` and `XDG`, and the socket
  refuses those. Tokens end in a small x or in `SPV`: `SPYx/USD`, `SPYSPV/USD`. Bitstamp says `btcusd`.
- **Tokens.** The recorder reads Kraken's list (`AssetPairs?aclass_base=tokenized_asset`) at its start and every ten
  minutes. A new token is recorded as soon as the list has it. A list that does not come takes no pair away and is
  asked for again within seconds. A token that leaves the list gives up its book at the next full hour and keeps
  its trades while the connection holds.
- **Files, lines and notes** are as above, under `live/v1/node=<n>/date=<UTC>/hour=<UTC>/stream=<s>/`, and without
  `node=<n>/` from a recorder that has no `TAPE_NODE`, as all files of before the second machine. The time of receipt
  comes first, the exchange's own time is in the frame.
- **A book is whole again** after `connected` and every full hour. Kraken sends a new `snapshot` for each pair. For
  Bitstamp the line `"event":"book"` holds the answer of its REST API with every order, and `pair` says whose it is.
  Drop the changes whose `microtimestamp` is not later than the one in it. When that line has not come for 65
  minutes, `/health` says so, and the log has the reason of each failed try.
- **Coinbase** says nothing when it does not know a future, and goes on with its heartbeat. So a connection without a
  whole book after 30 seconds is made anew, and `/health` says so. A wrong pair of its Exchange is refused in words.
- **A pair that nobody trades is not silent.** Kraken sends a `heartbeat` every second. Bitstamp says nothing by
  itself, so it is asked every ten seconds, and its answer `bts:heartbeat` is on the tape. A connection counts as
  broken after 25 seconds without any frame.
- **Orders of Bitstamp that stop while the heartbeat is answered** make the connection anew. After 25 seconds without
  an order, the book over REST is read every ten seconds: it names the time of its last change. When that is more
  than 25 seconds after the last order and the order has not come ten seconds later either, `disconnected` says
  `no orders`, and `/health/complete` says so until an order comes. `diff_order_book` and `live_trades` are not
  watched: both can be worked out from the orders and the whole book of each hour.
- **A pair that Kraken refuses** stays out, the others of its connection go on, and it is asked for again every
  full hour. When Kraken refuses every pair of a connection, the connection is made anew. Bitstamp's socket accepts
  any name and then says nothing: only the whole book that does not come (`no book`) shows a misspelt pair.
- **New connections** to one exchange are spaced: 64 at once, then one every eight seconds. Kraken bans an address for
  ten minutes after about 150 in ten minutes. Those that wait go in the order of the lists, the tokens last. While an
  exchange is down, enough turns are kept for all to come back at once, as soon as one of them hears it (`dial.go`).

`/health` answers 503 while something is lost: a connection is down, the list of tokens has never come,
Bitstamp's whole book has not come for 65 minutes, or the bucket has taken no file for ten minutes. `/health/complete` answers 503 while the connections record but not
every pair: `missing` names each one with its reason. Each has an alarm (`coins.tf`).

| Name                                    | Default  | Meaning                                                                                                |
| --------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------ |
| `TAPE_BUCKET`, `AWS_REGION`, `TAPE_DIR` | required | As above                                                                                               |
| `TAPE_KRAKEN_PAIRS`                     | none     | Pairs as Kraken's socket spells them, separated by commas: `BTC/USD,USD/JPY`                           |
| `TAPE_BITSTAMP_PAIRS`                   | none     | Pairs as Bitstamp spells them: `btcusd,eurusd`                                                         |
| `TAPE_COINBASE_PAIRS`                   | none     | Products of Coinbase's Exchange: `BTC-USD,ETH-USD`                                                     |
| `TAPE_COINBASE_FUTURES`                 | none     | Its futures: `BIP-20DEC30-CDE`                                                                         |
| `TAPE_NODE`                             | none     | This machine's name in the path, when two record the same                                              |
| `TAPE_HEALTH_PORT`                      | 8788     | Another one than that of a second recorder on the machine                                              |
| `TAPE_KRAKEN_TOKEN_CONNECTIONS`         | 0        | Connections that share all of Kraken's tokens. 0 leaves them out. A change moves pairs between streams |

A pair that is misspelt or named twice ends the process with code 78. Never add an exchange that
`apps/recorder/src/sources.ts` refuses.

## Polymarket

`tape poly` is a third recorder in the same program, on a machine of its own. `poly.go` has its streams, format and
settings, `match/README.md` the list of markets that it follows.

**Decision of the owner, 31 December 2026** (no ADR number: cloud session): "I want to get the polymarket data but only
for markets that have an equivalent in Kalshi. I don't want to track offensive or violent things". The recordings are
for studies. No order ever goes to Polymarket: orders stay on Kalshi. So nothing of a market without a twin is kept,
and the recorder reads Polymarket's documented public API without a key.

**When a recording ends.** The matcher lists only markets that can still trade, and Polymarket's result comes after
Kalshi's close, so a row that leaves the list ends nothing (`heldAsset` in `poly_match.go`). A market leaves after its
result, a day after its last `to_ts`, or when a row names it with the kind `no`.

**Whose twin a market is** goes on the tape too, in the stream `poly-match` (`poly_match.go`): the lake shuts a
market of Polymarket by what it says (`apps/lake/twins.go`), so a list without a row leaves that market shut there.

**How soon one begins.** Within 30 seconds after its row is in the list, while Polymarket takes connections
(`TestAMarketIsOnTheTapeWithinHalfAMinuteOfItsRow`). How long after a market's opening its row is there is up to how
often the matcher runs: for a market on the tape within a minute of its opening, its row has to be in the list within
30 seconds of it, or before it.
