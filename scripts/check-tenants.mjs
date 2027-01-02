#!/usr/bin/env node
/**
 * Fails when a file could read or write without a tenant. `node scripts/check-tenants.mjs`, and
 * in CI through `.github/checks/tenants.test.mjs`. What it enforces is "Tenants" in AGENTS.md.
 *
 * 1. In `apps/web` only the files of `OPENERS` open a store, ask for the owner or take a key
 *    from the environment. Everybody else gets their storage from `storageOf(viewer)` of
 *    `apps/web/server/storage.ts`, which cannot reach another tenant.
 * 2. What `storage.ts` opens for the system is no way around that: only the files of `FOR_ALL` use it.
 * 3. The name of a tenant's document begins with `tenantFolder(area, viewer)` of `@ktrader/db`,
 *    never with a folder that somebody put together from an id.
 */
import { readFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

/** What opens everything there is, or answers for the owner whoever asks. `readKey` is that of the jobs (`app/api/cron/cron.ts`). */
const OPENS = [
  ...["getDb", "getDocuments", "getViewer", "environmentVault"],
  ...["readKey", "withOperator"],
]
/** The same from `apps/web/server/storage.ts`, for what is no tenant's. */
const OPENS_FOR_ALL = ["systemDocuments", "systemStorage"]

/**
 * Who may, and why. The scheduled jobs of `app/api/cron` and what they alone use may too: they
 * work for the system, a secret starts them, and nobody who is signed in gets their answer.
 */
const OPENERS = {
  "apps/web/server/storage.ts":
    "The one way from a signed-in person to storage.",
  "apps/web/server/read-key.ts":
    "The key of whoever asks, which is none for a member.",
  "apps/web/app/owner.ts": "Says who is asking.",
  "apps/web/proxy.ts": "Names the account of the owner's own session.",
  "apps/web/app/api/jobs/health/health.ts": "The super user's, or a job's.",
  "apps/web/app/api/recorder/health/health.ts": "The super user's, or a job's.",
  "apps/web/app/api/kalshi/check/check.ts": "The super user's alone.",
  "apps/web/app/api/stream/route.ts":
    "Prices of the market, read once for everybody with the key of the system.",
  "apps/web/server/owner-sessions.ts":
    "Whether the owner's own session still counts. It reads one number of theirs.",
  "apps/web/server/users/store.ts":
    "Who belongs to an address, for the sign-in, and the list of users, for the super user alone.",
  "apps/web/server/shepherd/job.ts": "A job of the super user.",
  "apps/web/instrumentation.ts":
    "Starts a job of the super user: their own answers of the agent that broke off.",
}
const JOBS = "apps/web/app/api/cron/"

const HOW_OFTEN = "Counts how often each account asks, in limits/."
/** Who may use `OPENS_FOR_ALL`, and for what. Their answers hold nothing of a tenant from there. */
const FOR_ALL = {
  "apps/web/server/capabilities/often.ts": HOW_OFTEN,
  "apps/web/app/api/agent/message/route.ts": HOW_OFTEN,
  "apps/web/app/api/agent/sessions/route.ts": HOW_OFTEN,
  "apps/web/app/api/agent/settings/route.ts": HOW_OFTEN,
  "apps/web/app/api/bot/commands/route.ts": HOW_OFTEN,
  "apps/web/app/api/bots/route.ts": HOW_OFTEN,
  "apps/web/app/api/bots/summary/route.ts": HOW_OFTEN,
  "apps/web/app/api/session/route.ts": "Counts wrong keys, in limits/.",
  "apps/web/server/users/mail-sign-in.ts":
    "Counts mails and tries to sign in, in limits/.",
  "apps/web/app/api/start/route.ts":
    "What the odds learned from the market, the same for everybody.",
  "apps/web/app/flow/kept.ts": "Order flow, kept for everybody who may see it.",
  "apps/web/app/journal/cached.ts":
    "Signals, kept for everybody who may see them.",
}

const AREAS = ["bot", "agent", "backtest", "strategies"]
/** Where the folders are made, and nowhere else. */
const FOLDERS = "packages/db/src/tenant-documents.ts"

const withoutComments = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1")

/** Every mistake in one file, as a sentence. */
export function problemsOf(file, source) {
  const code = withoutComments(source)
  const problems = []
  if (
    file.startsWith("apps/web/") &&
    !file.startsWith(JOBS) &&
    !Object.hasOwn(OPENERS, file)
  )
    for (const name of OPENS)
      if (new RegExp(`\\b${name}\\b`).test(code))
        problems.push(
          `${file} uses ${name}, which knows no tenant. Take the storage of whoever asks: storageOf(viewer) of apps/web/server/storage.ts. Work that belongs to the system and to nobody who is signed in gets a line with its reason in OPENERS of scripts/check-tenants.mjs.`
        )
  if (
    file.startsWith("apps/web/") &&
    !Object.hasOwn(OPENERS, file) &&
    !Object.hasOwn(FOR_ALL, file)
  )
    for (const name of OPENS_FOR_ALL)
      if (new RegExp(`\\b${name}\\b`).test(code))
        problems.push(
          `${file} uses ${name}, which opens what every tenant has. Take storageOf(viewer) of apps/web/server/storage.ts, or signalsFor(viewer) for ktrader's own signals. What is the same for everybody gets a line with its reason in FOR_ALL of scripts/check-tenants.mjs.`
        )
  // A folder or a document. Ids of other things, such as a line of a log, may look alike.
  const folder = new RegExp(
    `[\`"'](${AREAS.join("|")})/(?:\\$\\{[^\`]*(?:/|\\.json)\`|owner/)`
  )
  const made = file === FOLDERS ? null : folder.exec(code)
  if (made)
    problems.push(
      `${file} puts the folder ${made[1]}/ together itself. Begin the name with tenantFolder("${made[1]}", viewer) of @ktrader/db/tenant-documents, which fails without a tenant.`
    )
  return problems
}

/** Tests, their stand-ins and made-up records reach no real store. */
const isMadeUp = (file) =>
  /\.test\.tsx?$|\.d\.ts$|\/testing\/|\/e2e\/|\/testing\.ts$/.test(file)

export function check(root) {
  const files = execFileSync(
    "git",
    ["ls-files", "-co", "--exclude-standard", "--", "apps", "packages"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  )
    .split("\n")
    .filter((file) => /\.(?:tsx?|mts)$/.test(file) && !isMadeUp(file))
  const sources = new Map()
  for (const file of files)
    try {
      sources.set(file, readFileSync(`${root}/${file}`, "utf8"))
    } catch {
      // Deleted in the working tree, and not committed yet.
    }
  const stale = [
    ...Object.keys(OPENERS).map((file) => [file, OPENS, "OPENERS"]),
    ...Object.keys(FOR_ALL).map((file) => [file, OPENS_FOR_ALL, "FOR_ALL"]),
  ].filter(
    ([file, names]) =>
      !names.some((name) =>
        new RegExp(`\\b${name}\\b`).test(
          withoutComments(sources.get(file) ?? "")
        )
      )
  )
  return [
    ...[...sources].flatMap(([file, source]) => problemsOf(file, source)),
    ...stale.map(
      ([file, , list]) =>
        `${file} opens nothing any more. Take its line out of ${list} in scripts/check-tenants.mjs.`
    ),
  ]
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = check(fileURLToPath(new URL("..", import.meta.url)))
  for (const problem of problems) console.error(problem)
  if (problems.length > 0) process.exit(1)
  console.log("Every store is opened for a tenant.")
}
