# What ktrader records

One line for each kind of data: whether it is there, since when, where, and what it is for. Read
it before you plan a study or a new recorder. Times are UTC. `<account>` is the AWS account's number.

- **Recorded**: every change, by two machines or with every gap written down.
- **Partly**: some markets, some times, or coarser than Kalshi sends it. The line says which.
- **Missing**: not stored, and what it would take. **Cannot be had**: Kalshi does not publish it.

## Kalshi's markets

| Data                                                                                                                                                                      | State         | Since                                                    | Where                                                             | Needed for, and what is missing                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Order book of every open market, each change of a price level, Kalshi's time in ms, `clock` and `seq`, and a whole book every hour                                        | Recorded      | 2026-12-30 19:00                                         | Tape `books-*`; lake `book_changes`, `book_full`                  | Fills, queues, speed of bids and offers. The book can be rebuilt exactly at any moment: see "How to rebuild a book"                        |
| The same for the families of `FAMILIES` in `apps/recorder/src/families.ts`: 15-minute contracts of ten coins, Bitcoin's hourly levels and 5 minutes, oil, gold and silver | Recorded      | 2026-12-30 00:00 for the first six, 06:00 for the others | Recorder `KX*`                                                    | The app's own replay. Gaps are restarts of the server, 2 to 13 minutes a day on days with many updates. The tape has those minutes         |
| Bitcoin's 15 minutes and hours, ETH, SOL, XRP and the leader contract from before                                                                                         | Partly        | 2026-12-28 10:00                                         | The documents' bucket                                             | Written by the shifts (`docs/recorder-on-vercel.md`)                                                                                       |
| Hourly levels and ranges of ETH, SOL, XRP, DOGE, HYPE and BNB, currencies, indexes, yields, metals, and every other series                                                | Recorded      | 2026-12-30 19:00                                         | Tape only                                                         | The recorder takes them only when they are named: `MORE_FAMILIES`                                                                          |
| Trades: id, taker's side, price, size, time in ms                                                                                                                         | Recorded      | 2026-12-30 19:00                                         | Tape `trades`; lake `trades`                                      | Flow, big and small traders. Lacks the trades of cover markets (`KXRFQ`), which Kalshi sends only by name                                  |
| Trades from before                                                                                                                                                        | Missing       |                                                          |                                                                   | `apps/lake/past` is built for them and was never run. Kalshi gives past trades at any time, so nothing is lost                             |
| Price, volume and open interest, about once a second                                                                                                                      | Recorded      | 2026-12-30 19:00                                         | Tape `ticker`; lake `quotes`                                      | Open interest stands nowhere else                                                                                                          |
| Life of a market: made, strike set, closed early, decided, settled, with its result and settlement value                                                                  | Recorded      | 2026-12-30 19:00                                         | Tape `life*`; lake `life`                                         | Results, first and last moments                                                                                                            |
| Rules, strikes, open and close, tick rules (`price_level_structure`, `price_ranges`), settlement sources and every later version of them                                  | Recorded      | 2027-01-01 09:50                                         | `rest/v1/` in the tape's bucket; lake `ref_markets`, `ref_events` | Which price decides, and at which second                                                                                                   |
| Fees: type and multiplier of a series, override of an event, end of a waiver                                                                                              | Recorded      | 2027-01-01 09:50                                         | Lake `ref_series`, `ref_events`, `ref_markets`                    | Profit after fees. Past changes: `GET /series/fee_changes?show_historical=true`, at any time                                               |
| Best bid, best ask and trades by the minute, for the series of `ARCHIVE_SERIES`                                                                                           | Recorded      | 2026-11-21 for Bitcoin, 2026-11-24 for the other coins   | The app's documents, `docs/jobs.md` "The archive job"             | Backtests by the minute. Not for currencies, indexes, yields and metals: their minutes can be asked for later, or worked out from the tape |
| Perpetual futures: books, trades, funding, auctions                                                                                                                       | Recorded      | 2026-12-30 22:57                                         | Tape `perps*`; lake `perp_*`                                      | Leverage and funding beside the contracts                                                                                                  |
| Requests for quotes and the quotes for them (combos, cover markets)                                                                                                       | Missing       |                                                          |                                                                   | Kalshi's channel `communications` has them, with a key. Nothing of ktrader trades them                                                     |
| Exchange hours and announcements                                                                                                                                          | Missing       |                                                          |                                                                   | `GET /exchange/schedule` and `/exchange/announcements`. Small: a list in `apps/lake/reference/lists.go`                                    |
| Which order stands where in the queue, and who places it                                                                                                                  | Cannot be had |                                                          |                                                                   | Kalshi sends the sum of each price level and no single order. Only the place of one's own orders can be asked for, and the bot does        |
| Order books from before recording began                                                                                                                                   | Cannot be had |                                                          |                                                                   | Kalshi keeps trades and minute prices of the past, and no books                                                                            |

## Prices behind the contracts

| Data                                                                                                                                       | State    | Since            | Where                                                           | Needed for, and what is missing                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ---------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Official index of 23 coins, every second                                                                                                   | Recorded | 2026-12-30 19:35 | Tape `index`; lake `index`; recorder `INDEX` for its nine coins | It decides every coin contract                                                                                  |
| The same five times a second, 19 coins                                                                                                     | Recorded | 2026-12-30 19:35 | Tape `index-5hz`                                                | The seconds in which a contract is decided                                                                      |
| Kraken and Bitstamp: whole book, every change and trade of BTC, ETH, SOL and XRP                                                           | Recorded | 2026-12-31 04:58 | `live/v1/` in the market's bucket; lake `under_*`               | What moves before the index does. DOGE, HYPE, BNB, ZEC and NEAR are missing: each pair adds 0.1 to 0.9 GB a day |
| Best price of Kraken and Bitstamp for the same four coins                                                                                  | Recorded | 2026-12-30 00:00 | Recorder `SPOT`                                                 | The app's own replay                                                                                            |
| What decides currencies, indexes, yields, metals and oil (43 prices), by the second in the hour before a close and otherwise by the minute | Partly   | 2026-11-29       | The app's documents, `docs/jobs.md` "The underlying-values job" | Kalshi's own chart. It does not say when a value arrived, so it cannot show who was first                       |
| The same as a live stream                                                                                                                  | Missing  |                  |                                                                 | The tape can do it (`pyth`). Kalshi takes about $1,000 a month for it                                           |
| Polymarket's twins of Kalshi's markets                                                                                                     | Missing  |                  |                                                                 | Built (`tape poly`), switched off                                                                               |

## ktrader's own trades

| Data                                                                                                                        | State    | Where                                                                                                                     | Needed for, and what is missing                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Each decision to buy: book and quote that the bot saw, odds, index and its age, reason, strategy, order, why it was refused | Recorded | Signal log, line `signal` (`docs/bot.md`)                                                                                 | Whether the bot did what its strategy says                                                                                                                              |
| Strategy and version, limits, mode                                                                                          | Recorded | Line `run`: `legs` with the checksum of each strategy                                                                     | `leg` of a signal names its strategy                                                                                                                                    |
| Fills with price, size, fee, maker or taker and the exchange's time; how the order ended; each step's time                  | Recorded | Lines `fill` and `order`, the database                                                                                    | `clientId` and `signal` join them to the decision                                                                                                                       |
| The quote 1, 3 and 5 minutes later, result and payout                                                                       | Recorded | Line `quote`; `journal`, `market_payouts`                                                                                 | Whether the price paid was good                                                                                                                                         |
| Each turn, with and without an order: outcome, reason, what the rule worked out and what it saw                             | Recorded | `study/<day>/`, `kind: "turn"` ("Notes for studies" in `docs/bot.md`). From before: `turns/<hour>.json`, the reason alone | Why a chance was missed. Only for a bot from after 2 January 2027                                                                                                       |
| The place in the line of each order, and the book at its price before and after it was accepted                             | Recorded | `study/<day>/`, `kind: "order"`                                                                                           | Fills and queues. On paper the place is what the pretend exchange assumes. Only for a bot from after 2 January 2027                                                     |
| The exact state of the recorded book that the bot saw                                                                       | Partly   | Join by ticker and Kalshi's time in ms                                                                                    | The bot notes the time and `seq` of its own connection, and the recorder has another `seq` for the same message. So two changes of one millisecond cannot be told apart |

## Where it lies, how much, and for how long

Measured on 1 January 2027, a holiday. 31 December, a Thursday, was a quarter larger.

| Store                                            | GB a day                                                | Largest parts                                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Tape, **two** machines that each store all of it | 2 × 75                                                  | Books 62 (combos are about 18% of them), ticker 6.6, combos' life 2.7, perpetual futures 2.3, trades 0.9, index 0.2 |
| Lake: the same once more as Parquet              | 89                                                      | Changes of books two thirds, whole books, quotes, life                                                              |
| Reference data (`rest/v1/`)                      | 12 to 20 while the first whole lists run, later about 6 | Combos                                                                                                              |
| Recorder                                         | 6.1                                                     | Bitcoin 15 minutes 1.5, its hourly levels 0.9, each other coin 0.25 to 0.5                                          |
| Kraken and Bitstamp                              | 3.0                                                     | Bitstamp 2.1                                                                                                        |
| The app's documents, the database and its copies | Under 1                                                 |                                                                                                                     |

**How long.** Nothing that is current is ever deleted, except `trial/` of the recorder after 90
days. After 30 days a file moves to Glacier Instant Retrieval. In all buckets but the market's an overwritten or deleted file
comes back for 30 to 35 days.

**Second copy.** None outside the account and the region. The two machines of the tape protect
against a broken machine, and not against a lost account: both write to one bucket.

**Cost.** About 265 GB a day on a holiday and 320 on a working day. Parquet is about 27 GB a day smaller, and $19 a
month cheaper, once the lake's server runs the `loaderSettings` of 2 January 2027 (`apps/lake/pass.go`).

|                                                      | A month                                    |
| ---------------------------------------------------- | ------------------------------------------ |
| The newest 30 days, 8 to 9.5 TB at $0.023 a GB       | $180 to $220                               |
| Every month before those, at $0.004 a GB             | $32 to $38 more with each month            |
| Disks of all servers, 1,060 GB and their extra speed | About $110, of which the recorder's is $18 |

What would lower it, with nothing lost that is recorded only once:

| Choice                                                                            | Saves for the newest 30 days              | And for each month before |
| --------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------- |
| One copy of the tape after the two were compared and their gaps joined            | $52 to $68                                | $9 to $12                 |
| Raw files of the tape only until the lake was checked against them (`lake check`) | The same again for the second copy        | $9 to $12                 |
| Books of combos not recorded                                                      | About $16, and $7 in the lake             | About $4                  |
| To Glacier on the first day and not on the 31st                                   | About $150. Reading costs $0.03 a GB then |                           |

A second copy of all of it in another region in Glacier Instant Retrieval would add about $32 to $38 for each
month of data, and about $0.02 a GB once to send it.

## How to rebuild a book

- **From the tape or the lake.** Take the newest whole book at or before the moment, then each
  change with a higher `clock`. Changes of one action share one `clock`: take all of them.
  A whole book has every change up to its own `clock`. `clock` skips values, so a hole in it is
  no gap. A hole in `seq` within one connection is. Kalshi may put the newest change only into the next whole book
  and never send it as a change. That is no lost message.
- **From the recorder.** `bookAt` in `apps/recorder/src/replay.ts`. Hours from before January 2027
  have gaps with the cause `book mismatch` for just that reason, and the book was right in them.
- **Sealed.** Some data opens later than it is recorded: 28 days for the recorder and for the lake's books, and Bitcoin's
  15-minute contracts from 6 December 2026 on until their test has run. `docs/jobs.md`, "The sealed weeks".
