import type { Viewer } from "@ktrader/db"
import { memoryStore } from "@ktrader/db/blob"
import type { Db } from "@ktrader/db/client"
import { ensureSchema } from "@ktrader/db/client"
import { readKeptHistory } from "@ktrader/db/statement-kept"
import { addTenant } from "@ktrader/db/testing/accounts"
import {
  openTestDatabase,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import type { ReadOnlyRest } from "@ktrader/kalshi/account-record"
import type { Row } from "@ktrader/kalshi/wire"
import { systemClock } from "@ktrader/live/clock"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { runStatements, type StatementsTools } from "./statement-job"

const OWNER: Viewer = { userId: "owner", role: "owner" }
const ANNA: Viewer = { userId: "anna", role: "member", accountId: "anna" }

const fillOf = (whose: string): Row => ({
  ...{ fill_id: `fill-${whose}`, order_id: `order-${whose}` },
  ...{ ticker: "KXETH15M-A", book_side: "bid", client_order_id: "x-1" },
  ...{ yes_price_dollars: "0.4000", count_fp: "10.00", is_taker: true },
  ...{ fee_cost: "0.070000", created_time: "2026-12-30T17:00:00Z" },
  subaccount_number: 0,
})

/** The account of one person, which answers with their rows alone. */
const accountOf = (
  whose: string,
  refused: readonly string[] = []
): ReadOnlyRest => {
  const rows = (path: string): Promise<Row[]> =>
    refused.some((one) => path.includes(one))
      ? Promise.reject(new Error("Refused."))
      : Promise.resolve(
          path === "/portfolio/fills"
            ? [fillOf(whose)]
            : path === "/portfolio/subaccounts/balances"
              ? [
                  {
                    ...{ subaccount_number: 0, exchange_index: 0 },
                    balance: "12.5000",
                  },
                ]
              : []
        )
  return {
    list: rows,
    read: async (path) => ({ subaccount_balances: await rows(path) }),
  }
}

describe("the statements job", () => {
  let test: TestDatabase
  let db: Db
  const logged = vi.spyOn(console, "error")
  beforeAll(async () => {
    test = await openTestDatabase()
    db = test.db
    await ensureSchema(db)
    await addTenant(db, ANNA)
  })
  afterAll(() => test.close())
  beforeEach(() => void logged.mockReset().mockReturnValue(undefined))

  const tools = (more: Partial<StatementsTools> = {}): StatementsTools => ({
    ...{ store: memoryStore(), clock: systemClock, deadline: Infinity },
    openDb: () => Promise.resolve(db),
    tenants: () => Promise.resolve({ viewers: [OWNER, ANNA], problem: null }),
    accountOf: ({ userId }) => Promise.resolve({ rest: accountOf(userId) }),
    rest: { markets: () => Promise.resolve([]) },
    ...more,
  })

  it("keeps the history of each tenant with that tenant, read with its own key", async () => {
    const all = tools()
    const { did, failed } = await runStatements(all)
    expect(failed).toBeUndefined()
    expect(did).toMatchObject({ read: 2, withoutKey: 0, notRead: 0 })
    for (const viewer of [OWNER, ANNA]) {
      const { fills, readTs } = await readKeptHistory(all.store, viewer)
      expect(fills.map(({ id }) => id)).toEqual([`fill-${viewer.userId}`])
      expect(readTs).toBeGreaterThan(0)
    }
  })

  it("goes on with the next tenant when one cannot be read, and says so without a name", async () => {
    for (const broken of [OWNER, ANNA]) {
      const all = tools({
        accountOf: ({ userId }) =>
          userId === broken.userId
            ? Promise.reject(new Error("No answer."))
            : Promise.resolve({ rest: accountOf(userId) }),
      })
      const { did, failed } = await runStatements(all)
      expect(did).toMatchObject({ read: 1, notRead: 1 })
      expect(failed).toMatch(/^1 of 2 accounts/)
      expect(failed).not.toMatch(/owner|anna/)
      const other = broken === OWNER ? ANNA : OWNER
      expect((await readKeptHistory(all.store, other)).fills).toHaveLength(1)
      expect((await readKeptHistory(all.store, broken)).fills).toEqual([])
    }
  })

  it("passes over a tenant that has connected no account", async () => {
    const { did, failed } = await runStatements(
      tools({
        accountOf: ({ userId }) =>
          Promise.resolve(
            userId === "anna" ? null : { rest: accountOf(userId) }
          ),
      })
    )
    expect(did).toMatchObject({ read: 1, withoutKey: 1, notRead: 0 })
    expect(failed).toBeUndefined()
  })

  it("keeps the rest when Kalshi refuses a list that a statement can do without", async () => {
    const all = tools({
      accountOf: ({ userId }) =>
        Promise.resolve({ rest: accountOf(userId, ["credit"]) }),
    })
    const { did, failed } = await runStatements(all)
    expect(failed).toBeUndefined()
    expect(did.read).toBe(2)
    expect(did.problems).toEqual(["Credits: Kalshi did not answer."])
  })

  it("reads nothing without a database", async () => {
    const ask = vi.fn<StatementsTools["accountOf"]>()
    const { did, missing } = await runStatements(
      tools({ openDb: () => Promise.resolve(null), accountOf: ask })
    )
    expect(did.state).toBe("no_database")
    expect(missing).toContain("database")
    expect(ask).not.toHaveBeenCalled()
  })
})
