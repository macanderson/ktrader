/**
 * The migrations on a real Postgres, which PGlite is not: it has one session. CI runs this
 * (.github/checks/migrations.sh, turbo's task "migrations") against a server of its own.
 *
 *   pnpm --filter @ktrader/db exec tsx scripts/upgrade-check.ts \
 *     <commit before this change> postgres://postgres:...@127.0.0.1:5432/postgres
 *
 * It makes databases and logins there, so it takes a server on this machine only, and an empty
 * one: a second run on the same server fails.
 *
 * 1. Two deploy steps that start at once bring an empty database to the newest tables.
 * 2. A database as the commit before left it (its migrations, its logins.sql, a row of
 *    sample-rows.ts in every table) is brought up by two more, signed in as ktrader_migrator.
 * 3. The app's login then starts, reads every table and cannot change one.
 *
 * Ends with 1, and with the name of the migration when one does not apply.
 */
import { execFile, execFileSync } from "node:child_process"
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { Client, Pool } from "pg"

import {
  appliedMigrations,
  checkSchema,
  ensureSchema,
  MIGRATION_LOCK,
  onPool,
  pendingMigrations,
  sqlState,
} from "../src/client"
import { type Migration, MIGRATIONS } from "../src/migrations"
import { reason } from "./migrate"
import * as rowsNow from "./sample-rows"

const PACKAGE = join(import.meta.dirname, "..")
const PASSWORD = "made-up"

/**
 * The address of the test server, or an error: this drops nothing but it makes roles and
 * databases, which no server that anybody uses may get. Exported for its test.
 */
export function testServer(url: string | undefined): URL {
  const server = url ? new URL(url) : null
  // A parameter such as "?host=" would lead elsewhere than the address says.
  if (!server || server.hostname !== "127.0.0.1" || server.search)
    throw new Error(
      "Give the address of an empty Postgres at 127.0.0.1, without parameters. Never one of a database that is in use."
    )
  return server
}

/** A file as it was in `ref`, as a module. Null when it was not there. It must import nothing. */
async function moduleOf<T>(ref: string, path: string): Promise<T | null> {
  let text: string
  try {
    text = execFileSync("git", ["show", `${ref}:packages/db/${path}`], {
      cwd: PACKAGE,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    })
  } catch {
    return null
  }
  const file = join(mkdtempSync(join(tmpdir(), "upgrade-check-")), "before.mts")
  writeFileSync(file, text)
  return (await import(file)) as T
}

const at = (server: URL, database: string, user?: string): string => {
  const url = new URL(server)
  url.pathname = `/${database}`
  if (user) {
    url.username = user
    url.password = PASSWORD
  }
  return url.href
}

async function using<T>(
  url: string,
  work: (client: Client) => Promise<T>
): Promise<T> {
  const client = new Client({ connectionString: url })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

async function usingDb<T>(
  url: string,
  work: (db: ReturnType<typeof onPool>) => Promise<T>
): Promise<T> {
  const pool = new Pool({ connectionString: url, max: 1 })
  try {
    return await work(onPool(pool))
  } finally {
    await pool.end()
  }
}

/** The deploy step's own command, as an update of the backend runs it. Returns what it said when it failed. */
const deployStep = (url: string): Promise<string | null> =>
  new Promise((done) => {
    execFile(
      process.execPath,
      [
        "--import",
        "tsx",
        "scripts/migrate-live.ts",
        "--server",
        // An empty database may ask for this word.
        "--new-database",
      ],
      {
        cwd: PACKAGE,
        // Nothing else is passed on, so that no other database can be meant.
        env: {
          PATH: process.env.PATH,
          DATABASE_OWNER_URL: url,
          KTRADER_BRANCH: "main",
        },
        timeout: 120_000,
      },
      (error, stdout, stderr) => {
        process.stdout.write(stdout)
        done(error ? stderr || error.message : null)
      }
    )
  })

/**
 * Two deploy steps at once. While there is something to apply, the lock of the migrations is
 * held here until both wait for it, so that they really meet.
 */
async function twice(admin: string, owner: string): Promise<void> {
  const pending = await usingDb(owner, async (db) =>
    pendingMigrations(await appliedMigrations(db))
  )
  const failures = await using(admin, async (holder) => {
    await holder.query("select pg_advisory_lock($1)", [MIGRATION_LOCK])
    const both = [deployStep(owner), deployStep(owner)]
    // One that ends before both wait has failed or skipped the lock: do not wait for it.
    const step = { ended: false }
    for (const one of both) void one.then(() => (step.ended = true))
    for (let tries = 0; pending.length > 0 && !step.ended; tries++) {
      const { rows } = await holder.query<{ waiting: number }>(
        "select count(*)::int as waiting from pg_locks where locktype = 'advisory' and not granted"
      )
      if (rows[0]?.waiting === 2) break
      if (tries > 600) throw new Error("The two deploy steps did not start.")
      await new Promise((wake) => setTimeout(wake, 100))
    }
    await holder.query("select pg_advisory_unlock($1)", [MIGRATION_LOCK])
    return Promise.all(both)
  })
  const failed = failures.find((failure) => failure !== null)
  await usingDb(owner, async (db) => {
    const applied = await appliedMigrations(db)
    if (failed) {
      // Each migration is a transaction of its own: the first that is missing is the one that failed.
      const [first] = pendingMigrations(applied)
      throw new Error(
        `${first ? `Migration ${first.tag} does not apply` : "The deploy step failed"}. ${failed.trim()}`
      )
    }
    if (applied.length !== MIGRATIONS.length)
      throw new Error(
        `${applied.length} migrations are written down, and there are ${MIGRATIONS.length}: one was applied twice or not at all.`
      )
  })
}

/** What sample-rows.ts exports. An older one of git may lack a list. */
type SampleRows = Partial<
  Record<"ROWS" | "PLATFORM_ROWS" | "OTHER_ROWS", Record<string, rowsNow.Row>>
>

const listOf = ({
  ROWS,
  PLATFORM_ROWS,
  OTHER_ROWS,
}: SampleRows): Record<string, rowsNow.Row> => ({
  ...ROWS,
  ...PLATFORM_ROWS,
  ...OTHER_ROWS,
})

/**
 * A row in every table of the database that `run` writes to, as a superuser: the rules for
 * one account's rows do not hold it back. A table's row is the one of `before`, the commit
 * before, which fits its tables. A table without one there gets the row of today. Throws with
 * the names of the tables that stay empty. Exported for its test.
 */
export async function fill(
  run: (sql: string) => Promise<{ rows: unknown[] }>,
  before: SampleRows = {}
): Promise<void> {
  const tables = (
    await run("select tablename from pg_tables where schemaname = 'ktrader'")
  ).rows.map((row) => (row as { tablename: string }).tablename)
  // The order of today's lists, with the values of the commit before.
  const rows = { ...listOf(rowsNow), ...listOf(before) }
  for (const [table, row] of Object.entries(rows)) {
    if (!tables.includes(table)) continue
    // A row of deleted_runs is the delete of a run that is there: written here without the
    // triggers, as it lies once the run is gone.
    const quiet = table === "deleted_runs"
    if (quiet) await run("set session_replication_role = replica")
    await run(
      `insert into ktrader.${table} (${Object.keys(row).join(", ")}) values (${Object.values(row).join(", ")})`
    ).catch((error: unknown) => {
      throw new Error(
        `The row of ${table} in scripts/sample-rows.ts does not go into the database. ${reason(error)}`
      )
    })
    if (quiet) await run("set session_replication_role = origin")
  }
  const empty: string[] = []
  for (const table of tables.sort())
    if ((await run(`select from ktrader."${table}" limit 1`)).rows.length === 0)
      empty.push(table)
  if (empty.length > 0)
    throw new Error(
      `No row in: ${empty.join(", ")}. A migration is only tried against rows: add one for each to scripts/sample-rows.ts.`
    )
}

async function runtimeLogin(url: string): Promise<void> {
  await usingDb(url, checkSchema)
  await using(url, async (client) => {
    const { rows } = await client.query<{ name: string }>(
      "select tablename as name from pg_tables where schemaname = 'ktrader'"
    )
    for (const { name } of rows)
      await client.query(`select from ktrader."${name}" limit 1`)
    for (const statement of [
      "create table ktrader.mine (id int)",
      "alter table ktrader.users add mine int",
      "drop table ktrader.users",
    ]) {
      const code = await client.query(statement).then(() => null, sqlState)
      // "insufficient_privilege"
      if (code !== "42501")
        throw new Error(
          `ktrader_runtime got ${code ?? "no error"} for "${statement}". It must not change a table.`
        )
    }
  })
}

async function main(
  ref: string | undefined,
  url: string | undefined
): Promise<void> {
  if (!ref) throw new Error("Name the commit before this change.")
  const server = testServer(url)
  const before = await moduleOf<{ MIGRATIONS: readonly Migration[] }>(
    ref,
    "src/migrations.ts"
  )
  if (!before)
    throw new Error(`Could not read the migrations of ${ref}. Fetch it first.`)
  // The first commit with this check has no rows there.
  const rowsBefore = await moduleOf<SampleRows>(ref, "scripts/sample-rows.ts")
  const logins = execFileSync(
    "git",
    ["show", `${ref}:packages/db/scripts/logins.sql`],
    { cwd: PACKAGE, encoding: "utf8" }
  )

  // The login that owns a database before there are logins: no superuser, as in production.
  await using(server.href, async (client) => {
    await client.query(
      `create role today login createrole password '${PASSWORD}'`
    )
    await client.query("create database fresh owner today")
    await client.query("create database upgrade owner today")
  })

  process.stdout.write("An empty database, and two deploy steps at once.\n")
  await twice(at(server, "fresh"), at(server, "fresh", "today"))

  const old = before.MIGRATIONS
  const added = MIGRATIONS.filter(
    ({ when }) => !old.some((one) => one.when === when)
  )
  process.stdout.write(
    `The database of ${ref}, with ${added.map(({ tag }) => tag).join(", ") || "no new migration"}.\n`
  )
  const owner = at(server, "upgrade", "today")
  await usingDb(owner, (db) => ensureSchema(db, old))
  await using(owner, async (client) => {
    await client.query(logins)
    for (const login of ["ktrader_migrator", "ktrader_runtime"])
      await client.query(`alter role ${login} login password '${PASSWORD}'`)
  })
  await using(at(server, "upgrade"), (client) =>
    fill((sql) => client.query(sql), rowsBefore ?? {})
  )
  await twice(at(server, "upgrade"), at(server, "upgrade", "ktrader_migrator"))

  await runtimeLogin(at(server, "upgrade", "ktrader_runtime"))
  process.stdout.write("The migrations apply, and the app's login is held.\n")
}

const started = process.argv[1]
if (started && realpathSync(started) === fileURLToPath(import.meta.url))
  main(process.argv[2], process.argv[3]).catch((error: unknown) => {
    process.stderr.write(`${reason(error)}\n`)
    process.exitCode = 1
  })
