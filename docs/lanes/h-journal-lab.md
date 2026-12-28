# Lane H: Journal, Lab and the playbook card

Files: `apps/web/app/journal/**`, `apps/web/app/lab/**`, `apps/web/app/api/playbook/**`,
`apps/web/components/views/{journal,lab}.tsx`, `apps/web/components/playbook-card.tsx` (new), `apps/web/lib/records.ts`.

Both pages pass `data={null}` today. Fill them from the readers the jobs lane wrote (`docs/jobs.md`).

1. Journal: every prediction with its result, the hit rate by how sure the app was, and the rollups by order size. Each
   query takes a viewer.
2. Lab: the nightly learner's weights by part of the window, their history, and the score lines (`ScoreLine[]`).
3. `GET /api/playbook` and a card on the Now page: which rule is on duty, why, since when, and how each rule did on
   paper. Shapes are in `packages/core/src/playbook`.
4. Sealed weeks stay shut: no score, rollup or chart may include a Bitcoin 15-minute window from 6 December 2026 before
   17 January 2027. The owner opened the hourly contracts on 28 December 2026. The page says that these days are held
   back and until when. The readers decide this on the server, and a test proves it with a moved clock.
   Later on 28 December 2026 the owner opened the 15-minute windows too, so nothing is held back any more.
5. Empty and failed states say what is missing and what to do. Loading uses the kit's skeletons.
6. Browser tests with stored sample data at a phone and a desktop size, with axe checks.
