/**
 * The Postgres connection and its tables. Server only.
 *
 * Neon's free plan gives 100 compute-hours a month and puts the database to sleep
 * after five idle minutes, so waking it for one query costs five minutes. Nothing
 * that runs on a timer may use this more often than `flushJournal` does.
 */
import { createHash } from "node:crypto"

import { attachDatabasePool } from "@vercel/functions/db-connections"
import { max, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import {
  bigint,
  type PgDatabase,
  type PgQueryResultHKT,
  pgSchema,
  text,
} from "drizzle-orm/pg-core"
import { Pool } from "pg"

import { type Migration, MIGRATIONS } from "./migrations"

/** Any Postgres: a pool, a transaction, or the in-process one the tests use. */
export type Db = PgDatabase<PgQueryResultHKT>

let current: Promise<Db> | null = null

/**
 * The database with its tables in place, or null when none is connected. Rejects
 * when there is one but it cannot be reached; the next call then tries again.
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

async function open(url: string): Promise<Db> {
  const pool = new Pool({
    connectionString: withStrictTls(url),
    // Neon pools connections itself, so a few per function are plenty.
    max: 3,
    // The function stays alive this long after a query to close its connections properly.
    idleTimeoutMillis: 5_000,
    connectionTimeoutMillis: 15_000,
    query_timeout: 30_000,
    allowExitOnIdle: true,
  })
  // Neon drops idle connections when it goes to sleep. Without a listener that would end the process.
  pool.on("error", () => undefined)
  attachDatabasePool(pool)
  const db = onPool(pool)
  try {
    await ensureSchema(db)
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
 */
export function withStrictTls(url: string): string {
  return url.replace(
    /([?&]sslmode=)(?:prefer|require|verify-ca)\b/,
    "$1verify-full"
  )
}

/** Where drizzle-kit keeps its own log, so that `drizzle-kit migrate` and the app agree on what has been applied. */
const migrationLog = pgSchema("drizzle").table("ktrader_migrations", {
  hash: text("hash").notNull(),
  createdAt: bigint("created_at", { mode: "number" }),
})

/** Any fixed number: whoever holds this lock is the one changing the tables. */
const MIGRATION_LOCK = 5_842_917

/**
 * Creates or updates the tables. One cheap query when there is nothing to do.
 * Two functions starting together take turns, and an interrupted migration
 * leaves nothing behind.
 */
export async function ensureSchema(
  db: Db,
  migrations: readonly Migration[] = MIGRATIONS
): Promise<void> {
  const newest = migrations.at(-1)?.when ?? 0
  if ((await lastApplied(db)) >= newest) return

  await db.transaction(async (tx) => {
    await tx.execute(sql`set local lock_timeout = '20s'`)
    await tx.execute(sql`select pg_advisory_xact_lock(${MIGRATION_LOCK})`)
    await tx.execute(sql`create schema if not exists drizzle`)
    await tx.execute(
      sql`create table if not exists ${migrationLog} (id serial primary key, hash text not null, created_at bigint)`
    )
    // Asked again: somebody else may have finished while this one waited for the lock.
    const applied = await lastApplied(tx)
    for (const migration of migrations) {
      if (migration.when <= applied) continue
      for (const statement of migration.sql.split("--> statement-breakpoint"))
        await tx.execute(sql.raw(statement))
      await tx.insert(migrationLog).values({
        hash: createHash("sha256").update(migration.sql).digest("hex"),
        createdAt: migration.when,
      })
    }
  })
}

/** When the newest applied migration was written. 0 for a new database. */
async function lastApplied(db: Db): Promise<number> {
  try {
    const [row] = await db
      .select({ when: max(migrationLog.createdAt) })
      .from(migrationLog)
    return row?.when ?? 0
  } catch (error) {
    // "No such schema" and "no such table".
    if (["3F000", "42P01"].includes(sqlState(error) ?? "")) return 0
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
