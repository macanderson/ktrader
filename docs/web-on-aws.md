# The web app on our own server

`apps/web` runs on Vercel, and with the same code as ktrader's backend on a server in AWS:
`next build`, then `next start` in a container. There it answers every `/api` route, the live
stream, MCP and the scheduled jobs. Everything that differs is a setting. Where none is set the
app does what it does on Vercel, and where Vercel's own signs are present they win.

| File                                           | What it does                                                     |
| ---------------------------------------------- | ---------------------------------------------------------------- |
| `apps/web/deploy/Dockerfile`                   | The image. No secret is in it, and it runs as the user `node`    |
| `apps/web/deploy/aws/ktrader-web.sh`           | `ktrader-web` on the server: set up, update, migrate, run a job  |
| `apps/web/deploy/aws/ktrader-web-follow.*`     | Looks for a new version every five minutes                       |
| `apps/web/deploy/aws/ktrader-web.service`      | Fetches the secrets and runs the container                       |
| `apps/web/deploy/aws/ktrader-web-job@*`        | One timer for each job, at the times of `jobs.json`              |
| `apps/web/deploy/aws/ktrader-gap-scan.service` | The gap scanner, on a server without the jobs (docs/gap-scan.md) |
| `apps/web/deploy/deploy.test.ts`               | Timers and `jobs.json` agree. The script, with stand-ins for AWS |

## Settings

Those without a secret stand in `/etc/ktrader/web.env`, one `NAME=value` a line, without quotes.

| Setting              | Value                                                                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `KTRADER_JOBS`       | `off` until no other server runs the jobs, then `on`: all but `record` and `pack`. The image says `off`                                                                                     |
| `KTRADER_BALANCER`   | `on` when every request comes through AWS's load balancer. The last `x-forwarded-for` is then the caller. Without it all callers count as one, and one who guesses keys locks out everybody |
| `KTRADER_MCP_HOST`   | The one host for MCP, such as `mcp.ktrader.app`. It has to begin with `mcp.`. It answers at `/`, `/mcp` and `/api/mcp`, everything else there is 404, and so is `/api/mcp` on other hosts   |
| `DATABASE_POOL_SIZE` | How many connections to keep to a Postgres of our own, 1 to 50. 10 is plenty. Not set: 3, for a function                                                                                    |
| `JOURNAL_LIMIT_MB`   | How far our own Postgres may fill before the journal is no longer copied: 50000. Not set: 900 (`docs/jobs.md`)                                                                              |
| `KTRADER_ADDRESS`    | The server that runs the jobs, for a second one with `KTRADER_JOBS=off`: a job that somebody starts by hand is started there. Not set: itself                                               |
| `PORT`               | 3000 when not set                                                                                                                                                                           |
| `AWS_REGION`         | The region of `DOCUMENTS_BUCKET`. Named by the Kalshi check on the settings page too                                                                                                        |

The image sets `KTRADER_COMMIT` and `KTRADER_BRANCH` itself.

The secrets are the parameters under `/ktrader/web/` in Parameter Store, `SecureString`, each
named like its setting. They are the ones that Vercel has, with the same values: a session, a
token or a key goes on working because nothing about it changes.
`docs/architecture.md`, "Environment variables", lists them. Three notes:

- `DOCUMENTS_BUCKET` belongs here too: the name of the bucket holds the number of the AWS account,
  so no log shows it.
- Never copy Vercel's own variables (`VERCEL`, `VERCEL_ENV`, `VERCEL_URL`, `VERCEL_REGION`,
  `VERCEL_DEPLOYMENT_ID`). With one of them the app trusts headers that only Vercel can vouch
  for. `ktrader-web secrets` refuses them.
- `KTRADER_FORWARD_SECRET`, at least 32 characters, is only for the time when Vercel passes
  requests on to this server, and both sides need it. `apps/web/proxy.ts` sends it. The load balancer then sees Vercel as the
  caller, so Vercel names the visitor in `x-ktrader-forward-address` and proves it with this
  secret in `x-ktrader-forward-secret`: `apps/web/server/forwarded.ts` has both sides. A wrong or
  missing secret means that the load balancer's word counts. It signs nobody in.

## Our own Postgres

Its certificate comes from a private authority. Put that authority's certificate (never its
key) into `/etc/ktrader/ca/`, and name it in the address:

```
DATABASE_URL=postgres://<user>:<password>@<host name>:5432/ktrader?sslmode=verify-full&sslrootcert=/etc/ktrader/ca/ca.pem
```

In `DATABASE_URL` the user is `ktrader_runtime`, the login of the app, which cannot make or
change a table. The migrations of an update need the owner of the tables: `DATABASE_OWNER_URL`,
the same address with `ktrader_migrator` (`packages/db/scripts/README.md`).

The certificate has to name the host as the address does. Another name, or another authority, is
refused before the password is sent: `packages/db/src/tls.test.ts`.

## Set it up

The server needs Docker, the AWS CLI, `curl`, `/etc/ktrader/aws.conf` with a line `REGION=`, and a
role that may read `/ktrader/web` and what is below it (`ssm:GetParametersByPath`,
`ssm:GetParameter`). Only the load balancer may reach its port.

1. Write `/etc/ktrader/web.env` with `KTRADER_JOBS=off`, and the secrets into Parameter Store.
2. `sudo apps/web/deploy/aws/ktrader-web.sh setup`. The timers tick from now on, and every job
   answers that it does not run here.
3. `sudo ktrader-web update <commit>`. It fetches `ghcr.io/macanderson/ktrader-web:<commit>`,
   applies the migrations, starts it, and takes it back when it does not answer. It refuses a database
   that has none of ktrader's migrations. Only for a new, empty one, add `--new-database` behind the commit, once.
   The script, the unit and the timers come out of the same image, so a job that is new, gone or moved in
   `jobs.json` needs no other step. What `web.env` says stays as it is. It has to end with
   `<commit> runs, with its script, unit and timers.`

**When it ends with `<commit> runs.` and no more**, the script on the server is an older one. That one
changes the image alone. One that knows `ktrader-web follow` (`ktrader-web help` lists it) takes the script
along with the next version that it finds by itself. One that does not never does, so no new or moved timer
and no later version arrives. Going back to a commit that has such a script brings it back too. Put the files
of the commit that runs in place by hand, once on each server:

```bash
cd /opt/ktrader
sudo git fetch --depth 1 https://github.com/macanderson/ktrader.git <commit>
sudo git checkout --force FETCH_HEAD
sudo apps/web/deploy/aws/ktrader-web.sh setup
sudo systemctl restart ktrader-web
```

The health check of the load balancer is `GET /sign-in`, which needs no session, no database and no
store. Its idle timeout is 900 seconds (`terraform/live/backend`), because a capability or an MCP tool
can work for 800 without a word. This side closes a connection after 960 (`--keepAliveTimeout`), so
that the load balancer is always the first.

## New versions

A merge goes live by itself. Every five minutes `ktrader-web follow` looks for the newest commit of `main`
for which CI has made an image, so one that has passed every check, and moves to it like `update`: migrations
first, then its image with its script, its unit and its timers, and back when it does not answer. The two
servers take turns, so one of them always answers. A version that did not answer is not started again by
itself: its commit stands in `/etc/ktrader/web.refused`, and the next commit is tried as usual.
`journalctl -u ktrader-web-follow` says what it did. To stay on a version:
`systemctl disable --now ktrader-web-follow.timer`, on both servers. A later `ktrader-web update` leaves it off,
`ktrader-web.sh setup` by hand switches it on again.

Each image takes 1.5 GB of the disk, and an update takes the earlier ones away before it fetches the next (`tidy`). The
log saying "no space left on device" means that something else fills it: `docker system df` and `du -xh --max-depth=2 /var`.

Vercel builds the pages as soon as the merge is there, so they are some minutes ahead of the backend, and one machine
of the backend is ahead of the other. A page that a machine does not have yet is a 404 there, and `apps/web/server/pages/ask.ts`
asks again to reach the other one. When none has it, the page says that it is newer than the server.
A page that the backend does have still gets the older answer in that time, so a page has to show without any field that is new
in a reading: `buySpot` in `apps/web/app/bots/trade-words.ts` is an example. A test takes the field away. A log line
"runs an older version" that goes on for more than an hour means that a machine is stuck: its health check still
passes, because the older version answers.

## Move the jobs

Two servers that do the same job write over each other. So first set `KTRADER_JOBS=off` in
Vercel's settings for production and deploy again: its crons then answer that they do not run
there. Wait until the last run has ended, at most 800 seconds. Then set `KTRADER_JOBS=on` here and
`systemctl restart ktrader-web`. Between the two, no odds are written down, so do it without a
pause. To go back, do the same the other way round, and delete the setting on Vercel, because
`on` leaves out `record` and `pack`.

With two servers behind the load balancer only one gets `on`. The other keeps `off` and names it in
`KTRADER_ADDRESS`, or it would refuse the jobs that somebody starts by hand and call `record` and
`pack` late. A server with `on` takes no notice of `KTRADER_ADDRESS`.

`GET /api/jobs/health` says whether all of them run. It no longer waits for `record` and `pack` then: `docs/recorder-on-aws.md`.

## When it stops

First `ktrader-web leave` makes the load balancer's check fail for 45 seconds while the app still
answers, so new requests go to the other server (`apps/web/lib/leaving.ts`). Then SIGTERM ends it cleanly. Next.js takes no new request. Streams end at once, and the page connects
again. A job stops at its next step and still saves its run. What goes on after an answer
(`waitUntil` in `apps/web/server/running.ts`) is finished. An update means some seconds without an
answer from this server, because one container takes the place of the other. The other server answers then.

## A frontend on Vercel in front of it

With `BACKEND_URL` a build of the same app is a frontend: it serves the pages and holds nothing.

- `/api/*` goes to the backend (`next.config.ts`), and what a page shows is asked there, at
  `/api/pages/<name>` (`apps/web/server/pages/ask.ts`). A new page reads through `pageReading`
  too, or it would be empty there: `app/api/owner-check.test.ts` fails when it does not.
- The lock is checked here first and at the backend again. A request with an `authorization` header
  passes the first check only on the addresses for programs and monitors, because the token is
  known to the backend alone: `apps/web/proxy.test.ts` asks every address of the app.
- When the backend does not answer, or does not have the page yet, each page says so and the menu stays.

| Setting                  | Value                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------- |
| `BACKEND_URL`            | The https address of the backend and nothing behind it. It counts when the app is **built** |
| `OWNER_ACCESS_KEY`       | The same as at the backend. Another one signs nobody in                                     |
| `KTRADER_FORWARD_SECRET` | The same as at the backend. Without it one who guesses keys locks out everybody             |

It needs no other setting: no database, no store, no key of Kalshi, no `CRON_SECRET`. One more it may have:
`CONTENT_POLICY=block`, see "What a page may load" below. Vercel builds it from
`main` with `apps/web/vercel.json`, which starts no job and migrates nothing. Vercel ends a request that is
silent for 120 seconds, so programs ask the backend at its own address.

## What a page may load

Every answer carries the content policy of `apps/web/server/headers.ts`: what a page and its workers may load
and talk to. `CONTENT_POLICY` says what a browser does with the rest, and counts when the app is **built**:

| Value                | The browser                                                             |
| -------------------- | ----------------------------------------------------------------------- |
| not set, or `report` | Lets it happen and reports it                                           |
| `block`              | Stops it and reports it. Anything else than these values ends the build |

- One thing always stops, whatever the setting: a frame never goes to another site (`FRAME_HEADERS`). A report of the
  library is shown in one (`docs/library.md`).
- People get their pages from Vercel, so the setting belongs there, for production, and the next deployment has
  it. The image of the backend is built without it, so its own pages, such as `/sign-in` there, only report.
- A report goes to `/api/session/csp`, which the frontend passes on, and becomes a line in the log of the server
  that got it: `journalctl -u ktrader-web | grep "content policy:"`, on both servers. Only somebody who is signed in can report.
- To go back, remove the setting and deploy again.
- The browser tests run with `block`, and every one fails when the browser stopped something (`watched` in
  `apps/web/e2e/support.ts`), signed in or not, at the backend and at the frontend. They see only what they open. Most
  pages run on made-up prices there; `apps/web/e2e/content-policy.e2e.ts` opens the exchanges' sockets.
- Code made out of text (`eval`) is not listed. A new worker that uses zod imports `apps/web/lib/no-eval.ts` first.
