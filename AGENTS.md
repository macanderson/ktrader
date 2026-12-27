# ktrader: working agreements

Real-time signal terminal for Kalshi's Bitcoin contracts: the 15-minute up/down
markets and the hourly price-level ladders. It shows signals and links to the
contract. It never places orders.

## Layout

| Path              | What lives there                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------- |
| `apps/web`        | Next.js 16 App Router: UI, Route Handlers, the Web Worker that runs the engine                          |
| `packages/core`   | The engine. Pure and deterministic: probability models, signals, flow analytics, online learning        |
| `packages/kalshi` | Kalshi wire types and parsers, ticker grammar, fees, deep links, request signing                        |
| `packages/feeds`  | Public exchange adapters and the index estimate built from them                                         |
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

## Rules

- **Secrets.** Never commit keys, `.env` files or anything under `data/`. The
  repository is public. API keys are read from server-side environment
  variables only and never reach the browser.
- **Access.** Use documented public APIs only. Do not scrape kalshi.com and do
  not work around rate limits, geo-blocks or bot protection.
- **No orders.** Signals and deep links only.
- **Determinism.** `packages/core` never reads the clock, a random source, the
  network or the DOM. Time and randomness are arguments. Lint enforces this.
- **Numbers.** Every probability, edge or size shown to the user is computed in
  `packages/core` and covered by a test. Prices are integers (tenths of a
  cent) inside the engine, never floating-point dollars.
- **No look-ahead.** A feature used for a prediction at time t may only use
  data with a timestamp at or before t. Tests guard the boundary.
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
