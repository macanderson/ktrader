# Handoff

Where the project stands on 28 December 2026, and how to go on. Test results are
not in this public file. They are in the private bundle the owner has: start with
its `READ-ME-FIRST.md`.

## What is finished

Lint, types, 2,452 tests and the production build all pass.

| Part              | State                                                                                                                                                                                              |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core`   | Odds, fees, signals, sizing, flow tiers, rules, simulator, loss limits, the learner that decides each night how far to trust our own odds (`learning/trust.ts`), and the rule picker (`playbook/`) |
| `packages/kalshi` | Prices, trades, books, signing, order gateway. Public reads were tried live. Orders were only ever sent to the stand-in exchange in `src/testing`                                                  |
| `packages/live`   | The hub that joins all feeds, the stream to the browser, the loaders behind the learner and the picker                                                                                             |
| `packages/feeds`  | Kraken and Bitstamp, the index estimate, news and calendar                                                                                                                                         |
| `packages/db`     | 15 Neon tables and the document store. Never run against a real Neon or Blob store                                                                                                                 |
| `apps/web`        | All nine pages in the approved design, `/api/stream`, `/api/start`, the Web Worker with the engine. The pages still show nothing live: see step 1                                                  |
| `apps/bot`        | A skeleton. The engine, limits, simulator and gateway it needs are ready                                                                                                                           |

## Next steps, in order

1. **Live data in the pages.** `app/layout.tsx` renders `<LiveProvider live={{ state: "off" }}>`.
   Add a client component that feeds it from `useDesk`, `useAlerts` and `useOrders` in `@/lib/live`.
2. **Small gaps in the stream.** Send only the best 25 levels of a book (`hub.ts` sends all of them,
   about 170 MB an hour for an open page). Move `CompleteFrom` into `core/src/stream.ts` and give the
   `prints` event `completeFrom?`. Add `apps/web/vercel.json` with `supportsCancellation` for `/api/stream`.
3. **Jobs.** `/api/cron/minute`: run `advanceTrust` for `KXBTC15M` and `KXBTCD`, then `advancePlaybook`,
   until they return false or time is up; then predictions, outcomes and whale/retail rollups
   (`recordMinute` first, `flushJournal` second). `/api/cron/history`, `/archive` and `/scan` follow.
   Nothing on a timer may read Neon more often than `flushJournal` does.
4. **`GET /api/playbook`** and the card that says which rule is on duty. `components/playbook.tsx` is ready.
5. **Journal, Lab, Flow and News pages** on real data.
6. **Backtest page**: run `runBacktest` in a worker, keep the newest weeks locked until a rule is
   committed (`commitRule`, `findLockedTrial`, `isLocked`), count every try.
7. **Bot, paper only**: extend `OrderGateway` in `core/src/engine.ts` with `problem`, `start`, `stop`,
   `renew`, `onOrder` and `onHalt` (as `KalshiGateway` already has them); save each order before `place()`;
   default plan is the rule `learned-odds`. Then Kalshi's demo exchange. Real money stays off.
8. `/api/kalshi/check` should ask `can()` and use the vault instead of reading the key itself.

## Open findings from reviews that were cut short

- **Order limits** (`core/src/risk`): `checkOrder` lets an order through when its input is broken: no side,
  no id, no time in force, a negative size, a negative cost of the position, or an open order that reports
  more filled than it was for. Refuse all of these before the bot uses it. `isValidPrice` accepts 0 and 1.00.
- **Kalshi socket** (`kalshi/src/connection.ts`): with random interruptions, about 1 run in 180 ended with a
  wrong order book that was not marked as out of date (probe: seed 111, in the bundle under
  `scripts/skeptic-kalshi`). Must be found before anything trades on the books.
- **Simulator**: no look-ahead in 40,000 random cuts, and no fill better than the true price. The test with an
  unreliable exchange was not finished.
- `call-card.tsx` keeps prices up to 15 seconds old on the buttons for `no_quote`, `closing` and `just_opened`.
- `now.tsx` says "No trades yet" when the trades are merely unknown during an outage.
- `normalize.ts` `floorFrom`: prefer the strike in Kalshi's words when it differs from the number.

## Getting the data back

`data/` is git-ignored. With the data archive: unpack it into the repository root. Without it, the scripts
in `research/fetch` download everything again from public endpoints and continue where they stopped:
`kalshi_15m.py`, `kalshi_hourly.py`, `average.py` (official index), `quotes.py`, the others in that folder.
Run them with `uv run --with httpx --with pandas --with pyarrow --with scipy python …`.

- Kalshi's allowance is shared by everything on one address: 600 to start with, 200 more a second.
  Archived candles cost 50 a market, a page of trades or a chart 10. Stay below 40 a second.
- Batch candles reach back about 45 to 57 days. After that only the slower archive has them.
- Kalshi does not publish past order books. Whatever is not recorded live is lost.

## Traps

- 15-minute windows from 6 December 2026 and hourly contracts from 17 December 2026 are **sealed**. Do not
  load, plot or summarise them before the written test plan says so.
- Do not change `research/study/{adaptive,official,common,waiting,touch}.py` or `research/fetch/average.py`
  before the sealed weeks and the coin test have been run. Their checksums are in the test plans.
- Vercel's functions cannot hold the bot. It needs one always-on server near Kalshi (AWS Ohio).
- `pnpm exec` starts an install when it thinks the workspace changed. In a copy, call `node_modules/.bin/*`.

## Waiting for the owner

A Neon database and a private Blob store connected to the Vercel project (then one redeploy), `CRON_SECRET`,
a demo key, one click on each kind of contract link, a license, whether this repository stays public, and
merging pull request #1.
