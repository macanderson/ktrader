/**
 * The Postgres connection and its tables. Server only.
 *
 * Neon's free plan gives 100 compute-hours a month and puts the database to sleep
 * after five idle minutes, so waking it for one query costs five minutes. Nothing
 * that runs on a timer may use this more often than `flushJournal` does.
 */
import { createHash } from "node:crypto"

import { attachDatabasePool } from "@vercel/functions/db-connections"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import {
  bigint,
  type PgDatabase,
  type PgQueryResultHKT,
  pgSchema,
  text,
} from "drizzle-orm/pg-core"
import { Pool, type PoolConfig } from "pg"

import { type Migration, MIGRATIONS } from "./migrations"

/** Any Postgres: a pool, a transaction, or the in-process one the tests use. */
export type Db = PgDatabase<PgQueryResultHKT>

let current: Promise<Db> | null = null

/**
 * The database, or null when none is connected. Rejects when there is one but it
 * cannot be reached or does not have the tables this code needs; the next call
 * then tries again. It never changes a table: the deploy step does, with a login
 * of its own (`scripts/README.md`).
 */
export async function getDb(): Promise<Db | null> {
  const url = process.env.DATABASE_URL
  if (!url) return null
  current ??= open(url).catch((error: unknown) => {
    current = null
    throw error
  })
  return current
}

/** One process never needs more. Our own Postgres takes 100 connections in all unless told otherwise. */
const MOST_CONNECTIONS = 50

/**
 * How many connections are kept, and for how long. The limits for Neon and for functions,
 * unless `DATABASE_POOL_SIZE` says that this is a server that runs on, beside a Postgres
 * of our own: then so many, kept through quiet minutes. The bot does not have the setting.
 */
export function poolLimits(size: string | undefined): PoolConfig {
  if (size === undefined)
    return {
      // Neon pools connections itself, so a few per function are plenty.
      max: 3,
      // The function stays alive this long after a query to close its connections properly.
      idleTimeoutMillis: 5_000,
    }
  const max = Number(size)
  if (!Number.isInteger(max) || max < 1 || max > MOST_CONNECTIONS)
    throw new Error(
      `DATABASE_POOL_SIZE has to be a whole number from 1 to ${MOST_CONNECTIONS}.`
    )
  return {
    max,
    idleTimeoutMillis: 5 * 60_000,
    // Finds out that the other side is gone before a query waits for it.
    keepAlive: true,
    keepAliveInitialDelayMillis: 30_000,
  }
}

async function open(url: string): Promise<Db> {
  const pool = new Pool({
    ...connectionTo(url, process.env.DATABASE_CA),
    ...poolLimits(process.env.DATABASE_POOL_SIZE),
    connectionTimeoutMillis: 15_000,
    query_timeout: 30_000,
    allowExitOnIdle: true,
  })
  // Neon drops idle connections when it goes to sleep. Without a listener that would end the process.
  pool.on("error", () => undefined)
  // Keeps a function on Vercel alive until its idle connections are closed. Does nothing anywhere else.
  attachDatabasePool(pool)
  const db = onPool(pool)
  try {
    await checkSchema(db)
  } catch (error) {
    await pool.end()
    throw error
  }
  return db
}

/**
 * Drizzle on a pool, with one repair. When its own `transaction` cannot begin, it
 * never gives the connection back, and after a few of those the pool is empty for
 * good. Here every connection comes back, and one that saw a transaction fail is
 * closed instead of used again.
 */
export function onPool(pool: Pool): Db {
  const db = drizzle(pool)
  db.transaction = async (work, config) => {
    const client = await pool.connect()
    let failed = true
    try {
      const result = await drizzle(client).transaction(work, config)
      failed = false
      return result
    } finally {
      client.release(failed)
    }
  }
  return db
}

/**
 * Says out loud what `pg` already does with Neon's `sslmode=require`: check the
 * certificate. Left as it is, `pg` prints a security warning on every start.
 *
 * Our own Postgres has a certificate of a private authority. Its address names the file
 * with that authority's certificate: `?sslmode=verify-full&sslrootcert=/path/ca.pem`. Then
 * only that authority counts for this connection. `NODE_EXTRA_CA_CERTS` works too, but
 * makes every connection of the process trust it. The certificate has to name the server as
 * the address does. `src/tls.test.ts` proves all of it.
 */
export function withStrictTls(url: string): string {
  return url.replace(
    /([?&]sslmode=)(?:prefer|require|verify-ca)\b/,
    "$1verify-full"
  )
}

/**
 * How `pg` is told where to connect. `authority` is for a container that has no file to name
 * in `sslrootcert`, such as the bot's: the certificate of the private authority itself, as PEM
 * or as base64 of it in one line. Only that authority counts then, whatever the address says.
 */
export function connectionTo(
  url: string,
  authority: string | undefined
): Pick<PoolConfig, "connectionString" | "ssl"> {
  if (!authority) return { connectionString: withStrictTls(url) }
  const ca = authority.startsWith("-----BEGIN")
    ? authority
    : Buffer.from(authority, "base64").toString("utf8")
  // Node would trust the public authorities instead of saying that this is no certificate.
  if (!ca.startsWith("-----BEGIN CERTIFICATE-----"))
    throw new Error("DATABASE_CA is no certificate in PEM form.")
  const address = new URL(url)
  // `pg` lets what the address says about TLS win over `ssl`.
  for (const name of [...address.searchParams.keys()])
    if (name.startsWith("ssl")) address.searchParams.delete(name)
  return {
    connectionString: address.toString(),
    ssl: { ca, rejectUnauthorized: true },
  }
}

/** Where drizzle-kit keeps its own log, so that `drizzle-kit migrate` and the deploy step agree on what has been applied. */
const migrationLog = pgSchema("drizzle").table("ktrader_migrations", {
  hash: text("hash").notNull(),
  createdAt: bigint("created_at", { mode: "number" }),
})

/** Any fixed number: whoever holds this lock is the one changing the tables. */
export const MIGRATION_LOCK = 5_842_917

/** The database and this code do not agree on which migrations there are. The message names the first one that is wrong. */
export class SchemaError extends Error {
  override name = "SchemaError"
}

/** One line of the log: which migration was applied, and what it said. */
export interface Applied {
  hash: string
  /** The migration's own date, which is what the two lists are matched by. */
  when: number
}

/**
 * The migrations that still have to be applied. Compares the two lists line by
 * line: the date of the newest line alone would hide a migration that was merged
 * after a newer one. Throws when the database is not simply behind.
 */
export function pendingMigrations(
  applied: readonly Applied[],
  migrations: readonly Migration[] = MIGRATIONS
): Migration[] {
  const newestApplied = Math.max(0, ...applied.map(({ when }) => when))
  const pending: Migration[] = []
  for (const migration of migrations) {
    const { tag, when } = migration
    const lines = applied.filter((line) => line.when === when)
    if (lines.some(({ hash }) => hash !== hashOf(migration)))
      throw new SchemaError(
        `Migration ${tag} is not the one that was applied: its text has changed since.`
      )
    if (lines.length > 0) continue
    if (when <= newestApplied)
      throw new SchemaError(
        `Migration ${tag} was never applied, but a newer one was. Generate it again, so that it is the newest.`
      )
    pending.push(migration)
  }
  // Newer ones that this code does not know are fine: during a deployment the version before runs on for a while.
  const newestKnown = Math.max(0, ...migrations.map(({ when }) => when))
  const known = new Set(migrations.map(({ when }) => when))
  for (const { when } of applied)
    if (when <= newestKnown && !known.has(when))
      throw new SchemaError(
        `The database has a migration of ${new Date(when).toISOString()} that this code does not have.`
      )
  return pending
}

const hashOf = ({ sql: text }: Migration): string =>
  createHash("sha256").update(text).digest("hex")

/**
 * Migrations that this code runs without. The app must work both before and after
 * one of these. Every other migration has to be in the database before the code is.
 * 0001, 0002 and 0004 only make the database refuse what the app never writes.
 * 0009 and 0010 let it take a reason to wait that no prediction is written with:
 * a market without odds of our own gets no row.
 * 0011 makes the table of what a market settled between yes and no paid. Until it is
 * there, `payouts.ts` keeps that in the document store.
 * 0012 lets a person delete a run on paper. Until it is there nothing was deleted.
 * 0013 makes the list of the days that left the journal for files. Until it is there none did.
 * 0014 lets a run on an exchange that has ended be deleted. Until it is there the database refuses it.
 * 0015 makes the experiment registry. Until it is there, the experiment capabilities say that
 * the registry is not there yet (`experiments.ts`).
 * 0016 adds to an experiment who registered it, its growth, what followed, and where an old one
 * stood. Until it is there they say the same.
 * 0017 makes the Lab's store: plans, readings and steps of experiments, and strategies with
 * their versions. Until it is there, experiments are registered, imported, read and judged as
 * before without a plan, and what needs the new tables says so and throws nothing.
 * 0018 adds the coin's price on an exchange to a prediction, and takes one without odds of our
 * own. Until it is there, predictions are copied and read without that price (`journal.ts`,
 * `journal-queries.ts`), and those without odds are only in the archive.
 * 0019 makes what users are called and which strategies they were given. Until it is there
 * nobody but the owner has either, and nothing of the owner's asks for it.
 * 0020 lets a tenant read what markets paid. Until it is there a member's record of a bot
 * cannot be read. The owner's can: it is read without that role.
 * 0021 makes the links that sign somebody in by mail. Until it is there nobody but the owner
 * comes in, with the access key, and a session of theirs counts (`server/owner-sessions.ts` of the
 * web app).
 * 0022 writes down what kind of Kalshi key somebody saved. Until it is there the settings cannot
 * show or save one, and no bot, price or job asks for it.
 * 0023 makes what the super user shared with users. Until it is there nothing is shared, and
 * nothing of the owner's asks for it but the page that shares.
 * 0024 makes the ledger of the factory. Until it is there its loop does nothing and says so
 * (`factory-ledger.ts`).
 * 0025 makes the log of moves of the bench. Until it is there the job that fills it says that the
 * database has none yet, and the bench tells no moves and no "since" (`bench-moves.ts`).
 */
const CAN_WAIT: ReadonlySet<string> = new Set([
  "0001_allowed_values",
  "0002_validate_allowed_values",
  "0004_validate_saved_pick",
  "0009_predictions_no_model",
  "0010_validate_predictions_no_model",
  "0011_market_payouts",
  "0012_deleted_runs",
  "0013_packed_days",
  "0014_delete_ended_exchange_runs",
  "0015_experiments",
  "0016_experiment_origin",
  "0017_lab_store",
  "0018_prediction_spot",
  "0019_tenants",
  "0020_shared_market",
  "0021_sign_in",
  "0022_kalshi_key_facts",
  "0023_strategy_offers",
  "0024_factory_ledger",
  "0025_bench_moves",
])

/** Rejects unless the database has what this code needs. One query, and it only reads. */
export async function checkSchema(
  db: Db,
  migrations: readonly Migration[] = MIGRATIONS
): Promise<void> {
  const missing = pendingMigrations(
    await appliedMigrations(db),
    migrations
  ).find(({ tag }) => !CAN_WAIT.has(tag))
  if (missing)
    throw new SchemaError(
      `The database does not have migration ${missing.tag} yet. Run the deploy step: packages/db/scripts/README.md.`
    )
}

/**
 * Creates or updates the tables: the deploy step, and how a test gets a database.
 * One query when there is nothing to do. Every migration is a transaction of its
 * own, so a lock that one needs is gone before the next one reads a large table.
 * Two that start together take turns, and one that fails leaves nothing behind.
 */
export async function ensureSchema(
  db: Db,
  migrations: readonly Migration[] = MIGRATIONS
): Promise<void> {
  const applied = await appliedMigrations(db)
  let left = pendingMigrations(applied, migrations).length
  while (left > 0) left = await applyNext(db, migrations)
}

/** Applies the oldest migration that is missing. Returns how many are left. */
const applyNext = (db: Db, migrations: readonly Migration[]): Promise<number> =>
  db.transaction(async (tx) => {
    // Another deployment may need long for a large table. Only the locks on tables that the app uses have a limit.
    await tx.execute(sql`select pg_advisory_xact_lock(${MIGRATION_LOCK})`)
    await tx.execute(sql`set local lock_timeout = '20s'`)
    await tx.execute(sql`create schema if not exists drizzle`)
    await tx.execute(
      sql`create table if not exists ${migrationLog} (id serial primary key, hash text not null, created_at bigint)`
    )
    // Asked again: somebody else may have gone on while this one waited for the lock.
    const [next, ...rest] = pendingMigrations(
      await appliedMigrations(tx),
      migrations
    )
    if (!next) return 0
    for (const statement of next.sql.split("--> statement-breakpoint"))
      await tx.execute(sql.raw(statement))
    await tx
      .insert(migrationLog)
      .values({ hash: hashOf(next), createdAt: next.when })
    return rest.length
  })

/** Everything that was ever applied. Empty for a new database. */
export async function appliedMigrations(db: Db): Promise<Applied[]> {
  try {
    const rows = await db.select().from(migrationLog)
    return rows.map(({ hash, createdAt }) => ({ hash, when: createdAt ?? 0 }))
  } catch (error) {
    // "No such schema" and "no such table".
    if (["3F000", "42P01"].includes(sqlState(error) ?? "")) return []
    throw error
  }
}

/** Postgres's five-character code for what went wrong, however deep the drivers wrapped it. Null for anything else, such as a lost connection. */
export function sqlState(error: unknown): string | null {
  for (let e = error; e instanceof Error; e = e.cause)
    if ("severity" in e && "code" in e && typeof e.code === "string")
      return e.code
  return null
}
