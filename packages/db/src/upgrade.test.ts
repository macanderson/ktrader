/**
 * The version of the app from before there were accounts goes on writing for a
 * while after the tables have changed: a deployment replaces it, but functions
 * that already run finish their work. What it knows is in its last snapshot.
 */
import { readFileSync } from "node:fs"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { listMemberships } from "./accounts"
import { ensureSchema } from "./client"
import { withOperator } from "./tenancy"
import { OPERATOR } from "./testing/accounts"
import {
  BEFORE_ACCOUNTS,
  deployAndSignIn,
  openTestDatabase,
  SETUP_NAMES,
  signInAsOwner,
  type TestDatabase,
} from "./testing/database"

interface OldTable {
  name: string
  columns: Record<string, { name: string; type: string; primaryKey: boolean }>
  compositePrimaryKeys: Record<string, { columns: string[] }>
}

const { tables } = JSON.parse(
  readFileSync(
    new URL(
      `../migrations/meta/${BEFORE_ACCOUNTS.at(-1)?.tag.slice(0, 4)}_snapshot.json`,
      import.meta.url
    ),
    "utf8"
  )
) as { tables: Record<string, OldTable> }

/** In an order in which every row finds the one it points at. */
const old = Object.values(tables).sort((a, b) => rank(a) - rank(b))
function rank({ name }: OldTable): number {
  return ["users", "bot_runs"].indexOf(name) + 1 || 3
}

/** Values by type. A column that takes only certain words has one of them in `WORDS`. */
const VALUES: Record<string, string> = {
  text: "'owner'",
  "text[]": "'{rates}'",
  integer: "1",
  smallint: "1",
  bigint: "1",
  boolean: "true",
  jsonb: "'{}'",
  "double precision": "0.5",
  "double precision[]": "'{0.5}'",
  "timestamp with time zone": "'2026-12-28T13:15:00Z'",
}

const WORDS: Record<string, string> = {
  exchange: "'kalshi'",
  permission: "'read'",
  book: "'bid'",
  tif: "'ioc'",
  status: "'filled'",
  mode: "'paper'",
  stop_reason: "'shutdown'",
  kind: "'updown'",
  result: "'yes'",
  side: "'yes'",
  taker: "'yes'",
  index_source: "'official'",
  tier: "'retail'",
  pick_finish: "'yes'",
  pick_side: "'no'",
  pick_confidence: "'unproven'",
  "predictions.verdict": "'trade'",
  "trials.verdict": "'promising'",
}

/** The way that version saves a row: only the columns it knows, and the new values win. */
function save({ name, columns, compositePrimaryKeys }: OldTable): string {
  const all = Object.values(columns)
  const names = all.map((column) => `"${column.name}"`).join(", ")
  const values = all.map(
    (column) =>
      WORDS[`${name}.${column.name}`] ??
      WORDS[column.name] ??
      VALUES[column.type] ??
      `unknown ${column.type}`
  )
  const key =
    Object.values(compositePrimaryKeys)[0]?.columns ??
    all.filter((column) => column.primaryKey).map((column) => column.name)
  return `insert into ktrader.${name} (${names}) values (${values.join(", ")})
    on conflict (${key.join(", ")}) do update set
    ${all.map((column) => `"${column.name}" = excluded."${column.name}"`).join(", ")}`
}

const read = ({ name, columns }: OldTable): string =>
  `select ${Object.values(columns)
    .map((column) => `"${column.name}"`)
    .join(", ")} from ktrader.${name}`

const count = async ({ postgres }: TestDatabase, table: string) =>
  (await postgres.query(`select 1 from ktrader.${table}`)).rows.length

let test: TestDatabase
beforeEach(async () => {
  test = await openTestDatabase()
  await signInAsOwner(test)
})
afterEach(() => test.close())

describe.each(SETUP_NAMES)("signed in as %s", (setup) => {
  it("lets the version before accounts write and read as before", async () => {
    expect(old).toHaveLength(15)
    await deployAndSignIn(test, setup)
    for (const table of old) {
      await test.postgres.exec(save(table))
      await test.postgres.exec(save(table))
      const { rows } = await test.postgres.query(read(table))
      expect(rows, table.name).toHaveLength(1)
    }
  })

  it("gives every row from before to the owner's account, and changes nothing else", async () => {
    await ensureSchema(test.db, BEFORE_ACCOUNTS)
    for (const table of old) await test.postgres.exec(save(table))
    const all = async () => {
      const found = []
      for (const table of old)
        found.push((await test.postgres.query(read(table))).rows)
      return found
    }
    const before = await all()

    await deployAndSignIn(test, setup)
    expect(await all()).toEqual(before)
    const personal = old.filter(({ columns }) => "user_id" in columns)
    expect(personal).toHaveLength(9)
    for (const { name } of personal) {
      const { rows } = await test.postgres.query(
        `select account_id from ktrader.${name}`
      )
      expect(rows, name).toEqual([{ account_id: "owner" }])
    }
    // It goes on as before with what was there.
    for (const table of old) await test.postgres.exec(save(table))
    expect(await all()).toEqual(before)
    await test.postgres.exec("delete from ktrader.settings")
    expect(await count(test, "settings")).toBe(0)
    // Who belongs to an account takes a role to see.
    const found = await withOperator(
      OPERATOR,
      "test",
      (scope) => listMemberships(scope, "owner"),
      test.db
    )
    expect(found).toEqual([
      { accountId: "owner", userId: "owner", role: "owner" },
    ])
  })
})
