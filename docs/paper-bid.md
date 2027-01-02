# Paper bids in wide 5 PM books

A program of its own that rests bids on paper in Kalshi's 5 PM New York price levels of Ether
(`KXETHD`) and Solana (`KXSOLD`). It measures what the experiment
`own-bid-in-front-in-wide-5-pm-books` could only assume: the place in line and the fills. The
code is in `apps/bot/src/paper-bid`. The plan and the results of the experiment are private.

## Why it is no strategy of a bot

The bots trade up-or-down contracts and Bitcoin's levels (`UPDOWN_SERIES` and `BITCOIN_HOURLY` in
`packages/kalshi/src/coins.ts`), and no rule can say "one cent in front of the best bid, while
that is 3 cents under this forecast". Teaching them both would change the process that trades real
money. So this is a program beside it:

- It is no strategy version, so no list has it and no bot can be given it, on paper or with real money.
- It loads no order gateway, and its REST client refuses to write. The bots' process loads no file of it.

`paper-only.test.ts` follows the imports of both programs and checks this.

## The rule

At the end of each minute from 24 hours to 1 hour before the close, for YES and NO of each level:

| What     | Rule                                                                                                         |
| -------- | ------------------------------------------------------------------------------------------------------------ |
| Book     | Both sides quoted, more than 5 cents between them                                                            |
| Price    | One cent in front of the best bid of that side                                                               |
| Value    | At least 3 cents above the price, by the forecast in `forecast.ts`                                           |
| Size     | Up to 10 contracts of a side of a level a day, fills counted                                                 |
| Forecast | Bitstamp's price at the end of the minute, and its quarter hours of the last 30 days up to the last full one |

Bought contracts are held to the result. The result of each contract is written to the file too ("The records").

A bid stands until a later minute wants another price or none. It goes at once, without waiting
for the minute, when the connection is not live, messages were missed, the market pauses, or the
last hour begins. When the coin's price for a minute has not come 20 seconds after its end, the
bids of the minute before go too.

## Fills

There are two counts (`bids.ts`). The **strict count** is filled by public trades alone:

- A trade at a worse price for its sender than ours had to come to us first. It fills up to what is left (`through`).
- A trade at exactly our price first serves the contracts that stood there when our bid arrived (`at_price`).
- A touched price or a block trade fills nothing.

A third kind, **`offered`**, is an offer that comes down to our price or below while the bid stands: with a real
bid in the book its sender would have traded with us. The **count with offers** holds those, and of each trade
fill the part that is still open after them (`withOffered`), so a contract of a bid counts once. Offers take
nothing from the strict count, which decides when a bid ends and what the limit of a day still allows.

| Case                                     | What counts as `offered`                                                |
| ---------------------------------------- | ----------------------------------------------------------------------- |
| The offer was there when the bid arrived | Nothing: the bid is refused                                             |
| Several offers                           | Their sum, up to what the bid has open                                  |
| Made smaller, taken away, sent again     | Only the growth over the most ever offered to this bid                  |
| Our bid moves, and the offer follows it  | Again, for the new bid: the count with offers can hold one seller twice |
| A trade takes the offer later            | That trade is a buy and fills no bid                                    |
| A book sent anew                         | Nothing new in it: nobody knows when it came                            |
| Messages were missed                     | The bid ends there, and nothing later counts                            |
| The cancel is on its way                 | Offers count until it arrives, as trades do                             |

Every change of a book is looked at, so an offer that is gone after a moment counts too. While a book is crossed it is not read.

Nobody can see whether a contract that was canceled stood ahead of us, so the line ahead gets
shorter by trades alone. Orders and cancels take half a second, and trades until then count.
What no paper bid can show is how others would react to a real one.

Our own bid is not in the public book. When nobody else stands at our price, the best bid stays
where it was and our bid keeps its price. When somebody joins us there, that is the new best bid,
and the next minute moves ours one cent in front of it.

## Strangers' best bids

For every side of a level that the rule picks a bid for, each new best bid there is watched (`strangers.ts`):
how many milliseconds until a better one came (`toppedMs`), and who would have had the next seller had it
stayed (`next`: `it` for the bid itself, `better`, or null when nobody came). A seller is a trade, or an offer
that comes down to its price. The watch goes on when the rule no longer wants the book, and ends when both are
known or for the reason that takes our own bids out. Leave out those with `isIncomplete`.

## The records

One file for each close, `<New York day>.jsonl` in `BOT_PAPER_BID_DIR`, one line for each event.
The types are `BidLine` in `records.ts`. Prices are 1/10,000 dollar and sizes 1/100 contract. `form` is the
form of a line, now 2. A line without it is of form 1: no `offered` fills, `withOffered` or `filledWithOffers`.
Whoever sums fills picks them by `by`.

| `type`     | What it holds                                                                                                                                                                                   |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `placed`   | When, our price and value, the best prices at the minute's end and on arrival, contracts `ahead`, and the bid it `replaces`                                                                     |
| `refused`  | The same, for a bid that would have traded at once                                                                                                                                              |
| `fill`     | `by` `through` or `at_price`: the trade, how much of it was ours, and `withOffered`. `by` `offered`: the best offer then and how much                                                           |
| `ended`    | When and why, what traded at our price and through it, the most `offered`, `filled` (strict), `filledWithOffers`, and `isIncomplete` when trades may be missing. Leave those out of a fill rate |
| `stranger` | The bid, `toppedMs`, `next`, `nextMs`, `nextBy`, why the watch ended (`reason`) and `isIncomplete`                                                                                              |
| `result`   | How a contract with a `placed` or `stranger` line ended (`ending`), and the fees of its series                                                                                                  |

After a close the program asks Kalshi for the results, also for the seven closes before its start, and then says
in its log what each kind of fill, the strict count and the count with offers made after the fee of a waiting
order (`tally` in `results.ts`). `refused` bids have no result line of their own.

After a restart the program reads the day's file, so the limit of 10 holds. Watches that were open are lost.

## Start it

It is in the bot's image. It starts only by hand, and nothing starts it after a merge or a deploy.

1. Get the file of the model: `live.py model <file>` beside the experiment in
   `macanderson/ktrader-data`. Its numbers are private, so this repository does not have them.
2. Run it on any computer that stays on, with a Kalshi key that can only read:

```bash
docker run -d --name ktrader-paper-bid --restart unless-stopped --memory 512m \
  --env-file <file with KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY> \
  -e BOT_PAPER_BID_DIR=/records -e BOT_PAPER_BID_MODEL=/model.json \
  -v <folder for the records>:/records -v <file of the model>:/model.json:ro \
  ghcr.io/macanderson/ktrader-bot:<commit> node --import tsx src/paper-bid/main.ts
```

The image runs as the user `node` (1000), who has to be allowed to write to the folder. Start one
program for a folder. `docker stop ktrader-paper-bid` ends it and writes down every open bid.

From a checkout: the same four variables and `pnpm --filter bot paper-bid`.

## Tests

`forecast-golden.json` holds what the study's own program answers on made-up prices with made-up
numbers, and `forecast.test.ts` compares the value and the bids. To compare with the real numbers,
make a file with `live.py golden <out> <model>` and name it in `BOT_PAPER_BID_GOLDEN`.
