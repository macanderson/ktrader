# ktrader: working agreements

Real-time signal terminal for Kalshi's Bitcoin contracts: the 15-minute up/down
markets and the hourly price-level ladders. It shows signals, links to the
contract, backtests rules and trades the strategies its owner assigns through a
separate bot, with real money or on paper.
Today it serves its owner. It is becoming a paid product for many customers.

New here? If there is a `handoff/` folder, start with `handoff/README.md`: what is unfinished and what comes next.
Read `docs/architecture.md` before changing how parts talk to each other: it
describes what runs today. Read `docs/platform.md` before any work for customers:
accounts, access, prices, contract types, strategies, the engine, the stream or
customers' bots.

## Layout

| Path                            | What lives there                                                                                                                                                                 |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`                      | Next.js 16 App Router: UI, Route Handlers, scheduled jobs, the Web Worker that runs the engine. Sign-in, checkout and admin for customers                                        |
| `apps/engine`                   | Market work on AWS: reads Kalshi and the price sources once, runs every model, saves and publishes signals                                                                       |
| `apps/stream`                   | Sends each signed-in customer the signals they pay for, as server-sent events                                                                                                    |
| `apps/bot`                      | The trading process: one bot with real money and one on paper. For customers: workers that each run many bots, one isolated trader per bot                                       |
| `apps/recorder`                 | The recorder. Writes down order books, trades and the index as they happen. Only reads                                                                                           |
| `packages/core`                 | The engine's math. Pure and deterministic: odds, fees, signals, flow, learning, rules, simulator, limits. `src/platform`: shared types, access, prices, profit share, allocation |
| `packages/contracts`            | The registry and loader of contract types, with one sample contract type and one sample strategy                                                                                 |
| `packages/kalshi`               | Kalshi wire types and parsers, tickers, deep links, signing, REST and socket clients, order gateway                                                                              |
| `packages/feeds`                | Exchange adapters, the index estimate, news and calendar sources                                                                                                                 |
| `packages/live`                 | The hub that joins Kalshi and the exchanges into one stream of `LiveEvent`s                                                                                                      |
| `packages/db`                   | Neon tables, row-level security, the private Blob store, `getViewer()`                                                                                                           |
| `packages/billing`              | Stripe: checkout, subscriptions, invoices and payment events                                                                                                                     |
| `packages/vault`                | Customers' Kalshi keys: encrypting for the web app, decrypting for the bot only                                                                                                  |
| `packages/ui`                   | `src/components`: shadcn/ui primitives written by the CLI. `src/kit`: components built for this project                                                                          |
| `packages/platform-tests`       | Tests that need several parts of the platform at once                                                                                                                            |
| `infra`                         | The AWS setup as code (AWS CDK). A project of its own, outside the pnpm workspace                                                                                                |
| `handoff/`                      | Open work only. May be missing: see "Docs and handoff" below                                                                                                                     |
| `research/`                     | Python: data download, studies, model fitting. `data/` is git-ignored                                                                                                            |
| `macanderson/ktrader-contracts` | A private repository: ktrader's own contract types, models and strategies, published as a private package                                                                        |
| `macanderson/ktrader-data`      | A private repository: research data and results, permissions, legal questions, customer matters                                                                                  |

The first phase of the platform adds the folders above that are not there yet.

## Commands

```bash
pnpm install
pnpm check        # lint + type-check + unit tests, all workspaces
pnpm build        # production build of the web app
pnpm dev          # dev server
```

In scripts and CI pass `--ui=stream` to turbo. Run `build` and `typecheck` as
separate invocations (they race on `apps/web/.next`).

**Agents do not run these on the owner's machine.** Many sessions share one
16 GB laptop. Push the branch and let CI run lint, type-check, tests and build
(`.github/workflows/ci.yml`), then read the result there. Never skip a check:
say it is waiting for CI. Python studies run on GitHub too, through the `Study`
workflow in the private `ktrader-data` repository, not with `uv run` here. The
top of its `study.yml` has the commands. One exception: the run that opens the
sealed weeks, which follows its own plan.

## Rules

- **Docs and handoff.** `docs/` holds what stays true: how things work, how to run them, the design and the brand.
  No status, dates of progress, to-do lists, first-run results or test counts. Those go to `handoff/`, which the owner may
  delete at any time. So nothing outside it may link to it or need it, and a rule or a warning never lives only there.
  Delete an item from `handoff/` in the pull request that finishes it. Finished plans are deleted, not kept.
  An agent's own handoff note is something else: see "Saved work".
- **Decisions.** Read the decision records (ADRs) before you design something:
  `node scripts/adr.mjs list`. One that is accepted binds you. Record every decision of
  the owner, and every one of your own that is costly to undo, in the pull request that
  carries it out: `node scripts/adr.mjs new "Title"`. Never pick a number yourself. A
  record on `main` is never changed or deleted: `node scripts/adr.mjs supersede 7 "Title"`.
  A record keeps its date and status, unlike the rest of `docs/`. A decision that may not
  be public goes to `macanderson/ktrader-data`. `docs/adr/0001-record-decisions-as-adrs.md`
  says when one is needed. A reviewer asks for the record that is missing. Copy this
  rule into the prompt of every agent you start.
- **Secrets.** Never commit keys, `.env` files or anything under `data/`. The
  repository is public. ktrader's own API keys are read from server-side
  environment variables only. A customer's Kalshi key is kept encrypted through
  `packages/vault`: the web app may encrypt it, only `apps/bot` may decrypt it. No
  key is ever sent to a browser or written to a log.
- **Public files.** Never put customers' data, AWS account numbers, prices before
  they are on sale, legal advice or a security weakness that is still open into
  this repository, a pull request or a CI log. Permissions, legal questions and
  customer matters go to `macanderson/ktrader-data`. ktrader's paid models and
  strategies go to `macanderson/ktrader-contracts`.
- **Saved work.** An agent can stop at any minute, and an agent on another account
  has to finish the work. Commit after each step, and at least every 10 minutes
  while files change. A message that begins with "WIP:" is fine. Read the diff, then
  push. Keep one handoff note. Write it before the first edit, after each step,
  before each long wait and at the end. The note says what is done, what comes next
  and what the code does not show. It ends with a prompt that another agent can start
  from. Notes go to the branch `handoff` of `macanderson/ktrader-data`, never into
  this repository. `HOW.md` on that branch shows the form. On the owner's machine the
  branch is the folder `~/Projects/ktrader-handoff`. Copy this rule into the prompt of
  every agent you start.
- **Public APIs.** Use documented public APIs only. Do not scrape kalshi.com and do
  not work around rate limits, geo-blocks or bot protection.
- **Source rights.** Data from Kalshi or a price source, and any number worked out
  from it, goes to a customer only when the source rights table allows that use
  and names the document that says so. No row means no: the data is then for the
  owner alone, and customers get practice data. Code checks this with
  `rightsProblem`. Never commit Kalshi's data, and never republish it
  without that right.
- **Launch gates.** They are about customers and never about the owner's own account.
  Signals, bots and profit share for customers are off until an
  operator opens each gate with its evidence. The server checks the gate. Never
  open one in a migration, a default, a script or a test against real storage.
- **Price sources.** Use Kraken, Bitstamp and the official index that Kalshi relays,
  within their source rights.
  Never use market data from Coinbase, Gemini, Crypto.com or Bullish: their terms
  rule out indexes, fair values, derived works or trading algorithms built on it.
  Deribit's public options data may be used for research only (the owner's decision
  of 28 December 2026). It is never an input to a trading rule or a page.
- **Orders.** Only `apps/bot` may place one, through an `OrderGateway`. The web app
  never does. The owner's bot trades exactly what the owner's settings and the
  assigned strategy say, with real money and on paper: the owner starts it, and no
  limit, ceiling, switch or gate of the code's own stands in between (the owner's
  decision of 29 December 2026). Do not add one, and do not add texts that argue
  against real money. Say plainly what a strategy made in its tests and how sure
  that is. For a customer the bot trades only with that customer's key, that
  customer's start and an open bots gate. When the start, the access or the gate
  ends, it opens nothing new and may only close what the customer holds. Never place
  a real order in a test, a script or a check.
- **The owner's choices.** Never add a limit, a lock, a waiting time, a warning or a text whose purpose is to
  protect the owner from the owner's own choices, and remove one where you find it (the owner's decision of
  30 December 2026). Sizes and limits that the owner sets are the owner's settings, and they follow the account
  as it grows. Data is held back from a study only to keep a test fair, and the docs say which test and until when.
- **Access.** `isAllowed` in `packages/core/src/platform/access.ts` is the only rule
  for what an account may use. Do not decide it anywhere else.
- **Determinism.** `packages/core` never reads the clock, a random source, the
  network or the DOM. Time and randomness are arguments. Lint enforces this. The
  models of contract types follow the same rule.
- **Numbers.** Every probability, edge or size shown to the user is computed in
  `packages/core` or by a contract type's model, and covered by a test. Prices,
  quantities and cash are integers (`units.ts`: 1/10,000 dollar, 1/100 contract,
  1/1,000,000 dollar), never floating-point dollars. Prices are YES prices unless named otherwise.
- **No look-ahead.** A feature used for a prediction at time t may only use
  data with a timestamp at or before t. Tests guard the boundary.
- **Ownership.** Rows that belong to a customer carry `account_id` and have
  row-level security, and every query for one takes a viewer. The account comes
  from the session, never from a request. Older tables keep `user_id` until the
  owner's data has moved to an account.
- **Contract types.** Only a contract type's own folder names a Kalshi series. Code
  from before the platform still does, until it has moved there.
- **Performance numbers.** A backtest or paper result shown to a customer or in
  public carries the notice of CFTC Rule 4.41 right beside it.
- **Tests.** Every behaviour gets one. Never weaken, skip or delete a test to get
  green. Use the stand-ins the packages have (`src/testing`, `?practice` in the web
  app, `memoryStore()`). Do not measure wall-clock time: count processor time, or
  wait for the event itself.
- **Frozen research files.** Some files under `research/` may not change until two
  tests have run. `research/README.md` lists them.
- **Words for people.** Pages, errors, comments, docs and commit messages: plain
  words, short sentences, sentence case, verbs on buttons, one name per thing, no
  exclamation marks. An error says what went wrong and what to do now.
- **UI primitives.** Add them with `pnpm dlx shadcn@latest add <name> -c apps/web`.
  Do not hand-edit `packages/ui/src/components`; extend in `src/kit` with `cva`.
- **Accessibility.** Up and down are never colour alone: add a sign, an icon or
  a word. Numbers use tabular figures.
- **TypeScript.** Strict, no `any`. Relative imports inside packages are
  extensionless. Use `import type` for types.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
