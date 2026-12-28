# Lane M: Owner lock

Files: `apps/web/proxy.ts`, `apps/web/lib/owner/**`, `apps/web/app/owner.ts`, `apps/web/app/sign-in/**`,
`apps/web/app/api/session/**`, `apps/web/components/shell/account.tsx`, `apps/web/e2e/lock.e2e.ts`.

The web app had no sign-in, so whoever could open the deployed app was the owner: they saw Kalshi's data and could
arm, disarm and stop the owner's bot. This lane locks the app with one secret, `OWNER_ACCESS_KEY`. It is a lock for
one owner. There are no accounts, no outside service and no new dependency. How it works is in
`docs/architecture.md`, "The owner lock".

1. **The setting.** `OWNER_ACCESS_KEY`, at least 32 characters, on the server only. With it the app is locked.
   Without it a production build is locked for everybody, on Vercel and anywhere else, and says which setting to add.
   The lock does not depend on recognising the host. `pnpm dev` and the unit tests are open, so they need no key. A
   production build on your own machine needs a key or `OWNER_LOCK=off`, which is ignored with any sign of Vercel.
2. **The session.** `POST /api/session` trades the key for a signed cookie of 30 days. `POST /api/session/sign-out`
   ends it. A new key signs everybody out. Nothing is stored.
3. **The proxy.** `proxy.ts` asks `decide` (`lib/owner/gate.ts`) for every request. Pages go to `/sign-in?next=...`,
   addresses under `/api` get `401`. Only the sign-in page, signing in and out, static files and `/api/cron/*` need no
   session. `/api/recorder/health` takes a session or `CRON_SECRET`. `/kit` needs a session.
4. **Close to the data.** Every route handler that serves the owner starts with `requireOwner()`, and every reader
   behind a page with `requireOwnerPage()` (`app/owner.ts`).
5. **Commands.** A command for the bot with neither `Sec-Fetch-Site` nor `Origin` is only taken with the owner's
   session, or where there is no lock.
6. **In the browser.** A sign-in page with one field and one button. A "Sign out" button in the status bar. A page
   whose request or live stream is refused with `401` goes to the sign-in page and comes back afterwards.

## To do on Vercel

Add `OWNER_ACCESS_KEY` to the project's environment variables (for example the output of `openssl rand -base64 36`),
then deploy again. Until then the deployed app shows "ktrader is locked" to everybody. This holds whether or not the
project setting "Automatically expose System Environment Variables" is on.

## How to check

- Unit and route tests: `lib/owner/*.test.ts` (lock, session, the proxy's decision and its matcher, `next`),
  `app/owner.test.ts`, `app/api/session/*.test.ts`, `app/api/locked.test.ts` (every owner route refuses without a
  session, the bot command from a terminal included), and `app/api/owner-check.test.ts` (fails when a new `route.ts`
  or a new reader of storage does not ask for the owner).
- Browser tests: `e2e/lock.e2e.ts`. Playwright starts the same build four times: with `OWNER_LOCK=off` (`E2E_PORT`),
  with a made-up key (the next port, or `E2E_LOCKED_PORT`), as on Vercel without a key (`E2E_NO_KEY_PORT`), and with
  nothing set at all (`E2E_BARE_PORT`), which must be shut.
- By hand: `pnpm --filter web exec next start` with no setting answers `401` and shows "ktrader is locked". With
  `OWNER_ACCESS_KEY=<32 characters or more> pnpm --filter web exec next start`, then
  `curl -i localhost:3000/api/bot` (401), `curl -i localhost:3000/bot` (307 to `/sign-in?next=%2Fbot`), and
  `curl -i -X POST localhost:3000/api/bot/commands -d '{"kind":"stop"}'` (401).
