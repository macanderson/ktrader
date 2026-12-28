# Lane I: News and Flow pages

Files: `apps/web/app/(app)/news/**`, `apps/web/app/(app)/flow/**`, `apps/web/components/views/{news,flow}.tsx` (the
history part of Flow), `apps/web/lib/flow-notice.ts`.

1. News: the stored headlines and the calendar of scheduled releases from the jobs lane, with the time to the next
   release and which windows it falls into.
2. Flow: the history of large orders by size class (`packages/core/src/flow/tiers.ts`) next to the live list.
3. Left over from lane C: `views/flow.tsx` still says "No trades yet" when trades are not known. Use `flowNotice`.
   `view().past.bigNet` in `packages/core/src/engine.ts` sums trades without asking whether they are known: return
   "not known" there instead of a number, with a test.
4. Browser tests at a phone and a desktop size, with axe checks.
