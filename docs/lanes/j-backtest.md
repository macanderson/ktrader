# Lane J: Backtest page

Files: `apps/web/app/(app)/backtest/**`, `apps/web/components/views/backtest.tsx`, `apps/web/lib/backtest/**` (new, with
its Web Worker), `apps/web/app/api/backtest/**`.

Read step 6 of `docs/handoff.md` first.

1. Controls to choose a rule and its settings, a period and a size, and to start and stop a run. `runBacktest` from
   `packages/core` runs in a Web Worker, so the page stays usable. Progress is shown while it runs.
2. Data comes from the published datasets (`packages/db`: `saveShard`, `publishDataset`), loaded in parts.
3. The newest weeks stay locked: `isLocked` decides, and the page says until when and why. A locked week can be opened
   once, with a rule that was committed before (`commitRule`, `findLockedTrial`). The server enforces this, not the page.
4. Every run is counted and stored with its settings. The result shows how many tries came before it and the margin
   that many tries need.
5. Results: cents a contract after fees with a margin by day, trades, the deepest fall, and the equity line as a chart
   with a table next to it.
6. Tests: the worker protocol, the lock (also against a changed clock and a second tab), the count of tries, and a
   browser test of one full run on sample data.
