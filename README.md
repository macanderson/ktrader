<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/readme/banner-dark.png">
    <img src="docs/brand/readme/banner-light.png" alt="ktrader. The price is wrong. Signals and bots for Kalshi." width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/macanderson/ktrader/actions/workflows/ci.yml"><img src="https://github.com/macanderson/ktrader/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status"></a>
</p>

<p align="center">
  <a href="#local-development"><strong>Local development</strong></a> ·
  <a href="#system-map">System map</a> ·
  <a href="#code-map">Code map</a> ·
  <a href="#commands">Commands</a> ·
  <a href="#documentation">Documentation</a>
</p>

ktrader watches Kalshi's short contracts, asset class by asset class: 15-minute
up/down markets and hourly price levels on coins. Contracts on stock indexes and
other prices have a page so far, and no odds.
ktrader works out its own odds, compares them with Kalshi's
price and takes off the costs. What's left is the edge. When there isn't enough
left, ktrader says wait.

It also writes down every prediction next to its real result, tests trading
rules on past prices, and trades the strategies you choose through a separate bot,
with real money or on paper.

> [!NOTE]
> ktrader serves one owner today. The version for many customers is being built.
> The bot trades nothing until you start it. Real money needs your own Kalshi key.

## How a call is made

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/readme/verdict-dark.png">
  <img src="docs/brand/readme/verdict-light.png" alt="Four steps with made-up numbers. Our first odds are 65%. Moving Kalshi's 51 cent price toward them gives our odds, 58%. Costs take 2 cents. The edge is 5 cents." width="100%">
</picture>

The code for each step is in `packages/core/src`: `pricing/` for the first odds,
`learning/trust.ts` for how far to trust them, and `decide.ts` for the costs and
the answer.

## Local development

You need [Node.js 26](https://nodejs.org) (`.nvmrc`) and Git. You don't need a Kalshi
account, a database or any keys.

**1. Get the code**

```bash
git clone https://github.com/macanderson/ktrader.git
cd ktrader
```

**2. Install**

The first line installs the pnpm version this repository uses.

```bash
npm install --global "$(node -p 'require("./package.json").packageManager')"
pnpm install
```

**3. Start the web app**

```bash
pnpm --filter web dev
```

**4. Open it**

| Address                                                     | What you see                                                       |
| ----------------------------------------------------------- | ------------------------------------------------------------------ |
| [localhost:3000/?practice](http://localhost:3000/?practice) | Made-up prices. Needs no keys. Start here                          |
| [localhost:3000](http://localhost:3000)                     | Real prices from Kalshi's public endpoints, read every few seconds |
| [localhost:3000/kit](http://localhost:3000/kit)             | The component gallery, with sample data                            |

The app is open on your machine in development. A production build is locked
until you set a key, as the settings below explain.

### Optional settings

Each setting switches on one more part. The app shows what is missing and what it
would add. Put them in `apps/web/.env.local`, which Git ignores:

```ini
# Prices the moment they change. For the bot also real orders: that takes a key that may trade.
KALSHI_API_KEY_ID=
KALSHI_PRIVATE_KEY=

# The permanent journal, saved rules and bot history: Postgres 16 or later. Make its tables first, see below.
DATABASE_URL=

# Lets you call the scheduled jobs under /api/cron.
CRON_SECRET=

# Signs you in to a production build. At least 32 characters.
OWNER_ACCESS_KEY=
```

- **Database:** the app never makes or changes a table. Do that before you start
  it, and again after a pull that brings a migration, with a login that owns the
  database and may make roles:
  `DATABASE_OWNER_URL=<connection string> pnpm --filter bot exec tsx ../../packages/db/scripts/migrate.ts`
- **Private key:** put it on one line, with `\n` for each line break.
- **Files:** without a bucket or a Blob store, development keeps its files in
  `data/documents/`. Git ignores that folder too.
- **Production build on your machine:** set `OWNER_ACCESS_KEY`, or start it with
  `OWNER_LOCK=off`.
- **Locked in development:** `vercel env pull` can write `VERCEL` or
  `VERCEL_ENV` into the file. Remove those lines to open the app again.

Never commit a key. This repository is public. The
[full list of settings](docs/architecture.md#environment-variables) covers the
bot too.

### The bot

The bot is a program of its own. It starts switched off and trades with practice
money. The Bot page in the web app turns it on.

```bash
pnpm --filter bot dev
```

Without a Kalshi key its prices can be too old, and it then refuses to trade. To
give it one, put `KALSHI_API_KEY_ID` and `KALSHI_PRIVATE_KEY` in `apps/bot/.env`
and start it like this:

```bash
pnpm --filter bot exec node --env-file=.env --import tsx src/main.ts
```

Read [docs/bot.md](docs/bot.md) before you change its settings.

## System map

This is what runs today, and where the data goes.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/readme/system-dark.png">
  <img src="docs/brand/readme/system-light.png" alt="Kalshi, Kraken and Bitstamp feed the live hub. The hub feeds the web server, the scheduled jobs and the bot. The web server streams to the browser. The jobs, the bot and the recorder write to storage. The recorder reads the sources itself. Only the bot sends orders to Kalshi." width="100%">
</picture>

- **The browser does the math for its own page.** A Web Worker, a background
  thread in the browser, runs the engine and hands the page finished numbers.
- **The web app never places an order.** It writes a command to storage, and the
  bot reads it. Every order passes the limits in `packages/core/src/risk` first.
- **The recorder only reads.** Kalshi doesn't publish past order books, so what
  isn't recorded is lost.
- **The app runs without storage.** It then keeps less, and says so.

## Code map

This is a [pnpm](https://pnpm.io) workspace, built with
[Turborepo](https://turborepo.com). Code imports only from layers below its own,
and `packages/core` imports no other part of ktrader. The one exception: the web
app also runs the recorder in short shifts.

| Layer        | Workspaces                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Programs     | `apps/web`, `apps/bot`, `apps/engine`, `apps/stream`, `apps/recorder`, `apps/cli`, `apps/stella`                                      |
| Shared parts | `packages/ui`, `packages/live`, `packages/contracts`, `packages/capabilities`, `packages/agent`, `packages/billing`, `packages/vault` |
| Connections  | `packages/kalshi`, `packages/feeds`, `packages/db`                                                                                    |
| Engine       | `packages/core`                                                                                                                       |

[`packages/eslint-config/boundaries.js`](packages/eslint-config/boundaries.js) says for each one what
it may import. `apps/tape` is written in Go and stands outside the workspace.

### Where to make a change

| To change                               | Go to                                                                                               |
| --------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Odds, fees, sizes or any other number   | [`packages/core/src`](packages/core/src)                                                            |
| A trading rule                          | [`packages/core/src/rules`](packages/core/src/rules)                                                |
| The backtest simulator                  | [`packages/core/src/sim`](packages/core/src/sim)                                                    |
| A page                                  | [`apps/web/app`](apps/web/app) and [`apps/web/components/views`](apps/web/components/views)         |
| A setting on the settings pages         | [`apps/web/lib/settings/registry.ts`](apps/web/lib/settings/registry.ts)                            |
| A button, chart or color                | [`packages/ui/src/kit`](packages/ui/src/kit) and [`packages/ui/src/styles`](packages/ui/src/styles) |
| How ktrader talks to Kalshi             | [`packages/kalshi/src`](packages/kalshi/src)                                                        |
| An exchange, the index or a news source | [`packages/feeds/src`](packages/feeds/src)                                                          |
| A scheduled job                         | [`packages/live/src/jobs`](packages/live/src/jobs)                                                  |
| A database table                        | [`packages/db/src/schema.ts`](packages/db/src/schema.ts)                                            |
| When the bot trades and stops           | [`apps/bot/src/trader.ts`](apps/bot/src/trader.ts)                                                  |
| The AWS setup for the platform          | [`infra`](infra), a project of its own                                                              |
| A study in Python                       | [`research`](research)                                                                              |

## Commands

| Command                            | What it does                                           |
| ---------------------------------- | ------------------------------------------------------ |
| `pnpm --filter web dev`            | Starts the web app                                     |
| `pnpm --filter bot dev`            | Starts the bot, and restarts it when its code changes  |
| `pnpm dev`                         | Starts the web app, the bot, the engine and the stream |
| `pnpm check`                       | Runs lint, type checks and unit tests everywhere       |
| `pnpm --filter @ktrader/core test` | Runs the unit tests of one package                     |
| `pnpm build`                       | Builds the web app for production                      |
| `pnpm --filter web e2e`            | Builds the app and tests it in a real browser          |
| `pnpm format`                      | Formats every file                                     |

Run `pnpm check` and `pnpm build` one after the other, because they use the same
build folder. Before the first browser test, install its browser:

```bash
pnpm --filter web exec playwright install chromium
```

[CI](.github/workflows/ci.yml) runs lint, type checks, all tests and the build for a pull request,
as far as its files can change their result: `node .github/ci/plan.mjs` says what is due.

## House rules

[AGENTS.md](AGENTS.md) has all of them, for people and coding agents. These come
up most:

1. **Every number is computed in `packages/core` and has a test.** Pages only
   show numbers.
2. **The engine never reads the clock.** Time and randomness are passed in, so
   the same input always gives the same answer.
3. **Prices, quantities and cash are whole numbers.** They count small units,
   such as 1/10,000 of a dollar, so nothing is lost to rounding.
4. **No looking ahead.** A prediction uses only what was known at that moment.
5. **Up and down are never color alone.** Add a plus or minus, an icon or a word.

## Documentation

| Document                             | What it covers                                        |
| ------------------------------------ | ----------------------------------------------------- |
| [Architecture](docs/architecture.md) | How the parts work together today                     |
| [Platform](docs/platform.md)         | The design for many customers                         |
| [Bot](docs/bot.md)                   | Settings, limits, commands and what the tests prove   |
| [Agent](docs/agent.md)               | The in-app agent, MCP, the command line and its rules |
| [Reports](docs/reports.md)           | The statement of the account at Kalshi, and its PDF   |
| [Scheduled jobs](docs/jobs.md)       | The scheduled jobs and when they run                  |
| [Running it](docs/operations.md)     | What watches what, and what to do when it fails       |
| [After a loss](docs/restore.md)      | How the database and the documents come back          |
| [Recorder](apps/recorder/README.md)  | What is recorded, and how to run it                   |
| [Decisions](docs/adr/README.md)      | What was decided, why, and what was turned down       |
| [Brand](docs/brand/README.md)        | Logo, colors, voice and templates                     |

## License

This repository has no license yet. You can read the code, but you don't have
permission to reuse it.

---

<sub>18+ only. Trading can lose money, including all you put in. Past results don't
tell you what comes next. ktrader is not part of Kalshi and doesn't give
financial advice.</sub>
