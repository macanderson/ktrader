import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { type Db, ensureSchema } from "./client"
import { saveBotHistory } from "./personal"
import { marketPayouts, outcomes } from "./schema"
import { listBookedFills, listSentOrders } from "./statement-rows"
import { addTenant } from "./testing/accounts"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import { fill, NOW, order, outcome, run } from "./testing/samples"
import type { Viewer } from "./viewer"

const ME: Viewer = { userId: "owner", role: "owner" }
const OTHER: Viewer = { userId: "other", role: "member", accountId: "other" }

describe("what a statement reads from the database", () => {
  let test: TestDatabase
  let db: Db
  beforeAll(async () => {
    test = await openTestDatabase()
    db = test.db
    await ensureSchema(db)
    await addTenant(db, OTHER)
    const save = (who: Viewer, id: string, mode: "live" | "paper") =>
      saveBotHistory(db, who, {
        run: run({ id, mode }),
        orders: [
          order({
            clientId: `${id}-1`,
            status: "filled",
            qty: 200,
            filledQty: 200,
          }),
          order({
            clientId: `${id}-2`,
            status: "canceled",
            qty: 200,
            filledQty: 50,
          }),
          order({
            clientId: `${id}-3`,
            status: "canceled",
            qty: 200,
            filledQty: 0,
          }),
        ],
        fills: [
          fill({
            id: "2",
            clientId: `${id}-2`,
            ticker: "BETWEEN",
            ts: NOW + 5,
          }),
          fill({ id: "1", clientId: `${id}-1`, ticker: "WON", ts: NOW }),
          fill({ id: "3", clientId: `${id}-2`, ticker: "OPEN", ts: NOW + 9 }),
        ],
      })
    await save(ME, "on-paper", "paper")
    await save(ME, "with-money", "live")
    await save(OTHER, "theirs", "paper")
    await db
      .insert(outcomes)
      .values({ ...outcome({ ticker: "WON" }), recordedTs: NOW })
    await db.insert(marketPayouts).values({
      ...{ ticker: "BETWEEN", eventTicker: "TEST", seriesTicker: "TESTS" },
      ...{ closeTs: NOW + 7, payout: 2_500, settledTs: NOW },
    })
  })
  afterAll(() => test.close())

  it("is every fill of the tenant's runs of one mode, the oldest first, and how the markets ended", async () => {
    const booked = await listBookedFills(db, ME, "paper")
    expect(booked.runs.map(({ id }) => id)).toEqual(["on-paper"])
    expect(
      booked.fills.map(({ runId, clientId, ticker }) => [
        ...[runId, clientId, ticker],
      ])
    ).toEqual([
      ["on-paper", "on-paper-1", "WON"],
      ["on-paper", "on-paper-2", "BETWEEN"],
      ["on-paper", "on-paper-2", "OPEN"],
    ])
    expect(booked.ends).toEqual({
      WON: { result: "yes", ts: outcome({ ticker: "WON" }).closeTs },
      BETWEEN: { result: 2_500, ts: NOW + 7 },
    })
    const theirs = await listBookedFills(db, OTHER, "paper")
    expect(theirs.runs.map(({ id }) => id)).toEqual(["theirs"])
  })

  it("takes a payout that is only noted so far", async () => {
    const noted = new Map([["OPEN", { payout: 4_000, closeTs: NOW + 11 }]])
    const { ends } = await listBookedFills(db, ME, "paper", noted)
    expect(ends.OPEN?.ts).toBe(NOW + 11)
  })

  it("is what became of the orders of each run, of some days", async () => {
    const sent = order({}).createdTs
    const read = (fromTs: number, toTs: number) =>
      listSentOrders(db, ME, "paper", { fromTs, toTs })
    expect(await read(sent, sent + 1)).toEqual([
      {
        ...{ runId: "on-paper", sent: 3, filled: 1, partly: 1, unfilled: 1 },
        ...{ open: 0, qty: 600, filledQty: 250 },
      },
    ])
    expect(await read(sent + 1, sent + 2)).toEqual([])
  })
})
