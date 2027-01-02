/**
 * The two logins, made with the very file that the owner runs, by a login that is
 * no superuser, as on Neon.
 */
import { readFileSync } from "node:fs"

import { sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { deploy } from "../scripts/migrate"
import { checkSchema, ensureSchema, sqlState } from "./client"
import { MIGRATIONS } from "./migrations"
import { listRuns, saveBotHistory } from "./personal"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import { fill, NOW, order, run } from "./testing/samples"
import { getViewer } from "./viewer"

const read = (name: string) =>
  readFileSync(new URL(`../scripts/${name}`, import.meta.url), "utf8")
const LOGINS = read("logins.sql")
// The two ways of README.md: a new database, and one where a login owns the tables already.
const [, HOW = ""] = read("README.md").split("## Making the two logins, once")
const [NEW_DATABASE = "", TAKE_OVER = ""] = HOW.split(
  "**A database where one login owns"
)
/** The statements of README.md that begin so, each on a line of its own there. */
const statements = (part: string, begin: string): string[] =>
  part.match(new RegExp(`^ *${begin}\\b.*;$`, "gm")) ?? []
/** Which of the two logins Postgres lets in, once each has its password. */
const canSignIn = async ({ postgres }: TestDatabase) =>
  (
    await postgres.query<{ rolname: string }>(
      `select rolname from pg_roles where rolcanlogin
         and rolname in ('ktrader_migrator', 'ktrader_runtime') order by 1`
    )
  ).rows.map((row) => row.rolname)
const BOTH = ["ktrader_migrator", "ktrader_runtime"]

let test: TestDatabase
const signIn = (login: string) =>
  test.postgres.exec(`set session authorization ${login}`)
/** What Postgres answers: null when it did it, or its code. */
const answer = (statement: string): Promise<string | null> =>
  test.postgres.exec(statement).then(
    () => null,
    (error: unknown) => sqlState(error) ?? String(error)
  )

beforeAll(async () => {
  test = await openTestDatabase()
  await test.postgres.exec(`
    create role today login createrole;
    do $$ begin
      execute format('alter database %I owner to today', current_database());
    end $$;`)
  await signIn("today")
  await ensureSchema(test.db)
  await test.postgres.exec(LOGINS)
  await test.postgres.exec(LOGINS)
})
afterAll(() => test.close())

describe("the login of the app", () => {
  it("cannot make, change or drop a table, or become somebody who can", async () => {
    await signIn("ktrader_runtime")
    for (const statement of [
      "create table ktrader.mine (id int)",
      "create table public.mine (id int)",
      "create table drizzle.mine (id int)",
      "create temporary table mine (id int)",
      "create schema mine",
      "create index mine on ktrader.users (role)",
      "alter table ktrader.users add mine int",
      "alter table ktrader.bot_orders drop constraint bot_orders_filled_qty",
      "alter table ktrader.users owner to ktrader_runtime",
      "drop table ktrader.alerts",
      "drop schema ktrader cascade",
      "truncate ktrader.alerts",
      "insert into drizzle.ktrader_migrations (hash, created_at) values ('mine', 1)",
      "delete from drizzle.ktrader_migrations",
      "set role ktrader_migrator",
      "create role mine",
    ])
      // "insufficient_privilege"
      expect([statement, await answer(statement)]).toEqual([statement, "42501"])
  })

  it("starts, reads and writes", async () => {
    await signIn("ktrader_runtime")
    await checkSchema(test.db)
    const viewer = await getViewer()
    await saveBotHistory(test.db, viewer, {
      run: run(),
      orders: [order({ filledQty: 300 })],
      fills: [fill()],
      equity: [{ ts: NOW, pnl: 1 }],
    })
    expect((await listRuns(test.db, viewer)).rows).toHaveLength(1)
  })
})

it("lets the deploy step go on with its own login, and the app use the new table", async () => {
  await signIn("ktrader_migrator")
  await ensureSchema(test.db)
  const next = {
    tag: "next",
    when: (MIGRATIONS.at(-1)?.when ?? 0) + 1,
    sql: "create table ktrader.next (id serial primary key, note text);\n--> statement-breakpoint\nalter table ktrader.users add next text",
  }
  await ensureSchema(test.db, [...MIGRATIONS, next])

  await signIn("ktrader_runtime")
  await checkSchema(test.db, [...MIGRATIONS, next])
  await test.db.execute(sql`insert into ktrader.next (note) values ('new')`)
  expect(await answer("alter table ktrader.next add mine int")).toBe("42501")
})

it("keeps the login of today working until the app has changed over", async () => {
  await signIn("today")
  await checkSchema(test.db)
  expect(
    await answer(
      "insert into ktrader.settings select id, 'key', '1', now() from ktrader.users"
    )
  ).toBe(null)
  expect(await answer("alter table ktrader.settings add mine int")).toBe(null)
})

it("keeps the login of today working when it is done as README.md says, by a superuser", async () => {
  const [grant] = statements(TAKE_OVER, "GRANT ktrader_migrator")
  expect(grant).toBeDefined()
  const own = await openTestDatabase()
  try {
    const { postgres, db } = own
    await postgres.exec(`
      create role today login createrole;
      do $$ begin
        execute format('alter database %I owner to today', current_database());
      end $$;
      set session authorization today;`)
    await ensureSchema(db)
    await postgres.exec("set session authorization postgres")
    await postgres.exec(String(grant).replace("<today's login>", "today"))
    await postgres.exec(LOGINS)
    for (const statement of statements(TAKE_OVER, "ALTER ROLE"))
      await postgres.exec(statement)
    expect(await canSignIn(own)).toEqual(BOTH)
    await postgres.exec("set session authorization today")
    await checkSchema(db)
    await postgres.exec(
      "insert into ktrader.settings select id, 'key', '1', now() from ktrader.users"
    )
  } finally {
    await own.close()
  }
})

it("gives the roles of the tenants back to a database that was moved without them", async () => {
  const own = await openTestDatabase()
  try {
    const { postgres, db } = own
    const as = (login: string) =>
      postgres.exec(`set session authorization ${login}`)
    const said = async (): Promise<string> => {
      const lines: string[] = []
      await deploy(db, { onlyLook: true, say: (line) => lines.push(line) })
      return lines.join("\n")
    }
    /** Whether the login of the app can work for a tenant, and for all of them. */
    const canTake = async (): Promise<boolean[]> => {
      await as("ktrader_runtime")
      const can = []
      for (const role of ["ktrader_app", "ktrader_operator"])
        can.push(
          await postgres.exec(`begin; set local role ${role}; rollback`).then(
            () => true,
            async () => {
              await postgres.exec("rollback")
              return false
            }
          )
        )
      await as("postgres")
      return can
    }
    await ensureSchema(db)
    await postgres.exec(LOGINS)
    await postgres.exec("alter role ktrader_runtime login")
    expect(await canTake()).toEqual([true, true])
    expect(await said()).not.toContain("WARNING")

    await postgres.exec(
      "revoke ktrader_app, ktrader_operator from ktrader_runtime, ktrader_migrator"
    )
    expect(await canTake()).toEqual([false, false])
    expect(await said()).toContain(
      "WARNING: ktrader_runtime cannot take the role ktrader_app or ktrader_operator"
    )

    const [line, ...more] = statements(
      HOW.split("**A database that was moved")[1] ?? "",
      "GRANT ktrader_app"
    )
    expect(more).toEqual([])
    for (const mending of [String(line), LOGINS]) {
      await postgres.exec(
        "revoke ktrader_app, ktrader_operator from ktrader_runtime, ktrader_migrator"
      )
      await postgres.exec(mending)
      expect(await canTake()).toEqual([true, true])
      expect(await said()).not.toContain("WARNING")
    }
  } finally {
    await own.close()
  }
})

it("makes both logins of a new database as README.md says", async () => {
  const own = await openTestDatabase()
  try {
    const { postgres, db } = own
    for (const statement of statements(NEW_DATABASE, "CREATE ROLE"))
      await postgres.exec(statement)
    // The test has one database, so that one gets the owner that a new one would get.
    await postgres.exec(`do $$ begin
      execute format('alter database %I owner to ktrader_migrator', current_database());
    end $$;`)
    await postgres.exec("set session authorization ktrader_migrator")
    await ensureSchema(db)
    await postgres.exec("set session authorization postgres")
    await postgres.exec(LOGINS)
    for (const statement of statements(NEW_DATABASE, "ALTER ROLE"))
      await postgres.exec(statement)
    expect(await canSignIn(own)).toEqual(BOTH)
    await postgres.exec("set session authorization ktrader_runtime")
    await checkSchema(db)
  } finally {
    await own.close()
  }
})
