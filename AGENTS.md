# ktrader: working agreements

Real-time signal terminal for Kalshi's Bitcoin contracts: the 15-minute up/down
markets and the hourly price-level ladders. It shows signals, links to the
contract, backtests rules and can run one through a separate, guarded bot.

New here? Start with `docs/handoff.md`: what is finished, what is not, and what comes next.
Read `docs/architecture.md` before changing how parts talk to each other.

## Layout

| Path              | What lives there                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------- |
| `apps/web`        | Next.js 16 App Router: UI, Route Handlers, scheduled jobs, the Web Worker that runs the engine          |
| `apps/bot`        | The trading process. Paper by default                                                                   |
| `apps/recorder`   | The recorder. Writes down order books, trades and the index as they happen. Only reads                  |
| `packages/core`   | The engine. Pure and deterministic: odds, fees, signals, flow, learning, rules, simulator, limits       |
| `packages/kalshi` | Kalshi wire types and parsers, tickers, deep links, signing, REST and socket clients, order gateway     |
| `packages/feeds`  | Exchange adapters, the index estimate, news and calendar sources                                        |
| `packages/live`   | The hub that joins Kalshi and the exchanges into one stream of `LiveEvent`s                             |
| `packages/db`     | Neon tables, the private Blob store, `getViewer()`                                                      |
| `packages/ui`     | `src/components`: shadcn/ui primitives written by the CLI. `src/kit`: components built for this project |
| `research/`       | Python: data download, studies, model fitting. `data/` is git-ignored                                   |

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

- **Secrets.** Never commit keys, `.env` files or anything under `data/`. The
  repository is public. API keys are read from server-side environment
  variables only and never reach the browser.
- **Access.** Use documented public APIs only. Do not scrape kalshi.com and do
  not work around rate limits, geo-blocks or bot protection.
- **Price sources.** Use Kraken, Bitstamp and the official index that Kalshi relays,
  for the owner's own trading only.
  Never use market data from Coinbase, Gemini, Crypto.com or Bullish: their terms
  rule out indexes, fair values, derived works or trading algorithms built on it.
  Deribit's public options data may be used for research only (the owner's decision
  of 28 December 2026). It is never an input to a trading rule or a page.
- **Kalshi's data.** It is for the account holder's own trading. Do not commit it,
  republish it or show it to anyone else.
- **Orders.** Only `apps/bot` may place one, and only through an `OrderGateway`
  behind the limits in `packages/core/src/risk`. The web app never does. Real
  money needs `BOT_ALLOW_LIVE=true` in the bot's environment and a fresh arm by
  the owner. Never place a real order in a test, a script or a check.
- **Determinism.** `packages/core` never reads the clock, a random source, the
  network or the DOM. Time and randomness are arguments. Lint enforces this.
- **Numbers.** Every probability, edge or size shown to the user is computed in
  `packages/core` and covered by a test. Prices, quantities and cash are
  integers (`units.ts`: 1/10,000 dollar, 1/100 contract, 1/1,000,000 dollar),
  never floating-point dollars. Prices are YES prices unless named otherwise.
- **No look-ahead.** A feature used for a prediction at time t may only use
  data with a timestamp at or before t. Tests guard the boundary.
- **Ownership.** Rows that belong to a person carry `user_id`, and every query
  for one takes a viewer.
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
