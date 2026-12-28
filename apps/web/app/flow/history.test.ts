import { flushJournal, memoryStore, recordMinute } from "@ktrader/db"
import type { Db } from "@ktrader/db"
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
/** The day the sealed weeks are opened. */
const DUE = Date.UTC(2027, 0, 17)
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

beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
  // The way every row gets there in production.
  const store = memoryStore()
  const recorded = await recordMinute(store, DUE, {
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
  const copied = await flushJournal(store, DUE, () => Promise.resolve(db))
  expect(copied.status).toBe("done")
})
afterAll(() => test.close())

/** The tickers behind everything a reading shows. */
async function shown(now: number) {
  const { totals, days, whales } = await readFlowHistory(db, now)
  return {
    totals: totals.map(({ tier, markets }) => [tier, markets]),
    days: days
      .filter(({ tier }) => tier === "mega")
      .reduce((sum, { markets }) => sum + markets, 0),
    whales: whales.map(({ ticker }) => ticker).sort(),
  }
}

describe("the history of the Flow page and the sealed weeks", () => {
  it("shows every hourly contract and no sealed window while the clock is before 17 January 2027", async () => {
    // From the day the database was connected until the last moment before the test is due.
    for (const now of [
      Date.UTC(2026, 11, 28, 18),
      Date.UTC(2026, 11, 31, 12),
      DUE - 1,
    ]) {
      const { totals, days, whales } = await readFlowHistory(db, now)
      const tickers = whales.map(({ ticker }) => ticker)
      for (const ticker of tickers) expect(OPEN).toContain(ticker)
      // 30 trading days back from here, the 5th of December is too long ago for a total.
      const counted = OPEN.filter(
        (ticker) => (MARKETS[ticker] ?? 0) > now - 30 * DAY
      )
      expect(totals.map(({ markets }) => markets)).toEqual(
        counted.length > 0 ? [counted.length, counted.length] : []
      )
      expect(days.every(({ markets }) => markets <= counted.length)).toBe(true)
    }
    // On the 28th of December every market that is not sealed is within 30 days.
    expect(await shown(Date.UTC(2026, 11, 28, 18))).toEqual({
      totals: [
        ["mega", 5],
        ["retail", 5],
      ],
      days: 5,
      whales: OPEN,
    })
  })

  it("leaves out an order that was placed before the sealed weeks in a market that closed in them", async () => {
    const { whales } = await readFlowHistory(db, DUE - 1)
    const early = "KXBTC15M-26DEC051915-15"
    expect((MARKETS[early] ?? 0) - 2 * HOUR).toBeLessThan(WINDOWS)
    expect(whales.map(({ ticker }) => ticker)).not.toContain(early)
  })

  it("shows them from 17 January 2027 on", async () => {
    expect((await shown(DUE)).whales).toEqual(ALL)
    // 30 trading days back from the 17th of January is the 18th of December.
    expect(await shown(DUE)).toMatchObject({
      totals: [
        ["mega", 2],
        ["retail", 2],
      ],
      days: 2,
    })
    const { days } = await readFlowHistory(db, DUE)
    expect([...new Set(days.map(({ day }) => day))]).toEqual([
      "2026-12-30",
      "2026-12-28",
    ])
  })

  it("says which weeks are left out, and until when, for as long as they are", async () => {
    expect((await readFlowHistory(db, DUE - 1)).sealed).toEqual({
      until: DUE,
      windowsFrom: WINDOWS,
    })
    expect((await readFlowHistory(db, DUE)).sealed).toBeNull()
  })

  it("crosses to the browser as plain data", async () => {
    const history = await readFlowHistory(db, DUE)
    expect(history.ts).toBe(DUE)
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
    expect(quarterOf(DUE - 1)).toBeLessThan(DUE)
    expect(quarterOf(DUE)).toBe(DUE)
    expect(quarterOf(DUE + QUARTER - 1)).toBe(DUE)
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
    const history = await readFlowHistory(db, DUE)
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
        await flowHistoryReading(() => readFlowHistory(broken.db, DUE))
      ).toEqual({ state: "unreachable" })
    } finally {
      await broken.close()
    }
  })
})
