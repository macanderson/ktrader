# Lane H: Journal, Lab and the playbook card

Files: `apps/web/app/(app)/journal/**`, `apps/web/app/(app)/lab/**`, `apps/web/app/api/playbook/**`,
`apps/web/components/views/{journal,lab}.tsx`, `apps/web/components/playbook-card.tsx` (new), `apps/web/lib/records.ts`.

Both pages pass `data={null}` today. Fill them from the readers the jobs lane wrote (`docs/jobs.md`).

1. Journal: every prediction with its result, the hit rate by how sure the app was, and the rollups by order size. Each
   query takes a viewer.
2. Lab: the nightly learner's weights by part of the window, their history, and the score lines (`ScoreLine[]`).
3. `GET /api/playbook` and a card on the Now page: which rule is on duty, why, since when, and how each rule did on
   paper. Shapes are in `packages/core/src/playbook`.
4. Empty and failed states say what is missing and what to do. Loading uses the kit's skeletons.
5. Browser tests with stored sample data at a phone and a desktop size, with axe checks.
