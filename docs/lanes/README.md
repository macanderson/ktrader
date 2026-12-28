# Lanes

The remaining work, cut into lanes. Lanes of one phase own different files and do not wait for each other, so several
agents can work at once. Each lane has its own file here. Start with `docs/handoff.md` and `docs/architecture.md`.

Strategy tests are not in this public repository. Their plans are in the private data repository under `notes/specs`.

## State

| Lane | What                                                         | Phase | State        |
| ---- | ------------------------------------------------------------ | ----- | ------------ |
| A    | [Order limits and the stop rule](a-risk.md)                  | 1     | Done, merged |
| B    | [Kalshi socket fault](b-socket.md)                           | 1     | Done, merged |
| C    | [Smaller live stream](c-stream.md)                           | 1     | Done, merged |
| D    | [Live data in the pages](d-live-pages.md)                    | 1     | Done, merged |
| E    | [Scheduled jobs](e-jobs.md)                                  | 1     | Done, merged |
| F    | [Recorder](f-recorder.md)                                    | 1     | Done, merged |
| G    | [Paper bot](g-bot.md)                                        | 2     | Done, merged |
| H    | [Journal, Lab and the playbook card](h-journal-lab.md)       | 2     | Done, merged |
| I    | [News and Flow pages](i-news-flow.md)                        | 2     | Done, merged |
| J    | [Backtest page](j-backtest.md)                               | 2     | Done, merged |
| K    | [Bot page](k-bot-page.md)                                    | 2     | Done, merged |
| L    | [Recorder on Vercel, without a server](l-recorder-vercel.md) | 2     | Done, merged |
| M    | [Owner lock](m-owner-lock.md)                                | 3     | Done, merged |

Phase 2 starts when phase 1 is merged: its lanes build on the jobs' readers (`docs/jobs.md`), the stricter limits and the
live pages.

## Storage and settings

The owner chose these on 28 December 2026. In Vercel, the project has a Neon database (`ktrader-journal`), a private Blob
store (`ktrader-state`) and `CRON_SECRET`, all for production only, so a preview can never write the bot's commands. The owner wants no server in AWS if Vercel can do the job, so the recorder runs on Vercel as overlapping shifts (lane L). A server in AWS Ohio stays the alternative. Later that day the owner changed this: the bot and the recorder go to AWS, in an account of the owner's own (`docs/bot-on-aws.md`, `docs/recorder-on-aws.md`). The repository stays public.

Sealed weeks, decided on 28 December 2026: the jobs run in production and the nightly learner may learn from every day,
because learning each night is part of the frozen rule. No page, reader or answer shows a score, rollup or chart from a
Bitcoin 15-minute window from 6 December 2026 before 17 January 2027. Hourly contracts were sealed from 17 December 2026
as well, until the owner opened them later on 28 December 2026. Later still that day the owner opened the 15-minute
windows too, so nothing is held back any more.

## Rules for every lane

- Start a branch from `claude/jolly-keller-cuzb10` (or from `main` once that is merged). Run `pnpm install --frozen-lockfile`.
- Read `AGENTS.md`, `docs/architecture.md` and `docs/handoff.md` first. In `apps/web`, read the Next.js 16 guide in
  `node_modules/next/dist/docs/` before writing route or page code.
- Stay inside the lane's files. If the work needs an edit elsewhere, keep it small and list it in the report.
- Test against the stand-ins the packages already have (`src/testing` folders, `?practice` in the web app, `memoryStore()`).
  Never place a real order. Never commit data, keys or results.
- Do not touch `research/` or `data/`. Add a dependency only when the work cannot be done without one, and say so.
- Do not weaken, skip or delete a test to get green.
- Choose the best design, not the quickest. No stubs, no notes for later, no made-up data in a real path.
- Every behaviour gets a test. Numbers shown to a person are computed in `packages/core`. Time and randomness are passed in.
- The page design was approved by the owner: keep its look, and build from `packages/ui/src/kit` and
  `packages/ui/src/components`. Up and down are never colour alone.
- Words for people (pages, errors, comments, docs, commit messages): plain words, short sentences, sentence case,
  verbs on buttons, one name per thing, no exclamation marks. An error says what went wrong and what to do now.
- Done means: `node_modules/.bin/turbo run lint typecheck test --ui=stream` passes for the whole repository, then
  `node_modules/.bin/turbo run build --ui=stream` as a separate run, and `prettier --check` on the touched files.
- Commit and push after every finished piece. Report what was built, what was run to check it, and what is not done.

## Checking a lane

Do not trust a lane's report. Run the checks yourself. Try to break what it built: bad input, lost connections, two runs
at once, missing storage. Check that no test was weakened and nothing is a stub. Fix what a failing test can prove.
