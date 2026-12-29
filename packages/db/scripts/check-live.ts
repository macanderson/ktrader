/**
 * Stops a version from going live before its migrations are applied. Vercel runs
 * this before every build (`buildCommand` in apps/web/vercel.json). When it ends
 * with 1 the build fails, and the version that is live stays live.
 *
 *   pnpm --filter @ktrader/db check-live
 *
 * It asks what the app itself asks when it starts, with the app's own login, and
 * only reads. Only a production build looks: a preview has no database.
 */
import { realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { Pool } from "pg"

import {
  checkSchema,
  type Db,
  onPool,
  SchemaError,
  withStrictTls,
} from "../src/client"
import { type Migration, MIGRATIONS } from "../src/migrations"
import { reason } from "./migrate"

/** Why this version may not go live, or null when it may. */
export async function liveProblem(
  db: Db,
  migrations: readonly Migration[] = MIGRATIONS
): Promise<string | null> {
  try {
    await checkSchema(db, migrations)
    return null
  } catch (error) {
    const next =
      error instanceof SchemaError
        ? "Put that right first, then redeploy this version on Vercel."
        : "The database could not be read, so nobody knows whether it has the migrations. Check DATABASE_URL and Neon, then redeploy this version on Vercel."
    return `This version does not go live. ${reason(error)}\n${next}`
  }
}

async function main(env: Record<string, string | undefined>): Promise<void> {
  const say = (line: string) => process.stdout.write(`${line}\n`)
  if (env.VERCEL_ENV !== "production") {
    say("Not a production build: the database is not checked.")
    return
  }
  // The app runs without a database too, and then has no tables to wait for.
  if (!env.DATABASE_URL) {
    say("DATABASE_URL is not set: there is no database to check.")
    return
  }
  const pool = new Pool({
    connectionString: withStrictTls(env.DATABASE_URL),
    max: 1,
    connectionTimeoutMillis: 15_000,
    query_timeout: 30_000,
  })
  pool.on("error", () => undefined)
  try {
    const problem = await liveProblem(onPool(pool))
    if (problem) throw new Error(problem)
    say("The database has every migration that this version needs.")
  } finally {
    await pool.end()
  }
}

const started = process.argv[1]
if (started && realpathSync(started) === fileURLToPath(import.meta.url))
  main(process.env).catch((error: unknown) => {
    process.stderr.write(`${reason(error)}\n`)
    process.exitCode = 1
  })
