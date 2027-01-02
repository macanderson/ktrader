/**
 * What `0019_tenants` does to a database that is in use: nothing of the owner's changes, a bot
 * from before goes on writing, and it can run again.
 */
import { afterAll, beforeAll, expect, it } from "vitest"

import { ensureSchema } from "./client"
import { registerExperiment } from "./experiments"
import { MIGRATIONS } from "./migrations"
import {
  listRuns,
  recordTrial,
  saveBotHistory,
  saveRule,
  saveSetting,
} from "./personal"
import { registerStrategy } from "./strategies"
import { tenantOf } from "./tenant"
import {
  openTestDatabase,
  signInAsOwner,
  type TestDatabase,
} from "./testing/database"
import {
  experimentWish,
  fill,
  NOW,
  order,
  RULE,
  run,
  strategyWish,
  trial,
} from "./testing/samples"
import { getViewer, type Viewer } from "./viewer"

const BEFORE = MIGRATIONS.slice(
  0,
  MIGRATIONS.findIndex(({ tag }) => tag.endsWith("_tenants"))
)
const MADE = [
  "sign_in_links",
  "strategy_offers",
  "strategy_shares",
  "user_access",
  "user_profiles",
]
/** Tables that later migrations added. They are empty too. */
const MADE_LATER = ["bench_moves", "factory_ledger", "factory_link"]

let test: TestDatabase
let owner: Viewer
beforeAll(async () => {
  test = await openTestDatabase()
  await signInAsOwner(test)
  await ensureSchema(test.db, BEFORE)
  owner = await getViewer()
})
afterAll(() => test.close())

/** Every row of every table, and the rules that each table has. */
async function everything(): Promise<Record<string, string[]>> {
  const tables = await test.postgres.query<{ name: string }>(
    "select tablename as name from pg_tables where schemaname = 'ktrader' order by 1"
  )
  const all: Record<string, string[]> = {}
  for (const { name } of tables.rows) {
    const { rows } = await test.postgres.query<{ row: string }>(
      `select to_jsonb(t)::text as row from ktrader."${name}" t order by 1`
    )
    all[name] = rows.map(({ row }) => row)
  }
  return all
}

/** What a bot writes about a run that goes on, as it did before the migration. */
const writes = (n: number): Promise<void> =>
  saveBotHistory(test.db, owner, {
    run: run({ id: "going", updatedTs: NOW + n }),
    orders: [order({ clientId: `going-${n}` })],
    fills: [fill({ id: `fill-${n}`, clientId: `going-${n}` })],
    equity: [{ ts: NOW + n, pnl: n }],
  })

it("leaves every row as it was, adds empty tables only, and can run again", async () => {
  await writes(1)
  await saveRule(test.db, owner, { id: "rule", name: "Mine", rule: RULE }, NOW)
  await saveSetting(test.db, owner, "theme", "dark", NOW)
  await recordTrial(test.db, owner, trial())
  await registerExperiment(test.db, owner, experimentWish(), NOW)
  await registerStrategy(test.db, owner, strategyWish(), NOW)
  const before = await everything()
  expect(before.bot_orders).toHaveLength(1)
  expect(before.experiments).toHaveLength(1)

  await ensureSchema(test.db)
  const after = await everything()
  expect(after).toEqual({
    ...before,
    ...Object.fromEntries([...MADE, ...MADE_LATER].map((name) => [name, []])),
  })
  await ensureSchema(test.db)
  expect(await everything()).toEqual(after)
})

it("has all of it in the owner's tenant", async () => {
  const tenant = tenantOf(owner)
  for (const [table, rows] of Object.entries(await everything()))
    for (const row of rows) {
      const { account_id: account = tenant } = JSON.parse(row) as {
        account_id?: string
      }
      expect(account, table).toBe(tenant)
    }
})

it("lets a bot go on with the run that it had", async () => {
  await writes(2)
  const { rows } = await listRuns(test.db, owner)
  expect(rows).toMatchObject([{ id: "going", updatedTs: NOW + 2 }])
  expect((await everything()).bot_orders).toHaveLength(2)
})

it("is no obstacle on the way back: the version before finds all that it knew", async () => {
  // The commit before starts with its own list of migrations, and leaves the two tables alone.
  await ensureSchema(test.db, BEFORE)
  await writes(3)
  expect((await everything()).bot_orders).toHaveLength(3)
})
