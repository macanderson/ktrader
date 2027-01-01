import { flushJournal, memoryStore, recordMinute } from "@ktrader/db"
import type { Db, DocumentStore } from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { openTestDatabase } from "@ktrader/db/testing/database"
import type { TestDatabase } from "@ktrader/db/testing/database"
import { tierResult, whaleOrder } from "@ktrader/db/testing/samples"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { flowHistoryReading, quarterOf, readFlowHistory } from "./history"

const MINUTE = 60_000
const QUARTER = 15 * MINUTE
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** The day the owner opened the sealed weeks. */
const OPENED = Date.UTC(2026, 11, 28)
/** When every row was in: after the last market closed. */
const RECORDED = Date.UTC(2027, 0, 17)
/** Where the sealed weeks begin. Only 15-minute windows are sealed. */
const WINDOWS = Date.UTC(2026, 11, 6)
/** The hourly contracts were once sealed from here. */
const HOURS = Date.UTC(2026, 11, 17)

/** Every market with the moment it closed. */
const MARKETS: Record<string, number> = {
  // The last window before the sealed weeks. It closed at the very moment they begin.
  "KXBTC15M-26DEC051900-00": WINDOWS,
  "KXBTC15M-26DEC051915-15": WINDOWS + QUARTER,
  "KXBTC15M-26DEC281215-15": Date.UTC(2026, 11, 28, 17, 15),
  "KXBTCD-26DEC1619-T94999.99": HOURS,
  "KXBTCD-26DEC1620-T94999.99": HOURS + HOUR,
  "KXBTC-26DEC1620-B94750": HOURS + HOUR,
  "KXBTCD-26DEC3012-T94999.99": Date.UTC(2026, 11, 30, 17),
}
const OPEN = [
  "KXBTC15M-26DEC051900-00",
  "KXBTCD-26DEC1619-T94999.99",
  "KXBTCD-26DEC1620-T94999.99",
  "KXBTC-26DEC1620-B94750",
  "KXBTCD-26DEC3012-T94999.99",
].sort()
const ALL = Object.keys(MARKETS).sort()

let test: TestDatabase
let db: Db
const store = memoryStore()

beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
  // The way every row gets there in production.
  const recorded = await recordMinute(store, RECORDED, {
    tierResults: Object.entries(MARKETS).flatMap(([ticker, closeTs]) => [
      tierResult("mega", { ticker, closeTs, orders: 1, yes: 7_000_000_000 }),
      tierResult("retail", { ticker, closeTs, orders: 40 }),
    ]),
    whaleOrders: Object.entries(MARKETS).map(([ticker, closeTs]) =>
      // Placed two hours before the close: for some, before the sealed weeks began.
      whaleOrder({
        id: ticker,
        ticker,
        ts: closeTs - 2 * HOUR,
        msToClose: 2 * HOUR,
        tier: "mega",
      })
    ),
  })
  expect(recorded).toEqual({ rejected: [] })
  const copied = await flushJournal(store, RECORDED, () => Promise.resolve(db))
  expect(copied.status).toBe("done")
})
afterAll(() => test.close())

/** The tickers behind everything a reading shows. */
async function shown(now: number) {
  const { totals, days, whales } = await readFlowHistory(
    db,
    store,
    now,
    "person"
  )
  return {
    totals: totals.map(({ tier, markets }) => [tier, markets]),
    days: days
      .filter(({ tier }) => tier === "mega")
      .reduce((sum, { markets }) => sum + markets, 0),
    whales: whales.map(({ ticker }) => ticker).sort(),
  }
}

describe("the history of the Flow page and the sealed weeks", () => {
  it("shows every hourly contract and no sealed window while the clock is before the day they were opened", async () => {
    for (const now of [
      Date.UTC(2026, 11, 20, 18),
      Date.UTC(2026, 11, 26, 12),
      OPENED - 1,
    ]) {
      const { totals, days, whales } = await readFlowHistory(
        db,
        store,
        now,
        "person"
      )
      const tickers = whales.map(({ ticker }) => ticker)
      for (const ticker of tickers) expect(OPEN).toContain(ticker)
      const counted = OPEN.filter(
        (ticker) => (MARKETS[ticker] ?? 0) > now - 30 * DAY
      )
      expect(totals.map(({ markets }) => markets)).toEqual(
        counted.length > 0 ? [counted.length, counted.length] : []
      )
      expect(days.every(({ markets }) => markets <= counted.length)).toBe(true)
    }
    // Every market that is not sealed is within 30 days.
    expect(await shown(OPENED - 1)).toEqual({
      totals: [
        ["mega", 5],
        ["retail", 5],
      ],
      days: 5,
      whales: OPEN,
    })
  })

  it("leaves out an order that was placed before the sealed weeks in a market that closed in them", async () => {
    const { whales } = await readFlowHistory(db, store, OPENED - 1, "person")
    const early = "KXBTC15M-26DEC051915-15"
    expect((MARKETS[early] ?? 0) - 2 * HOUR).toBeLessThan(WINDOWS)
    expect(whales.map(({ ticker }) => ticker)).not.toContain(early)
  })

  it("shows them from the day they were opened", async () => {
    expect(await shown(OPENED)).toEqual({
      totals: [
        ["mega", 7],
        ["retail", 7],
      ],
      days: 7,
      whales: ALL,
    })
    const { days } = await readFlowHistory(db, store, OPENED, "person")
    expect([...new Set(days.map(({ day }) => day))]).toEqual([
      "2026-12-30",
      "2026-12-28",
      "2026-12-16",
      "2026-12-05",
    ])
  })

  it("needs no file storage for what the database has", async () => {
    const down: DocumentStore = {
      ...store,
      read: () => Promise.reject(new Error("No answer.")),
      list: () => Promise.reject(new Error("No answer.")),
    }
    expect(await readFlowHistory(db, down, OPENED, "person")).toEqual(
      await readFlowHistory(db, store, OPENED, "person")
    )
  })

  it("crosses to the browser as plain data", async () => {
    const history = await readFlowHistory(db, store, OPENED, "person")
    expect(history.ts).toBe(OPENED)
    expect(JSON.parse(JSON.stringify(history))).toEqual(history)
  })
})

describe("one reading for every quarter of an hour", () => {
  it("is asked for at the start of the quarter", () => {
    const start = Date.UTC(2026, 11, 28, 17, 15)
    expect(quarterOf(start)).toBe(start)
    expect(quarterOf(start + 1)).toBe(start)
    expect(quarterOf(start + QUARTER - 1)).toBe(start)
    expect(quarterOf(start + QUARTER)).toBe(start + QUARTER)
  })

  it("never opens the sealed weeks early, and opens them on time", () => {
    // The reading goes by the start of the quarter, which is never later than the clock.
    expect(quarterOf(OPENED - 1)).toBeLessThan(OPENED)
    expect(quarterOf(OPENED)).toBe(OPENED)
    expect(quarterOf(OPENED + QUARTER - 1)).toBe(OPENED)
  })
})

describe("a database that is missing or does not answer", () => {
  it("is said, not thrown", async () => {
    expect(await flowHistoryReading(() => Promise.resolve(null))).toEqual({
      state: "missing",
    })
    expect(
      await flowHistoryReading(() =>
        Promise.reject(new Error("connect ECONNREFUSED"))
      )
    ).toEqual({ state: "unreachable" })
    expect(
      await flowHistoryReading(() => {
        throw new Error("no database today")
      })
    ).toEqual({ state: "unreachable" })
  })

  it("hands on what was read", async () => {
    const history = await readFlowHistory(db, store, OPENED, "person")
    expect(await flowHistoryReading(() => Promise.resolve(history))).toEqual({
      state: "ready",
      history,
    })
  })

  it("says so when the database breaks in the middle of a reading", async () => {
    const broken = await openTestDatabase(() =>
      Promise.reject(new Error("Connection terminated unexpectedly"))
    )
    try {
      expect(
        await flowHistoryReading(() =>
          readFlowHistory(broken.db, store, OPENED, "person")
        )
      ).toEqual({ state: "unreachable" })
    } finally {
      await broken.close()
    }
  })
})
