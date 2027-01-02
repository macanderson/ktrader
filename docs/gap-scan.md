# The gap scanner

`apps/gap-scan` watches the order books of Kalshi without a pause and looks for groups of contracts
that together pay at least a fixed amount, whatever happens, and that can be bought for less after
all fees. It trades **on paper only**: it has no way to place an order, and no bot reads from it.

It answers four questions: how often such gaps appear, how long they last, how many contracts are on
offer, and whether every leg could have been filled.

| Part                                    | What it does                                                          |
| --------------------------------------- | --------------------------------------------------------------------- |
| `packages/core/src/gap-scan/payout.ts`  | What a group pays at least. The one place that decides how sure it is |
| `packages/core/src/gap-scan/line.ts`    | The groups of a line: contracts on one number, in its order           |
| `packages/core/src/gap-scan/cost.ts`    | What a group costs at the depth that is needed, with exact fees       |
| `packages/core/src/gap-scan/scanner.ts` | Follows the books and says when a gap opens and closes                |
| `packages/core/src/gap-scan/paper.ts`   | Tries each gap on paper, leg by leg                                   |
| `packages/core/src/gap-scan/report.ts`  | The numbers of the Lab and of `gap_scan_read`, and the health check   |
| `apps/gap-scan/src/rules/`              | The declared list: which contracts are on one number, and why         |
| `apps/gap-scan/src/scan.ts`             | The process: the list of open contracts, the connection, the saving   |
| `packages/db/src/gap-scan.ts`           | Where it keeps what it found, under `gap-scan/` in the document store |
| `apps/web/components/lab/gaps/`         | `/lab/gaps`                                                           |

`packages/platform-tests/src/gap-scan-reads-only.test.ts` fails when the program can reach anything
that places an order.

## Relations

| Relation     | Group                                                         | Pays at least          |
| ------------ | ------------------------------------------------------------- | ---------------------- |
| `same_level` | YES and NO on the same number, moment and level in two series | $1                     |
| `order`      | YES on a lower level, NO on a higher one                      | $1                     |
| `range`      | A range and its two levels                                    | $1 or $2, by the sides |
| `every_no`   | NO on every outcome of which at most one can happen           | $1 less than it has    |
| `every_yes`  | YES on every outcome when one of them has to happen           | $1                     |

`assess` in `payout.ts` proves each group by itself: it goes through every place where the number can
lie, each strike included, and adds up what the group pays there. A tie is a case like any other.
Then it does the same for a number that is never published.

**How sure.** The three are never added together, in a document, on a page or in an answer.

- `sure`: the contract terms prove the amount, also at a tie and without a number.
- `nearly_sure`: a rare case can break it, and the gap says which one. Two reasons are common: Kalshi
  pays a price of its own when a game is called off, and the terms do not say how the number is rounded.
- `unconfirmed`: the scanner found the relation by the form of the contracts and nobody has read their
  rules. It is counted and never tried. The event's own word that its outcomes exclude each other
  is no proof.

**The declared list.** `families.ts` has one entry for each kind of number: its series, the files of the
contract terms that were read, the sentence of the contract, the rounding, and what is paid without a
number. An entry whose sentence or whose terms file no longer fits is not confirmed any more by itself.
To add one:

1. `pnpm --filter gap-scan survey` lists what is not declared, the most traded first.
2. Read the contract terms for the five things in the head of `families.ts`.
3. Write the entry and a case in `lines.test.ts`.
4. `pnpm --filter gap-scan past --series <series> --from <day>` checks every settled group against what was paid. It
   refuses a day after 5 December 2026. One group that paid less than its floor means that the entry is wrong.

Two contracts are on one number when their sentences are the same but for the strike. A sentence that names no year,
such as that of the gross domestic product, is the same in every quarter, so its number is that of its event alone.

Change an entry only with a new `version`. Every gap names the version that it was found with.

Every relation has one doubt that no rule takes away: Kalshi may review an outcome before it pays.

## What counts as a gap

- The cost is the price at the depth that is needed on every leg, and the taker fee of each leg's own
  series with its rounding. The size is what the smallest leg allows, and the one that makes the most.
- A book counts while Kalshi was heard within the last second on the same connection. A crossed, paused or
  old book makes no gap. What is ignored is counted, at most once a minute for each line and reason.
- A gap is written down with its legs, prices, depth, the age of each book, fees, profit, the money that is
  tied up, when it pays, when it opened and closed, and why. A fresh copy of its books is asked for at
  once: a gap that the copy does not show is counted as unconfirmed by Kalshi.
- The list of open contracts is read again every ten minutes. A gap goes on when its line got another contract, and
  ends when the rules of the line changed or one of its legs is gone.

## Tries on paper

Each gap that is not `unconfirmed` and pays within 7 days is tried with $100 and with $1,000, at two speeds:
`bot`, about what the bot needs (`DELAYS` in `record.ts`), and `slow`, about ten times as long. The orders
arrive one leg after another, and each is filled from the book as it stands when it arrives, up to the limit
that the gap had. What one try took is gone for the next one while that offer stands. When it has left the book, what
comes at its price is a new offer. It can be from the same maker, and after a real trade they might not have put it there.

A leg that was filled without the others is a lone leg. It is counted as sold at once at the bid, after
fees, and once the results are known also as held. **What was on offer is no proof of a fill**: others see
the same gap, and our order would have changed the book. `aDay` is the number to go by: whole groups less what lone
legs lost, for each day that was watched.

## Why it is like this

- **A program of its own, on the web server without the jobs.** Beside a bot or the recorder it would take processor
  time from what must not wait. In the web app it would end with every new version.
- **No order, not even behind a switch.** Whether such gaps can be filled is the question. A way to order would be
  a bot, and bots are built from a strategy and started from the Bots page.
- **The list is declared and not learned.** Contracts that look alike are often settled on another minute, another average
  or another source. One such pair loses more than many true ones bring.
- **Sure and nearly sure apart.** Together they would hide that one game that is called off can take back what
  hundreds of groups made.
- **Every gap is tried at two speeds.** Counting gaps says nothing of money: most of them are gone
  before an order arrives.

## Running it

It runs on the web app's server without the jobs (`KTRADER_JOBS` not `on`), from the image of the web app, as
`ktrader-gap-scan.service` with a hard bound: 0.8 of one processor, 1 GB, and the lowest share when the
web app wants the processor too. No bot and no recorder is on that server. `ktrader-web setup` puts it in
place, so an update of the web app does too. It starts again only when its own code is new.

It uses the web app's Kalshi key for a connection of its own, and only to read. Of the requests that the
account may make it takes two a second at most, a tenth.

- **Switch:** it is off until somebody switches it on: `/lab/gaps`, or `gap_scan_switch`. Off, it keeps no
  connection and no books.
- **Health:** `system_health`, under `jobs.gapScan`, and `gap_scan_read`. Late means that it is switched on and
  was not heard of for five minutes.
- **Log:** `docker logs` has nothing. `journalctl -u ktrader-gap-scan` on the server has one sentence for each thing.

| Setting                  | Value                                                                       |
| ------------------------ | --------------------------------------------------------------------------- |
| `GAP_SCAN_BOOKS`         | Books in all, 12000 when not set. The least traded lines are left out first |
| `GAP_SCAN_GUESSED_BOOKS` | Of them for relations that are not checked, 2000 when not set               |
| `GAP_SCAN_LIST_MINUTES`  | How often the list of open contracts is read, 10 when not set               |

They stand in `/etc/ktrader/web.env`. `pnpm --filter gap-scan load` replays recorded messages and prints what
a number of books takes of the processor and the memory.

**What is never watched:** Bitcoin's windows of 15 minutes or less, until the January test has run
(`packages/live/src/jobs/seal-series.ts` decides which those are), and series whose fee cannot be worked out.

## Data

Under `gap-scan/` in the document store, which one process writes. A run of a bot, the journal and a balance have none of it.
It is the super user's alone ([tenants.md](tenants.md)): the page, both capabilities and the route of the switch need `system`.

| Document              | What it holds                                                         |
| --------------------- | --------------------------------------------------------------------- |
| `switch.json`         | Whether it is wanted, since when and by whom                          |
| `status.json`         | How it stands, twice a minute, with the gaps that are open            |
| `days/<day>.json`     | Totals of a UTC day by relation, by how sure, and by purse and speed  |
| `log/<day>/<ms>.json` | Every gap that closed and every try, whole. A part every five minutes |
| `paper.json`          | The purses of the tries and what waits for its result                 |
