# Lane E: the scheduled jobs

Files: `apps/web/app/api/cron/**`, `apps/web/vercel.json`, `packages/live/src/jobs/**`, `docs/jobs.md`.

1. `/api/cron/minute`: `advanceTrust` for both series, then `advancePlaybook`, until they are done or time is up. Then
   this minute's predictions, the results of settled contracts and the rollups by order size: `recordMinute` first,
   `flushJournal` second. Nothing on a timer reads Neon more often than `flushJournal` does.
2. `/api/cron/history`, `/archive` and `/scan`, each written down in `docs/jobs.md`.
3. News and calendar on a timer, stored for the News page.
4. One documented reader for each thing the jobs write, for the pages of phase 2.
5. Every job checks `CRON_SECRET`, is safe to run twice, stops before the time limit and works without Neon or Blob.
