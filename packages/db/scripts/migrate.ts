/**
 * The deploy step: brings the tables to what this code needs, before the code is
 * live. Nothing else changes a table. The build on Vercel runs it through
 * migrate-live.ts. README.md in this folder says how to run it by hand.
 *
 *   DATABASE_OWNER_URL=... tsx packages/db/scripts/migrate.ts [--check]
 *
 * With `--check` it only compares and says what it would do. Ends with 1 when the
 * database and the code do not agree, or when a migration fails.
 */
import { realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { Pool } from "pg"

import {
  appliedMigrations,
  type Db,
  ensureSchema,
  onPool,
  pendingMigrations,
  withStrictTls,
} from "../src/client"
import { type Migration, MIGRATIONS } from "../src/migrations"

/** Applies what is missing, unless `onlyLook`, and tells `say` about it. Returns how many are missing afterwards. */
export async function deploy(
  db: Db,
  {
    onlyLook,
    say,
    migrations = MIGRATIONS,
  }: {
    onlyLook: boolean
    say: (line: string) => void
    migrations?: readonly Migration[]
  }
): Promise<number> {
  const missing = pendingMigrations(await appliedMigrations(db), migrations)
  if (missing.length === 0) {
    say("The database is up to date.")
    return 0
  }
  const names = missing.map(({ tag }) => tag).join(", ")
  say(`${onlyLook ? "Still to apply" : "Applying"}: ${names}`)
  if (onlyLook) return missing.length
  await ensureSchema(db, migrations)
  say("Done.")
  return 0
}

/** Signs in with `url` and does the deploy step there. */
export async function runDeploy(
  url: string,
  { onlyLook }: { onlyLook: boolean }
): Promise<number> {
  // No limit on how long a query takes, unlike the app's own pool: reading a large table is allowed here.
  const pool = new Pool({
    connectionString: withStrictTls(url),
    max: 1,
    connectionTimeoutMillis: 15_000,
  })
  pool.on("error", () => undefined)
  try {
    return await deploy(onPool(pool), {
      onlyLook,
      say: (line) => process.stdout.write(`${line}\n`),
    })
  } finally {
    await pool.end()
  }
}

async function main(
  args: readonly string[],
  env: Record<string, string | undefined>
): Promise<void> {
  const url = env.DATABASE_OWNER_URL
  if (!url)
    throw new Error(
      "Set DATABASE_OWNER_URL to the connection string of the login that owns the tables."
    )
  await runDeploy(url, { onlyLook: args.includes("--check") })
}

/** Drizzle's own message is the whole statement. What Postgres said is underneath. */
export function reason(error: unknown): string {
  let deepest = error
  while (deepest instanceof Error && deepest.cause instanceof Error)
    deepest = deepest.cause
  // A server with several addresses: one error for each, and no message of its own.
  if (deepest instanceof AggregateError && !deepest.message)
    return reason(deepest.errors[0])
  return deepest instanceof Error ? deepest.message : String(deepest)
}

const started = process.argv[1]
if (started && realpathSync(started) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2), process.env).catch((error: unknown) => {
    process.stderr.write(`${reason(error)}\n`)
    process.exitCode = 1
  })
