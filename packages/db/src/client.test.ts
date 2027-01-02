import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"

import { ne, sql } from "drizzle-orm"
import { getTableConfig, PgTable } from "drizzle-orm/pg-core"
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import {
  checkSchema,
  ensureSchema,
  getDb,
  pendingMigrations,
  sqlState,
  withStrictTls,
} from "./client"
import { type Migration, MIGRATIONS } from "./migrations"
import * as schema from "./schema"
import { openTestDatabase, type TestDatabase } from "./testing/database"

const tables = Object.values(schema)
  .filter((value) => value instanceof PgTable)
  .map((table) => getTableConfig(table))

const onDisk = (path: string): string =>
  readFileSync(new URL(`../migrations/${path}`, import.meta.url), "utf8")
const journal = JSON.parse(onDisk("meta/_journal.json")) as {
  entries: { tag: string; when: number }[]
}

describe("migrations", () => {
  it("travel inside the code exactly as they are on disk", () => {
    expect(MIGRATIONS).toEqual(
      journal.entries.map(({ tag, when }) => ({
        tag,
        when,
        sql: onDisk(`${tag}.sql`),
      }))
    )
  })

  it("are up to date with schema.ts", async () => {
    const newest = journal.entries.length - 1
    const written = JSON.parse(
      onDisk(`meta/${String(newest).padStart(4, "0")}_snapshot.json`)
    ) as { id: string }
    const now: unknown = generateDrizzleJson(schema, written.id)
    expect(await generateMigration(written, now)).toEqual([])
  })
})

let test: TestDatabase
/** Starts every test without tables. */
let own: TestDatabase
beforeAll(async () => {
  test = await openTestDatabase()
  await Promise.all([ensureSchema(test.db), ensureSchema(test.db)])
})
beforeAll(async () => {
  own = await openTestDatabase()
})
afterAll(() => Promise.all([test.close(), own.close()]))
beforeEach(() =>
  own.postgres.exec("drop schema if exists ktrader, drizzle cascade")
)

describe("onPool", () => {
  it("uses a connection again, unless a transaction failed on it", async () => {
    const work = async () => {
      await test.db.transaction((tx) => tx.execute(sql`select 1`))
      await test.db.execute(sql`select 1`)
      return test.connections()
    }
    const before = await work()
    expect(await work()).toBe(before)
    await expect(
      test.db.transaction((tx) => tx.execute(sql`select 1 / 0`))
    ).rejects.toThrow()
    expect(await work()).toBe(before + 1)
  })
})

describe("ensureSchema", () => {
  const names = async (query: string): Promise<string[]> =>
    (await test.postgres.query<{ name: string }>(query)).rows.map((r) => r.name)
  const tableNames = () =>
    names(
      "select table_name as name from information_schema.tables where table_schema = 'ktrader' and table_type = 'BASE TABLE' order by 1"
    )
  const applied = async () =>
    (
      await test.postgres.query(
        "select created_at from drizzle.ktrader_migrations"
      )
    ).rows.length

  it("creates every table once when two callers start together", async () => {
    expect(await tableNames()).toEqual(tables.map((t) => t.name).sort())
    expect(await applied()).toBe(MIGRATIONS.length)
  })

  it("only reads when there is nothing to do", async () => {
    await test.postgres.exec("set default_transaction_read_only = on")
    try {
      await ensureSchema(test.db)
    } finally {
      await test.postgres.exec("set default_transaction_read_only = off")
    }
  })

  it("leaves nothing behind when a migration fails, and can then be run again", async () => {
    const when = (MIGRATIONS.at(-1)?.when ?? 0) + 1
    const attempt = (statement: string) =>
      ensureSchema(test.db, [
        ...MIGRATIONS,
        {
          tag: "next",
          when,
          sql: `create table ktrader.extra (id int);\n--> statement-breakpoint\n${statement}`,
        },
      ])

    await expect(
      attempt("alter table ktrader.nothing add x int")
    ).rejects.toThrow()
    expect(await tableNames()).not.toContain("extra")
    expect(await applied()).toBe(MIGRATIONS.length)

    await attempt("alter table ktrader.extra add x int")
    expect(await tableNames()).toContain("extra")
    expect(await applied()).toBe(MIGRATIONS.length + 1)

    // A function still running the previous version of the app must not touch newer tables.
    await ensureSchema(test.db)
    await test.postgres.exec("drop table ktrader.extra")
  })

  it("keeps the migrations that worked when a later one fails", async () => {
    const good = later("good", 1, "create table ktrader.good (id int)")
    const bad = later("bad", 2, "alter table ktrader.nothing add x int")
    await expect(
      ensureSchema(own.db, [...MIGRATIONS, good, bad])
    ).rejects.toThrow("ktrader.nothing")
    await checkSchema(own.db, [...MIGRATIONS, good])
    await expect(
      checkSchema(own.db, [...MIGRATIONS, good, bad])
    ).rejects.toThrow("migration bad")
  })

  it("names an older migration that arrives after a newer one, and does not apply it", async () => {
    const older = later("older", 1, "create table ktrader.older (id int)")
    const newer = later("newer", 2, "create table ktrader.newer (id int)")
    await ensureSchema(own.db, [...MIGRATIONS, newer])
    for (const all of [
      [...MIGRATIONS, older, newer],
      [...MIGRATIONS, newer, older],
      [...MIGRATIONS, older],
    ])
      for (const work of [ensureSchema, checkSchema])
        await expect(work(own.db, all)).rejects.toThrow("Migration older")
    const { rows } = await own.postgres.query(
      "select to_regclass('ktrader.older') as older"
    )
    expect(rows).toEqual([{ older: null }])
  })

  it("starts the key of every table that belongs to somebody with its owner", async () => {
    const keys = await test.postgres.query<{ table: string; first: string }>(`
      select c.relname as table, a.attname as first
      from pg_index i
      join pg_class c on c.oid = i.indrelid
      join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
      where i.indisprimary and c.relnamespace = 'ktrader'::regnamespace`)
    const first = new Map(keys.rows.map((row) => [row.table, row.first]))
    const personal = tables.filter((t) =>
      t.columns.some((column) => column.name === "user_id")
    )
    expect(personal.map((t) => t.name).sort()).toEqual([
      "alerts",
      "api_credentials",
      "bot_equity",
      "bot_fills",
      "bot_orders",
      "bot_runs",
      "consents",
      "deleted_runs",
      "experiment_readings",
      "experiment_steps",
      "experiment_strategies",
      "experiments",
      "members",
      "saved_rules",
      "settings",
      "sign_in_links",
      "strategy_shares",
      "trials",
      "user_access",
      "user_profiles",
    ])
    const accounts = tables.filter(({ name, columns }) => {
      // The log has lines about no account.
      if (name === "audit_log") return false
      return columns.some((column) => column.name === "account_id")
    })
    // Tables from before there were accounts still begin with the person.
    const before = personal.filter(
      ({ name }) =>
        ![
          "consents",
          "members",
          "sign_in_links",
          "strategy_shares",
          "user_access",
          "user_profiles",
        ].includes(name)
    )
    for (const { name } of before) expect(first.get(name)).toBe("user_id")
    for (const { name } of accounts)
      if (!before.some((table) => table.name === name))
        expect([name, first.get(name)]).toEqual([name, "account_id"])
  })

  it("keeps money and prices as whole numbers and times with a time zone", () => {
    for (const { name, columns } of tables)
      for (const column of columns) {
        const type = column.getSQLType()
        const where = `${name}.${column.name}`
        if (
          /^(yes|no|profit|cost|effective|pnl|fees?|.*qty)$/.test(column.name)
        )
          expect([where, type]).toEqual([where, "bigint"])
        // Averages are the one kind of price that need not fall on a whole unit.
        if (/^(bid|ask|price|max_price|worst_price)$/.test(column.name))
          expect([where, type]).toEqual([where, "integer"])
        if (/(^|_)ts$/.test(column.name))
          expect([where, type]).toEqual([where, "timestamp with time zone"])
      }
  })

  it("returns every moment exactly, whatever time zone the session uses", async () => {
    const moments = [
      0, 1, 1_798_419_600_100, 1_798_419_600_120, 1_798_419_600_123,
    ]
    await test.db.insert(schema.users).values(
      moments.map((createdTs) => ({
        id: String(createdTs),
        role: "member" as const,
        createdTs,
      }))
    )
    for (const zone of ["UTC", "America/New_York", "Asia/Kolkata"]) {
      await test.postgres.exec(`set time zone '${zone}'`)
      const rows = await test.db
        .select()
        .from(schema.users)
        // The first migration for accounts makes this one.
        .where(ne(schema.users.id, "owner"))
      expect(rows.map((r) => r.createdTs).sort((a, b) => a - b)).toEqual(
        moments
      )
    }
    await test.postgres.exec("set time zone 'UTC'")
  })

  it("names what went wrong only when Postgres itself said so", async () => {
    const failure = await test.db.execute(sql`select 1 / 0`).then(
      () => null,
      (error: unknown) => error
    )
    expect(sqlState(failure)).toBe("22012")
    expect(sqlState(Object.assign(new Error("gone"), { code: "EPIPE" }))).toBe(
      null
    )
    expect(sqlState("text")).toBe(null)
  })
})

/** A migration that is `steps` newer than the newest one there is. */
const later = (tag: string, steps: number, text: string): Migration => ({
  tag,
  when: (MIGRATIONS.at(-1)?.when ?? 0) + steps,
  sql: text,
})

describe("pendingMigrations", () => {
  const list = ["a", "b", "c"].map((tag, i) => later(tag, i + 1, tag))
  const [a, b, c] = list as [Migration, Migration, Migration]
  const applied = (...migrations: Migration[]) =>
    migrations.map(({ sql: text, when }) => ({
      hash: createHash("sha256").update(text).digest("hex"),
      when,
    }))

  it("lists what is missing at the end", () => {
    expect(pendingMigrations([], list)).toEqual(list)
    expect(pendingMigrations(applied(a), list)).toEqual([b, c])
    expect(pendingMigrations(applied(c, a, b), list)).toEqual([])
  })

  it("does not mind newer ones that this version of the code does not know", () => {
    expect(pendingMigrations(applied(a, b, c), [a, b])).toEqual([])
  })

  it("names a gap, a changed text and one it should know", () => {
    expect(() => pendingMigrations(applied(a, c), list)).toThrow("Migration b")
    expect(() =>
      pendingMigrations(applied(a, { ...b, sql: "other" }, c), list)
    ).toThrow("Migration b")
    expect(() => pendingMigrations(applied(a, b, c), [a, c])).toThrow(
      new Date(b.when).toISOString()
    )
  })
})

describe("checkSchema", () => {
  it("refuses an empty database and leaves it empty", async () => {
    await expect(checkSchema(own.db)).rejects.toThrow("0000_init")
    const { rows } = await own.postgres.query(
      "select nspname from pg_namespace where nspname in ('ktrader', 'drizzle')"
    )
    expect(rows).toEqual([])
  })

  it("lets the app run before the migrations that can wait", async () => {
    await ensureSchema(own.db, MIGRATIONS.slice(0, 1))
    await checkSchema(own.db, MIGRATIONS.slice(0, 3))
  })
})

describe("getDb", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("is null when no database is connected", async () => {
    for (const url of [undefined, ""]) {
      vi.stubEnv("DATABASE_URL", url)
      expect(await getDb()).toBe(null)
    }
  })

  it("rejects when the database cannot be reached, and tries again next time", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://nobody:secret@127.0.0.1:1/nothing")
    const attempt = () =>
      getDb().then(
        () => null,
        (error: unknown) => error
      )
    const first = await attempt()
    const second = await attempt()
    expect(first).toBeInstanceOf(Error)
    expect(second).toBeInstanceOf(Error)
    expect(second).not.toBe(first)
    expect(JSON.stringify([first, String(first)])).not.toContain("secret")
  })
})

describe("withStrictTls", () => {
  it("asks for a checked certificate and changes nothing else", () => {
    const url = "postgresql://user:p%40ss%3Fsslmode=require@db.example.com/db"
    expect(
      withStrictTls(`${url}?sslmode=require&channel_binding=require`)
    ).toBe(`${url}?sslmode=verify-full&channel_binding=require`)
    expect(withStrictTls(`${url}?channel_binding=require&sslmode=prefer`)).toBe(
      `${url}?channel_binding=require&sslmode=verify-full`
    )
    for (const same of [
      "postgres://localhost/db",
      "postgres://localhost/db?sslmode=disable",
      "postgres://localhost/db?sslmode=verify-full",
    ])
      expect(withStrictTls(same)).toBe(same)
  })
})
