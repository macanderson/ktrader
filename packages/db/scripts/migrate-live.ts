/**
 * The deploy step of a single deployment on Vercel, for one that puts it before the build in
 * its `buildCommand`. The owner's ktrader does not: see "On our own server" below. When a
 * migration fails this ends with 1, the build fails, and the version that is live stays live.
 *
 *   pnpm --filter @ktrader/db migrate-live
 *
 * Only a production build of main changes the database. Someone can also put another
 * branch live, and its migrations may never be merged: such a build only looks, and
 * fails when one is missing. It signs in with DATABASE_OWNER_URL when that is set, and
 * with the app's own DATABASE_URL otherwise. A frontend (BACKEND_URL) never changes a
 * database, also when it has a login: its backend does.
 *
 * On our own server nothing builds before the version goes live, so the one who puts it live
 * runs this first, in the image of the new version:
 *
 *   pnpm --filter @ktrader/db migrate-live --server [--new-database]
 *
 * The image says with KTRADER_BRANCH which branch it was built from
 * (apps/web/deploy/Dockerfile), and the rule for branches is the same. Two things are
 * stricter than on Vercel. Without a database it ends with 1, because somebody asked for
 * this. And only the word `--server` starts it: no setting alone ever does.
 *
 * On both ways migrate.ts refuses a database that has none of ktrader's migrations. No setting
 * says whose a database is, so its own list of migrations decides. `--new-database` is for the
 * first version on a new one, and only our own server takes the word.
 */
import { realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { reason, runDeploy } from "./migrate"

type Env = Record<string, string | undefined>

const ownerUrl = (env: Env): string | undefined =>
  env.DATABASE_OWNER_URL || env.DATABASE_URL

/** Exported for its test. */
export async function onServer(
  env: Env,
  args: readonly string[] = []
): Promise<void> {
  const url = ownerUrl(env)
  if (!url)
    throw new Error("Set DATABASE_OWNER_URL, or DATABASE_URL, and try again.")
  const isMain = env.KTRADER_BRANCH === "main"
  const missing = await runDeploy(url, {
    onlyLook: !isMain,
    newDatabase: args.includes("--new-database"),
  })
  if (missing > 0)
    throw new Error(
      "Only an image that was built from main applies them: merge this branch, and take the image of main."
    )
}

async function onVercel(env: Env): Promise<void> {
  if (env.VERCEL_ENV !== "production") {
    process.stdout.write("Not a production build: no migration is applied.\n")
    return
  }
  if (env.BACKEND_URL?.trim()) {
    process.stdout.write("A frontend: its backend applies the migrations.\n")
    return
  }
  const url = ownerUrl(env)
  // The app runs without a database too, and then has no tables to change.
  if (!url) {
    process.stdout.write("No database is connected: nothing to apply.\n")
    return
  }
  const isMain = env.VERCEL_GIT_COMMIT_REF === "main"
  const missing = await runDeploy(url, { onlyLook: !isMain })
  if (missing > 0)
    throw new Error(
      "Only a build that Vercel starts for a push to main applies them: merge this branch."
    )
}

const started = process.argv[1]
if (started && realpathSync(started) === fileURLToPath(import.meta.url))
  (process.argv.includes("--server")
    ? onServer(process.env, process.argv)
    : onVercel(process.env)
  ).catch((error: unknown) => {
    process.stderr.write(
      `This version does not go live: its migrations could not be applied. ${reason(error)}\n` +
        "The version before stays live. packages/db/scripts/README.md says what to do.\n"
    )
    process.exitCode = 1
  })
