# Handoff

Where the project stands on 28 December 2026, and how to go on. Test results are
not in this public file. They are in the owner's private repository,
`ktrader-data`: start with `notes/READ-ME-FIRST.md` and `notes/specs/README.md`
there.

The work is split into lanes. `docs/lanes/README.md` has the table of lanes, the
owner's decisions and the rules every lane follows.

## What is finished

Lint, types, 4,119 tests, the production build and 169 browser tests pass on `main`.

The deployed app is locked. The owner signs in with `OWNER_ACCESS_KEY` (`docs/architecture.md`, "The owner
lock"). Without that setting in Vercel the app shows "ktrader is locked" to everybody.

| Part              | State                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core`   | Odds, fees, signals, sizing, flow tiers, rules, simulator, the learner (`learning/trust.ts`), the rule picker (`playbook/`), order limits with a drawdown stop (`risk/`), the count of tries (`tries.ts`)                                                                                                                                                                                                              |
| `packages/kalshi` | Prices, trades, books, signing, order gateway. Public reads were tried live. Orders were only ever sent to the stand-in exchange in `src/testing`                                                                                                                                                                                                                                                                      |
| `packages/live`   | The hub, the stream to the browser, the scheduled jobs (`jobs/`), the sealed weeks (`jobs/seal.ts`), the recorder's jobs (`jobs/record/`)                                                                                                                                                                                                                                                                              |
| `packages/feeds`  | Kraken and Bitstamp, the index estimate, news and calendar                                                                                                                                                                                                                                                                                                                                                             |
| `packages/db`     | Neon tables, the document store, the private Blob store, the filter that leaves sealed markets out (`left-out.ts`)                                                                                                                                                                                                                                                                                                     |
| `apps/web`        | Now, Levels, Flow, Markets, Backtest, News, Journal, Lab and Bot on live and stored data. The scheduled jobs under `/api/cron`. The Bot page reads the bot's documents and writes arm, disarm, stop, limits and cleared orders to its control document. It places no order. Settings under `/settings`, from the account menu: bankroll, size, alerts, theme and profile (`docs/architecture.md`, "The settings area") |
| `apps/recorder`   | Two ways to run it. On a server: `apps/recorder/README.md` and `docs/recorder-on-aws.md`. On Vercel, as overlapping shifts: `docs/recorder-on-vercel.md`                                                                                                                                                                                                                                                               |
| `apps/bot`        | The paper bot (`docs/bot.md`): one trader for paper and for Kalshi's demo exchange, every order through `checkOrder`, a frozen rule with a checksum, a chained signal log, shifts with a lease. Real money is not connected                                                                                                                                                                                            |

## Next steps, in order

1. **Run the paper bot** on a small server in AWS: `docs/bot-on-aws.md` has the steps. The code and the
   template are ready, and nothing exists in AWS yet. Then the demo exchange, which needs a demo key and was only ever tried against the stand-in.
   It trades the learned odds in every minute that qualifies (`docs/bot.md`, "Buying in turns"), on paper
   only. On the demo exchange it needs another rule. Freeze the rule before the first day that counts.
2. **Move the recorder to AWS**, with the second copy in S3: `docs/recorder-on-aws.md` has the steps.
   The code and the template are ready, and nothing exists in AWS yet. Until the switch the shifts on
   Vercel record: work through "Check on first deployment" in `docs/recorder-on-vercel.md`.
3. **The strategy tests** in `ktrader-data/notes/specs`. Each has a plan written before its data was
   opened, and every try goes into `LEDGER.md`. Two tests wait for dates: the coin test and the sealed
   weeks.
4. **17 January 2027.** Run the sealed-weeks test from `ktrader-data/notes/specs/SEALED-WEEKS-PLAN.md`,
   with the rule as it was frozen. The owner opened these weeks in the app on 28 December 2026, so it is
   no longer a blind test. Say so in its report.
5. `/api/kalshi/check` should ask `can()` and use the vault instead of reading the key itself.

## Not proven

- Nothing ran against the real Neon database or the real Blob store from a development machine. The
  jobs run in production, and nobody has read their logs yet.
- The recorder has never recorded from the real Kalshi. Its README lists 13 assumptions to check on the
  first run, among them the names of the other coins' indexes.
- The recorder on Vercel has never run on a deployment. Its cost is not measured: by design about
  114,000 Blob writes and 53 function-hours a day. Whether Vercel keeps a socket open for 11 minutes,
  call after call, is not known.
- The template, the script and the S3 store for AWS never ran against real AWS. CI builds the image and
  tests the store against a stand-in.
- The same goes for the bot's template and script. CI builds its image and checks that it refuses to start
  without its keys. The handover during an update is tested with made-up time, not with two containers.
- That a ping keeps prices young in a quiet market is tested against stand-ins, not against the real Kalshi.
- The kept reading of the Flow history (`use cache: remote`) has only run without a database.
- `lossStop` is covered by unit tests only, not by the test with the unreliable exchange.
- The owner lock was tried on Vercel in production only: it refuses a wrong key and the owner's key signs
  in. No preview was tried. The state without a key is proven with `VERCEL=1 next start` and with a bare
  `next start`, not on a real deployment.
- Saving settings to an account never ran against the real Neon database. Its tests use Postgres inside the
  test process. On the deployed app, change the bankroll, then open ktrader in a second browser: it should
  show the same amount.
- A plan that leaves a setting out exists in the code and in the gallery only: the owner may use everything.
- The Bot page never ran against a real bot, Vercel Blob or Neon. Its tests use an in-memory store and
  documents written by the database package's own writers.
- The bot never traded against live Kalshi prices, and `apps/bot/src/main.ts` was started once by hand
  and has no test. The demo exchange is proven against the stand-in only.

## Open doubts

- Profit by day depends on the order in which fills are booked.
- A stopped backtest run is not counted as a try. A locked look is used up when it starts, not when it
  ends.
- `runBacktest` has no progress hook and takes no period.
- Flow says "Live prices are not connected" in its page title when prices are off, and the Journal's
  note about held-back weeks is in UTC while Flow's is in New York time.
- The Markets tables redraw every second, and their quotes can be up to 15 seconds old.
- On a server, `Contracts.lose` writes no second gap while a whole gap is open. Shifts on Vercel do.
- Do not run the server recorder and the shifts into the same Blob store, except for the switch in
  `docs/recorder-on-aws.md`, which starts at the first hour of a day.
- The owner lock has no rate limit: a wrong key costs half a second and nothing more. The key is at
  least 32 characters, so guessing is not practical. One session cannot be ended alone; a new key ends all.
- A Vercel variable in a local env file (`vercel env pull` may write `VERCEL` or `VERCEL_ENV`) shuts
  `pnpm dev` until a key is set or the lines are removed.
- The Bot page cannot choose the rule, the mode or whether a stop sells what the bot holds. It arms the
  plan the control document holds, and the default plan when there is none.
- The list of commands is in file storage (`bot/<userId>/commands/<YYYY-MM>.json`), not in the database.
  A refused request from another account is not written to it.
- The signal log's chain shows tampering but is not a signature. Keep its head somewhere else from time
  to time.
- `normalize.ts` `floorFrom`: prefer the strike in Kalshi's words when it differs from the number.

## Getting the data back

`data/` is git-ignored. `ktrader-data` holds it: `./restore.sh <path to this repository>` puts it back.
Without it, the scripts in `research/fetch` download everything again from public endpoints and continue
where they stopped. Run them with `uv run --with httpx --with pandas --with pyarrow --with scipy python …`.

- Kalshi's allowance is shared by everything on one address: 600 to start with, 200 more a second.
  Archived candles cost 50 a market, a page of trades or a chart 10. Stay below 40 a second. The jobs
  and the recorder's shifts plan with 38 between them (`packages/live/src/jobs/kalshi.ts`).
- Batch candles reach back about 45 to 57 days. After that only the slower archive has them.
- Kalshi does not publish past order books. Whatever is not recorded live is lost.

## Traps

- Nothing is held back in the app any more. The owner opened the hourly contracts and the 15-minute
  windows from 6 December 2026 on 28 December 2026. Do not use what they show to change the 15-minute
  rule before its test, which is still due on 17 January 2027. In `research/study` the windows stay out
  until then: `HOLDOUT_15M` and `HOLDOUT_HOURLY` in `common.py` stay as they are, because that file is frozen.
- Do not change `research/study/{adaptive,official,common,waiting,touch}.py` or `research/fetch/average.py`
  before the sealed weeks and the coin test have been run. Their checksums are in the test plans.
- Deribit's options data is for research only. It is never an input to a trading rule or a page.
- A bot that trades real money should be one always-on process near Kalshi. The bot never runs inside the
  web app.
- Tests that measure time on the wall clock fail on a busy machine. Count processor time, or wait for
  the event itself.
- `pnpm exec` starts an install when it thinks the workspace changed. In a copy, call `node_modules/.bin/*`.

## Waiting for the owner

- An AWS account of its own for the recorder, and three parameters in it: `docs/recorder-on-aws.md`.
  Until the switch there is one copy of each recording, in the first Blob store.
- Four parameters in that account for the bot, and its stack: `docs/bot-on-aws.md`.
- One look at the cron logs in Vercel: `/api/cron/minute` should answer 200 every minute.
- A key for Kalshi's demo exchange, for the paper bot.
- One click on each kind of contract link, and a license for the repository.
