/** The check of the migrations on a real Postgres (CI's job "migrations") keeps to a test server. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { fill, testServer } from "../scripts/upgrade-check"
import { ensureSchema } from "./client"
import { MIGRATIONS } from "./migrations"
import { openTestDatabase, type TestDatabase } from "./testing/database"

describe("where the check of the migrations may run", () => {
  it("takes a server on this machine", () => {
    expect(
      testServer("postgres://postgres:x@127.0.0.1:5432/postgres").port
    ).toBe("5432")
  })

  it("refuses every other address", () => {
    for (const url of [
      undefined,
      "",
      "postgres://u:p@db.ktrader.internal:5432/ktrader",
      "postgres://u:p@127.0.0.1.example.com/postgres",
      "postgres://u:p@127.0.0.1/postgres?host=db.ktrader.internal",
    ])
      expect(() => testServer(url)).toThrow("at 127.0.0.1")
  })
})

describe("the rows that a migration is tried against", () => {
  let test: TestDatabase
  beforeAll(async () => {
    test = await openTestDatabase()
  })
  afterAll(() => test.close())
  beforeEach(() =>
    test.postgres.exec("drop schema if exists ktrader, drizzle cascade")
  )

  const run = (statement: string) => test.postgres.query(statement)
  const values = async (statement: string) => (await run(statement)).rows

  // The first: a new table without a row in scripts/sample-rows.ts fails here, by name.
  it("are in every table, as it is now and as it first was", async () => {
    for (const migrations of [MIGRATIONS, MIGRATIONS.slice(0, 1)]) {
      await test.postgres.exec("drop schema if exists ktrader, drizzle cascade")
      await ensureSchema(test.db, migrations)
      await fill(run)
    }
  })

  it("name every table that gets none", async () => {
    await ensureSchema(test.db)
    await test.postgres.exec(
      "create table ktrader.zz_new (id int); create table ktrader.aa_new (id int)"
    )
    await expect(fill(run)).rejects.toThrow("No row in: aa_new, zz_new.")
  })

  it("are those of the commit before, and of today where it had none", async () => {
    await ensureSchema(test.db)
    await fill(run, {
      OTHER_ROWS: {
        settings: {
          user_id: "'a'",
          key: "'before'",
          value: "'1'",
          updated_ts: "now()",
        },
      },
    })
    expect(await values("select key from ktrader.settings")).toEqual([
      { key: "before" },
    ])
    expect(await values("select id from ktrader.alerts")).toEqual([
      { id: "alert" },
    ])
    // The run of the other rows is still there: the row of a delete took nothing.
    expect(await values("select id from ktrader.bot_runs")).toEqual([
      { id: "run" },
    ])
  })
})
