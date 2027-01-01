/**
 * A real Postgres inside the test process, reached through the same driver as in
 * production, so numbers, arrays and times are read back the way they will be.
 */
import { readFileSync } from "node:fs"

import { PGlite } from "@electric-sql/pglite"
import { createPgConfig } from "@electric-sql/pglite/node-postgres"
import { Client, Pool } from "pg"
import { vi } from "vitest"

import { type Db, ensureSchema, onPool } from "../client"
import { type Migration, MIGRATIONS } from "../migrations"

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

/**
 * How the tables came to be and who the app signs in as. The file with the two
 * logins may run before the migrations for accounts or after them. No login here
 * is a superuser or can get around a policy.
 */
export const SETUPS = {
  "the owner of the tables": { logins: "never", app: "table_owner" },
  "ktrader_runtime, made before accounts": {
    logins: "before",
    app: "ktrader_runtime",
  },
  "ktrader_runtime, made after accounts": {
    logins: "after",
    app: "ktrader_runtime",
  },
  "the old owner, once there are logins": {
    logins: "before",
    app: "table_owner",
  },
} as const
export type Setup = keyof typeof SETUPS
export const SETUP_NAMES = Object.keys(SETUPS) as Setup[]

const LOGINS = readFileSync(
  new URL("../../scripts/logins.sql", import.meta.url),
  "utf8"
)

/** The migrations from before there were accounts. */
export const BEFORE_ACCOUNTS: readonly Migration[] = MIGRATIONS.slice(
  0,
  MIGRATIONS.findIndex(({ tag }) => tag.endsWith("_platform_roles"))
)

/** From here on the test is signed in as somebody who makes the tables and owns them, as on Neon. */
export const signInAsOwner = ({ postgres }: TestDatabase): Promise<unknown> =>
  postgres.exec(`
    create role table_owner login createrole;
    do $$ begin
      execute format('alter database %I owner to table_owner', current_database());
    end $$;
    set session authorization table_owner;`)

/** Brings the tables up to date the way the owner of ktrader would, and signs in as the app. Call it as the owner. */
export async function deployAndSignIn(
  { db, postgres }: TestDatabase,
  setup: Setup
): Promise<void> {
  const { logins, app } = SETUPS[setup]
  await ensureSchema(db, BEFORE_ACCOUNTS)
  if (logins === "before") {
    await postgres.exec(LOGINS)
    await postgres.exec("set session authorization ktrader_migrator")
  }
  await ensureSchema(db)
  if (logins === "after") await postgres.exec(LOGINS)
  await postgres.exec(`set session authorization ${app}`)
}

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
      // A statement that failed is answered before Postgres is ready again, and closing it in
      // between throws. One that succeeds is answered after that.
      await pool.query("select 1").catch(() => undefined)
      await pool.end()
      await postgres.close()
    },
  }
}
