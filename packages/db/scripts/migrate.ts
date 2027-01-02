/**
 * The deploy step: brings the tables to what this code needs, before the code is
 * live. Nothing else changes a table. An update of the backend's server runs it through
 * migrate-live.ts. README.md in this folder says how to run it by hand.
 *
 *   DATABASE_OWNER_URL=... pnpm --filter @ktrader/db migrate [--check] [--new-database]
 *
 * With `--check` it only compares and says what it would do. A database that has none of
 * ktrader's migrations is refused, also with `--check`: a wrong login would else make
 * ktrader's tables in a database that belongs to something else. `--new-database` says that
 * this one is new and meant for ktrader. Ends with 1 when it refuses, when the database and
 * the code do not agree, or when a migration fails.
 */
import { realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { sql } from "drizzle-orm"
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

/**
 * Applies what is missing, unless `onlyLook`, and tells `say` about it. Returns how many are
 * missing afterwards. Throws before anything is changed when the first migration is missing
 * and `newDatabase` does not allow that.
 */
export async function deploy(
  db: Db,
  {
    onlyLook,
    newDatabase = false,
    say,
    migrations = MIGRATIONS,
  }: {
    onlyLook: boolean
    newDatabase?: boolean
    say: (line: string) => void
    migrations?: readonly Migration[]
  }
): Promise<number> {
  // The name alone: nothing of the connection string is ever said.
  const { rows } = (await db.execute(
    sql`select current_database() as name`
  )) as { rows: { name: string }[] }
  const name = String(rows[0]?.name)
  say(`Database: ${name}`)
  const missing = pendingMigrations(await appliedMigrations(db), migrations)
  if (!newDatabase && missing.length > 0 && missing[0] === migrations[0])
    throw new Error(
      `The database "${name}" has none of ktrader's migrations, so nothing was changed. ` +
        "If it is a new database for ktrader, say so once with --new-database " +
        "(packages/db/scripts/README.md). If not, correct the connection string."
    )
  if (missing.length === 0) {
    say("The database is up to date.")
    await lookAtRoles(db, say)
    return 0
  }
  const names = missing.map(({ tag }) => tag).join(", ")
  say(`${onlyLook ? "Still to apply" : "Applying"}: ${names}`)
  if (onlyLook) return missing.length
  await ensureSchema(db, migrations)
  say("Done.")
  await lookAtRoles(db, say)
  return 0
}

/**
 * Says when the app's login cannot take a role of the tenants. Then the pages and jobs about users
 * fail, and the owner's own go on, so this stops no update.
 */
async function lookAtRoles(db: Db, say: (line: string) => void): Promise<void> {
  const { rows } = (await db.execute(sql`
    select taken.rolname as name
    from pg_catalog.pg_roles taken, pg_catalog.pg_roles login
    where login.rolname = 'ktrader_runtime' and login.rolcanlogin
      and taken.rolname in ('ktrader_app', 'ktrader_operator')
      and not pg_catalog.pg_has_role(login.oid, taken.oid, 'SET')
    order by 1`)) as { rows: { name: string }[] }
  if (rows.length > 0)
    say(
      `WARNING: ktrader_runtime cannot take the role ${rows.map(({ name }) => name).join(" or ")}, so users cannot be ` +
        'listed, signed in or served. packages/db/scripts/README.md, "moved with pg_dump", has the line that mends it.'
    )
}

/** Signs in with `url` and does the deploy step there. */
export async function runDeploy(
  url: string,
  { onlyLook, newDatabase }: { onlyLook: boolean; newDatabase?: boolean }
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
      newDatabase,
      say: (line) => process.stdout.write(`${line}\n`),
    })
  } finally {
    await pool.end()
  }
}

/** The command. `run` is for its test. */
export async function main(
  args: readonly string[],
  env: Record<string, string | undefined>,
  run: typeof runDeploy = runDeploy
): Promise<void> {
  const url = env.DATABASE_OWNER_URL
  if (!url)
    throw new Error(
      "Set DATABASE_OWNER_URL to the connection string of the login that owns the tables."
    )
  await run(url, {
    onlyLook: args.includes("--check"),
    newDatabase: args.includes("--new-database"),
  })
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
