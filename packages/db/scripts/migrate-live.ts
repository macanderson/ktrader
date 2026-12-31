/**
 * The deploy step on Vercel. It runs before every build (`buildCommand` in
 * apps/web/vercel.json), so a merge to main applies its own migrations. When one
 * fails this ends with 1, the build fails, and the version that is live stays live.
 *
 *   pnpm --filter @ktrader/db migrate-live
 *
 * Only a production build of main changes the database. Someone can also put another
 * branch live, and its migrations may never be merged: such a build only looks, and
 * fails when one is missing. It signs in with DATABASE_OWNER_URL when that is set, and
 * with the app's own DATABASE_URL otherwise. A frontend (BACKEND_URL) never changes a
 * database, also when it has a login: its backend does.
 */
import { realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { reason, runDeploy } from "./migrate"

async function main(env: Record<string, string | undefined>): Promise<void> {
  if (env.VERCEL_ENV !== "production") {
    process.stdout.write("Not a production build: no migration is applied.\n")
    return
  }
  if (env.BACKEND_URL?.trim()) {
    process.stdout.write("A frontend: its backend applies the migrations.\n")
    return
  }
  const url = env.DATABASE_OWNER_URL || env.DATABASE_URL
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
  main(process.env).catch((error: unknown) => {
    process.stderr.write(
      `This version does not go live: its migrations could not be applied. ${reason(error)}\n` +
        "The version before stays live. packages/db/scripts/README.md says what to do.\n"
    )
    process.exitCode = 1
  })
