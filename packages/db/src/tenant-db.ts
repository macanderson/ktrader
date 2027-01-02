/**
 * A tenant's sight of the database, as a `Db` that every function here takes.
 *
 * Each statement runs in a transaction that takes the role `ktrader_app` and names the
 * tenant, as `withAccount` does for a piece of work, so row-level security holds for it: a
 * query that forgets to ask for its own rows gets no others, and a table without a grant for
 * tenants refuses. For work that has to happen whole, use `transaction` or `withAccount`.
 *
 * The super user gets the handle itself. Row-level security holds for that one too: of the
 * rows with a tenant it reaches the owner's alone (`tenancy.ts`).
 */
import { drizzle } from "drizzle-orm/node-postgres"
import { PgTransaction } from "drizzle-orm/pg-core"
import type { Pool, PoolClient, QueryConfig, QueryResult } from "pg"

import type { Db } from "./client"
import { app } from "./schema"
import { asTenant } from "./tenancy"
import { isSuperUser, tenantOf } from "./tenant"
import type { Viewer } from "./viewer"

/** What `onPool` and drizzle put on their handle. */
const poolOf = (db: Db): Pool => {
  const pool = (db as Db & { $client?: Partial<Pool> }).$client
  if (db instanceof PgTransaction || typeof pool?.connect !== "function")
    throw new Error(
      "A tenant's handle starts at the pool, not in a transaction."
    )
  return pool as Pool
}

/** Runs one statement as the tenant. A connection that failed half way is closed, never used again. */
async function asked(
  pool: Pool,
  tenant: string,
  query: QueryConfig,
  values: unknown[] | undefined
): Promise<QueryResult> {
  const client: PoolClient = await pool.connect()
  let failed = true
  try {
    await client.query("begin")
    await client.query(
      "select set_config('role', $1, true), set_config('app.account_id', $2, true)",
      [app.name, tenant]
    )
    const result = await client.query(query, values)
    await client.query("commit")
    failed = false
    return result
  } catch (error) {
    await client.query("rollback").then(
      () => (failed = false),
      () => undefined
    )
    throw error
  } finally {
    client.release(failed)
  }
}

export function tenantDb(db: Db, viewer: Viewer): Db {
  const tenant = tenantOf(viewer)
  if (isSuperUser(viewer)) return db
  const pool = poolOf(db)
  const handle: Db = drizzle({
    client: {
      query: (query: QueryConfig, values?: unknown[]) =>
        asked(pool, tenant, query, values),
    } as unknown as Pool,
  })
  handle.transaction = (work, config) =>
    db.transaction(async (tx) => {
      await asTenant(tx, tenant)
      return work(tx)
    }, config)
  return handle
}
