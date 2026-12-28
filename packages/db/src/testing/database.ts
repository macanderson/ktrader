/**
 * A real Postgres inside the test process, reached through the same driver as in
 * production, so numbers, arrays and times are read back the way they will be.
 */
import { PGlite } from "@electric-sql/pglite"
import { createPgConfig } from "@electric-sql/pglite/node-postgres"
import { Client, Pool } from "pg"
import { vi } from "vitest"

import { type Db, onPool } from "../client"

// It has to share the processor, so on a busy machine everything it does takes long.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

/** Does `work`, or not: a test can break the connection here. */
export type Around = <T>(work: () => Promise<T>) => Promise<T>

export interface TestDatabase {
  db: Db
  postgres: PGlite
  /** How many connections have been made so far. */
  connections(): number
  close(): Promise<void>
}

/** The two ways in which the app may be signed in. Neither is a superuser or can get around a policy. */
export type Login = "table_owner" | "ktrader_runtime"
export const LOGINS: readonly Login[] = ["table_owner", "ktrader_runtime"]

/** From here on the test is signed in as somebody who makes the tables and owns them. */
export const signInAsOwner = ({ postgres }: TestDatabase): Promise<unknown> =>
  postgres.exec(`
    create role table_owner login createrole;
    do $$ begin
      execute format('grant create on database %I to table_owner', current_database());
    end $$;
    set session authorization table_owner;`)

/**
 * From here on the test is signed in with the login that the app has. Call it as
 * the owner, once the tables are there. `ktrader_runtime` may read and write the
 * rows of every table and owns none.
 */
export const signInAsApp = (
  { postgres }: TestDatabase,
  login: Login
): Promise<unknown> =>
  postgres.exec(`
    grant select, insert, update, delete on all tables in schema ktrader to ktrader_runtime;
    set session authorization ${login};`)

/**
 * Empties every table, but for the one account that the migrations make. Much
 * faster than a new database. The triggers rest meanwhile: some tables are only
 * ever added to.
 */
export const startOver = ({ postgres }: TestDatabase): Promise<unknown> =>
  postgres.exec(`
    set session_replication_role = replica;
    do $$ begin
      execute (
        select 'truncate ' || string_agg(format('ktrader.%I', tablename), ', ')
        from pg_tables where schemaname = 'ktrader');
    end $$;
    set session_replication_role = origin;
    insert into ktrader.accounts values ('owner', 'Owner', 'active', now());
    insert into ktrader.users (id, role) values ('owner', 'owner');
    insert into ktrader.members values ('owner', 'owner', 'owner');`)

/** `around` is called for every SQL statement, BEGIN and COMMIT included. */
export async function openTestDatabase(
  around: Around = (work) => work()
): Promise<TestDatabase> {
  const postgres = await PGlite.create()
  let connections = 0
  type Query = (...args: unknown[]) => Promise<unknown>
  const guarded = (target: object & { query: unknown }): void => {
    const query = (target.query as Query).bind(target)
    target.query = (...args: unknown[]) =>
      // `pool.query` hands a callback on to its client: that one was counted already.
      typeof args.at(-1) === "function"
        ? query(...args)
        : around(() => query(...args))
  }
  class InProcessClient extends Client {
    constructor() {
      const config = createPgConfig(postgres)
      const parse = config.connection.parse.bind(config.connection)
      // Drizzle puts its result parsers in `types`, where PGlite's adapter expects a list of type ids.
      config.connection.parse = (query: object) => {
        parse({ ...query, types: undefined })
      }
      super(config)
      connections += 1
      guarded(this)
    }
  }
  // One at a time: every connection ends up in the same single session.
  const pool = new Pool({
    Client: InProcessClient,
    max: 1,
    idleTimeoutMillis: 0,
  })
  guarded(pool)
  return {
    db: onPool(pool),
    postgres,
    connections: () => connections,
    async close() {
      await pool.end()
      await postgres.close()
    },
  }
}
