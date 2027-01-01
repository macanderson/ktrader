/**
 * The two logins, made with the very file that the owner runs, by a login that is
 * no superuser, as on Neon.
 */
import { readFileSync } from "node:fs"

import { sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { checkSchema, ensureSchema, sqlState } from "./client"
import { MIGRATIONS } from "./migrations"
import { listRuns, saveBotHistory } from "./personal"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import { fill, NOW, order, run } from "./testing/samples"
import { getViewer } from "./viewer"

const LOGINS = readFileSync(
  new URL("../scripts/logins.sql", import.meta.url),
  "utf8"
)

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
  const [grant] =
    /GRANT ktrader_migrator TO <today's login>.*;/.exec(
      readFileSync(new URL("../scripts/README.md", import.meta.url), "utf8")
    ) ?? []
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
    await postgres.exec("set session authorization today")
    await checkSchema(db)
    await postgres.exec(
      "insert into ktrader.settings select id, 'key', '1', now() from ktrader.users"
    )
  } finally {
    await own.close()
  }
})
