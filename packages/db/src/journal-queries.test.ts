import {
  newYorkDay,
  type Prediction,
  type SizeTier,
  type TierResult,
} from "@ktrader/core"
import { joinOutcomes } from "@ktrader/core/records/prediction"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { memoryStore } from "./blob"
import { type Db, ensureSchema } from "./client"
import {
  insertMinute,
  isForPostgres,
  type Minute,
  readMinutes,
  recordMinute,
  SCORED_SECONDS_LEFT,
} from "./journal"
import {
  listPredictions,
  listSettledPicks,
  listTierDays,
  listWhaleOrders,
  type PredictionQuery,
  type TierDay,
} from "./journal-queries"
import { MIGRATIONS } from "./migrations"
import type { Page } from "./paging"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import {
  NOW,
  outcome,
  prediction,
  tierResult,
  whaleOrder,
} from "./testing/samples"

const MINUTE = 60_000
const HOUR = 60 * MINUTE

let test: TestDatabase
let db: Db
/** No day is packed in these tests: `journal-packed.test.ts` has that. */
const documents = memoryStore()

/**
 * Written down and inserted the way production does it, but with every prediction:
 * the database also has rows from before `isForPostgres` chose among them.
 */
async function save(rows: Partial<Minute>): Promise<void> {
  const store = memoryStore()
  expect(await recordMinute(store, NOW, rows)).toEqual({ rejected: [] })
  await insertMinute(db, await readMinutes(store, NOW, NOW), NOW)
}

/** Follows `next` to the end. */
async function all<T>(
  read: (cursor: string | null) => Promise<Page<T>>
): Promise<T[][]> {
  const pages: T[][] = []
  let cursor: string | null = null
  do {
    const page: Page<T> = await read(cursor)
    pages.push(page.rows)
    cursor = page.next
  } while (cursor !== null && pages.length < 1_000)
  return pages
}

beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
})
afterAll(() => test.close())

describe("listPredictions", () => {
  const trade = {
    kind: "trade",
    side: "no",
    price: 4_400,
    maxPrice: 4_550,
    edge: 0.1 + 0.2,
    contracts: 3.5,
  } as const
  const pick = {
    finish: "yes",
    side: "no",
    buyUpTo: 4_550,
    sellFrom: 5_000,
    confidence: "backed",
  } as const
  // Three contracts a minute for seven minutes, so three rows share every moment.
  const rows = Array.from({ length: 21 }, (_, i) => {
    const ts = NOW + Math.floor(i / 3) * MINUTE
    return prediction({
      ts,
      ticker: `TEST-${"CAB"[i % 3] ?? ""}`,
      closeTs: NOW + 10 * MINUTE,
      kind: i % 3 === 0 ? "above" : "updown",
      ...(i % 5 === 0 ? { verdict: trade } : {}),
      ...(i % 4 === 0 ? { pick } : i % 4 === 1 ? { pick: null } : {}),
      ...(i % 7 === 0 ? { index: null, indexSource: "official" } : {}),
      // As of a series without odds of our own, and as from before the spot price was saved.
      ...(i % 5 === 0 ? { model: null, blended: null } : {}),
      ...(i % 3 === 0 ? { spot: null } : {}),
    })
  })
  const newest = rows.toSorted(
    (a, b) => b.ts - a.ts || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
  )
  const result = outcome({ ticker: "TEST-A", closeTs: NOW + 10 * MINUTE })

  beforeAll(() => save({ predictions: rows, outcomes: [result] }))

  const find = async (query: PredictionQuery) =>
    (await listPredictions(db, documents, query)).rows.map(
      (row) => row.prediction
    )

  it("gives back exactly what was recorded, with the result where there is one", async () => {
    const { rows: found, next } = await listPredictions(db, documents)
    expect(next).toBe(null)
    expect(found.map((row) => row.prediction)).toEqual(newest)
    for (const { prediction: made, outcome: known } of found)
      expect(known).toEqual(made.ticker === "TEST-A" ? result : null)
  })

  it("shows every row once, whatever the page size", async () => {
    for (const limit of [1, 2, 3, 4, 20, 21, 22]) {
      const pages = await all((cursor) =>
        listPredictions(db, documents, { limit, cursor })
      )
      expect(pages.flat().map((row) => row.prediction)).toEqual(newest)
      expect(pages.map((page) => page.length)).toEqual(
        Array.from({ length: Math.ceil(21 / limit) }, (_, page) =>
          Math.min(limit, 21 - page * limit)
        )
      )
    }
  })

  it("does not shift when new rows arrive between two pages", async () => {
    const first = await listPredictions(db, documents, { limit: 5 })
    const late = prediction({ ts: NOW + 9 * MINUTE, ticker: "LATE" })
    await save({ predictions: [late] })
    try {
      const second = await listPredictions(db, documents, {
        limit: 5,
        cursor: first.next,
      })
      expect(second.rows.map((row) => row.prediction)).toEqual(
        newest.slice(5, 10)
      )
    } finally {
      await test.postgres.exec(
        "delete from ktrader.predictions where ticker = 'LATE'"
      )
    }
  })

  it("filters", async () => {
    const minute = (n: number) => NOW + n * MINUTE
    expect(await find({ ticker: "TEST-B" })).toEqual(
      newest.filter((row) => row.ticker === "TEST-B")
    )
    expect(await find({ kind: "above" })).toEqual(
      newest.filter((row) => row.ticker === "TEST-C")
    )
    expect(await find({ trades: true })).toEqual(
      newest.filter((row) => row.verdict.kind === "trade")
    )
    expect(await find({ settled: true })).toEqual(
      newest.filter((row) => row.ticker === "TEST-A")
    )
    expect(await find({ from: minute(2), to: minute(4) })).toEqual(
      newest.filter((row) => row.ts === minute(2) || row.ts === minute(3))
    )
    // Ten minutes before the close is minute 0, and so on.
    expect(await find({ secondsLeft: { min: 480, max: 540 } })).toEqual(
      newest.filter((row) => row.ts === minute(1) || row.ts === minute(2))
    )
    expect(
      await find({
        settled: true,
        trades: true,
        kind: "updown",
        from: minute(0),
        to: minute(7),
      })
    ).toEqual(
      newest.filter(
        (row) => row.ticker === "TEST-A" && row.verdict.kind === "trade"
      )
    )
    expect(await find({ ticker: "' or true --" })).toEqual([])
  })

  it("leaves out the contracts of a series that close after a moment", async () => {
    const close = NOW + 10 * MINUTE
    // Every row is about a contract of the series TESTS that closes then.
    expect(await find({ leftOut: { TESTS: close - 1 } })).toEqual([])
    expect(await find({ leftOut: { TESTS: close } })).toEqual(newest)
    expect(await find({ leftOut: { OTHER: 0, TEST: 0 } })).toEqual(newest)
    expect(await find({ leftOut: { OTHER: 0, TESTS: 0 } })).toEqual([])
    expect(await find({ leftOut: {} })).toEqual(newest)
    expect(await find({ leftOut: { "' or true --": 0 } })).toEqual(newest)
    expect(
      await find({ leftOut: { TESTS: close - 1 }, settled: true, limit: 2 })
    ).toEqual([])
    // A date that cannot be read leaves nothing out, so it is refused.
    await expect(find({ leftOut: { TESTS: NaN } })).rejects.toThrow(
      "not a moment"
    )
  })

  it("filters and pages at the same time", async () => {
    const pages = await all((cursor) =>
      listPredictions(db, documents, { limit: 2, cursor, kind: "above" })
    )
    expect(pages.flat().map((row) => row.prediction)).toEqual(
      newest.filter((row) => row.kind === "above")
    )
  })

  it("can leave out what the odds rested on, and nothing else", async () => {
    expect(await find({ features: false })).toEqual(
      newest.map((row) => ({ ...row, features: [] }))
    )
  })

  it("gives core everything it needs to score them", async () => {
    const { rows: found } = await listPredictions(db, documents, {
      settled: true,
      features: false,
    })
    const outcomes = found.flatMap((row) => row.outcome ?? [])
    const joined = joinOutcomes(
      found.map((row) => row.prediction),
      outcomes
    )
    const fresh = joinOutcomes(
      newest.filter((row) => row.ticker === "TEST-A"),
      [result]
    )
    expect(joined).toHaveLength(7)
    expect(joined.map(({ won, weight }) => [won, weight])).toEqual(
      fresh.map(({ won, weight }) => [won, weight])
    )
  })

  it("stays within its limits and ignores a cursor it cannot read", async () => {
    for (const limit of [0, -3, NaN, 0.5])
      expect(
        (await listPredictions(db, documents, { limit })).rows
      ).toHaveLength(1)
    for (const limit of [Infinity, 1e12])
      expect(
        (await listPredictions(db, documents, { limit })).rows
      ).toHaveLength(21)
    for (const cursor of [
      "",
      "?",
      "null",
      Buffer.from("9").toString("base64url"),
      Buffer.from(`${"9".repeat(30)}:x`).toString("base64url"),
      Buffer.from(`${NOW}:\0`).toString("base64url"),
    ])
      expect(
        (await listPredictions(db, documents, { cursor })).rows
      ).toHaveLength(21)
  })
})

describe("a database from before migration 0018", () => {
  it("takes and gives predictions without the spot price, and has it in the rows from after", async () => {
    const old = await openTestDatabase()
    try {
      const at = MIGRATIONS.findIndex(({ tag }) => tag.startsWith("0018"))
      await ensureSchema(old.db, MIGRATIONS.slice(0, at))
      const row = prediction()
      const noOdds = {
        ticker: "TEST-B",
        model: null,
        blended: null,
        pick: null,
      }
      const rows = [row, prediction(noOdds)]
      const minute = { predictions: rows, outcomes: [outcome()] }
      const store = memoryStore()
      await recordMinute(store, NOW, minute)
      await insertMinute(old.db, await readMinutes(store, NOW, NOW), NOW)
      const read = async () =>
        (await listPredictions(old.db, documents)).rows.map(
          (entry) => entry.prediction
        )
      expect(await read()).toEqual([{ ...row, spot: null }])

      await ensureSchema(old.db)
      expect(await read()).toEqual([{ ...row, spot: null }])
      const later = prediction({ ticker: "TEST-C" })
      await recordMinute(store, NOW + MINUTE, { predictions: [later] })
      const next = NOW + MINUTE
      await insertMinute(old.db, await readMinutes(store, next, next), next)
      expect(await read()).toContainEqual(later)
    } finally {
      await old.close()
    }
  })
})

describe("listTierDays", () => {
  const TIERS: SizeTier[] = ["retail", "mid", "whale", "mega"]

  /** Hourly markets around both clock changes and New Year, each closing on the hour. */
  const closes = [
    Date.UTC(2026, 9, 31, 1),
    Date.UTC(2026, 11, 31, 1),
    Date.UTC(2027, 2, 13, 1),
  ].flatMap((from) => Array.from({ length: 75 }, (_, h) => from + h * HOUR))
  const rows: TierResult[] = closes.flatMap((closeTs, i) =>
    // Not every size class trades in every market.
    TIERS.filter((_, t) => (i + t) % 4 !== 0).map((tier, t) =>
      tierResult(tier, {
        ticker: `HOUR-${i}`,
        closeTs,
        orders: 1 + (i % 7),
        yes: (i % 3) * 1_000_001,
        no: ((i + t) % 5) * 999_999,
        profit: (i - 110) * 1_234_567,
        after60s: (i + t) % 6 === 0 ? null : (i % 9) - 4.25,
      })
    )
  )

  /** The same sums, made without a database. */
  function byHand(results: readonly TierResult[]): TierDay[] {
    const groups = new Map<string, TierResult[]>()
    for (const row of results) {
      const key = `${newYorkDay(row.closeTs - 1)} ${row.tier}`
      groups.set(key, [...(groups.get(key) ?? []), row])
    }
    return [...groups]
      .map(([key, group]) => {
        const [day = "", tier] = key.split(" ") as [string, SizeTier]
        const sum = (of: (row: TierResult) => number): number =>
          group.reduce((total, row) => total + of(row), 0)
        const spent = (row: TierResult): number =>
          row.after60s === null ? 0 : row.yes + row.no
        const weight = sum(spent)
        return {
          day,
          tier,
          markets: group.length,
          orders: sum((row) => row.orders),
          yes: sum((row) => row.yes),
          no: sum((row) => row.no),
          profit: sum((row) => row.profit),
          after60s:
            weight === 0
              ? null
              : sum((row) => (row.after60s ?? 0) * spent(row)) / weight,
        }
      })
      .sort((a, b) =>
        a.day === b.day ? (a.tier < b.tier ? -1 : 1) : a.day < b.day ? 1 : -1
      )
  }

  /** Averages are added up in a different order, so their last digit can differ. */
  const rounded = (days: readonly TierDay[]): TierDay[] =>
    days.map((day) => ({
      ...day,
      after60s: day.after60s && Number(day.after60s.toPrecision(12)),
    }))

  beforeAll(async () => {
    await save({
      tierResults: rows,
      outcomes: closes.map((closeTs, i) =>
        outcome({
          ticker: `HOUR-${i}`,
          closeTs,
          kind: i % 2 ? "above" : "updown",
        })
      ),
    })
  })

  it("adds up what a calculation by hand adds up", async () => {
    const pages = await all((cursor) => listTierDays(db, documents, { cursor }))
    expect(rounded(pages.flat())).toEqual(rounded(byHand(rows)))
  })

  it("never cuts a day in two, whatever the page size", async () => {
    const days = [...new Set(byHand(rows).map((row) => row.day))]
    expect(days).toContain("2026-11-01")
    expect(days).toContain("2027-03-14")
    for (const limit of [1, 2, 3, 5]) {
      const pages = await all((cursor) =>
        listTierDays(db, documents, { limit, cursor })
      )
      expect(rounded(pages.flat())).toEqual(rounded(byHand(rows)))
      for (const page of pages)
        expect(new Set(page.map((row) => row.day)).size).toBeLessThanOrEqual(
          limit
        )
    }
  })

  it("counts a market that closes at midnight in the day that ends there", async () => {
    // Midnight in New York, with a market closing at that very moment.
    const midnight = Date.UTC(2027, 0, 1, 5)
    const lastDay = rows.filter(
      ({ tier, closeTs }) =>
        tier === "whale" &&
        closeTs > midnight - 24 * HOUR &&
        closeTs <= midnight
    )
    expect(lastDay.some(({ closeTs }) => closeTs === midnight)).toBe(true)
    const { rows: found } = await listTierDays(db, documents, { limit: 500 })
    expect(
      found.find(({ day, tier }) => day === "2026-12-31" && tier === "whale")
        ?.markets
    ).toBe(lastDay.length)
  })

  it("leaves out the markets of a series that closed after a moment, on every page", async () => {
    // The cut is in the middle of a day, at a moment when a market closed.
    const cut = closes[100] ?? NaN
    const kept = rows.filter(({ closeTs }) => closeTs <= cut)
    const leftOut = { HOUR: cut, NOBODY: 0 }
    for (const limit of [1, 2, 30]) {
      const pages = await all((cursor) =>
        listTierDays(db, documents, { limit, cursor, leftOut })
      )
      expect(rounded(pages.flat())).toEqual(rounded(byHand(kept)))
      // No page is spent on the days that were left out.
      for (const page of pages) expect(page.length).toBeGreaterThan(0)
    }
    expect(await listTierDays(db, documents, { leftOut: { HOUR: 0 } })).toEqual(
      {
        rows: [],
        next: null,
      }
    )
    await expect(
      listTierDays(db, documents, { leftOut: { HOUR: NaN } })
    ).rejects.toThrow("not a moment")
  })

  it("can be limited to one kind of market", async () => {
    const pages = await all((cursor) =>
      listTierDays(db, documents, { cursor, kind: "above" })
    )
    const odd = rows.filter((row) => Number(row.ticker.split("-")[1]) % 2 === 1)
    expect(rounded(pages.flat())).toEqual(rounded(byHand(odd)))
    expect(
      await all((cursor) =>
        listTierDays(db, documents, { cursor, kind: "range" })
      )
    ).toSatisfy((none: TierDay[][]) => none.flat().length === 0)
  })

  it("has no average when nobody spent anything or nothing was measured", async () => {
    const closeTs = NOW + 200 * 24 * HOUR
    await save({
      tierResults: [
        tierResult("mega", { ticker: "FREE", closeTs, yes: 0, no: 0 }),
        tierResult("whale", { ticker: "FREE", closeTs, after60s: null }),
      ],
    })
    const { rows: found } = await listTierDays(db, documents, { limit: 1 })
    expect(found.map((row) => [row.tier, row.after60s])).toEqual([
      ["mega", null],
      ["whale", null],
    ])
  })
})

describe("listWhaleOrders", () => {
  const orders = Array.from({ length: 7 }, (_, i) =>
    whaleOrder({
      id: `print-${i}`,
      ts: NOW + Math.floor(i / 2) * MINUTE,
      ticker: i % 3 === 0 ? "TEST-A" : "TEST-B",
      direction: ([1, 0, -1] as const)[i % 3] ?? 0,
      sweep: i % 2 === 0,
      msToClose: 2 - i,
    })
  )
  beforeAll(() => save({ whaleOrders: orders }))

  it("page through everything, newest first, exactly as recorded", async () => {
    const found = await all((cursor) =>
      listWhaleOrders(db, documents, { limit: 2, cursor })
    )
    expect(found.flat()).toEqual(orders.toReversed())
  })

  it("can be limited to one contract", async () => {
    const { rows } = await listWhaleOrders(db, documents, { ticker: "TEST-A" })
    expect(rows).toEqual(
      orders.filter((order) => order.ticker === "TEST-A").toReversed()
    )
  })

  it("leaves out the orders of a series' markets that closed after a moment", async () => {
    const late = (id: string, ticker: string, msToClose: number) =>
      whaleOrder({ id, ticker, ts: NOW - HOUR, msToClose })
    await save({
      whaleOrders: [
        // Placed before the moment, in a market that closed after it.
        late("late-1", "LATE-A", HOUR + 1),
        // In a market that closed at the moment itself.
        late("late-2", "LATE-A", HOUR),
        // Another series whose name only begins the same way.
        late("late-3", "LATER-A", 2 * HOUR),
      ],
    })
    const leftOut = { LATE: NOW }
    const ids = async (query: Parameters<typeof listWhaleOrders>[2]) =>
      (
        await all((cursor) =>
          listWhaleOrders(db, documents, { ...query, cursor })
        )
      )
        .flat()
        .map(({ id }) => id)
    expect(await ids({ leftOut, limit: 2 })).toEqual([
      ...orders.toReversed().map(({ id }) => id),
      "late-3",
      "late-2",
    ])
    expect(await ids({ leftOut, ticker: "LATE-A" })).toEqual(["late-2"])
    expect(await ids({ leftOut: {}, ticker: "LATE-A" })).toEqual([
      "late-2",
      "late-1",
    ])
    await expect(
      listWhaleOrders(db, documents, { leftOut: { LATE: Infinity } })
    ).rejects.toThrow("not a moment")
  })
})

describe("listSettledPicks", () => {
  const FROM = NOW + 40 * 24 * HOUR
  const LEFT = SCORED_SECONDS_LEFT
  const pick = {
    finish: "yes",
    side: "no",
    buyUpTo: 4_550,
    sellFrom: null,
    confidence: "margin",
  } as const

  /** A contract with a prediction in each of its last seven minutes. */
  const contract = (ticker: string, changes: Partial<Prediction> = {}) =>
    [7, 6, 5, 4, 3, 2, 1].map((left) =>
      prediction({
        ticker,
        seriesTicker: "PICKS",
        ts: FROM + (10 - left) * MINUTE,
        closeTs: FROM + 10 * MINUTE,
        bid: 5_000 + left,
        ask: left === 2 ? null : 5_100 + left,
        pick,
        ...changes,
      })
    )
  const settled = (ticker: string) =>
    outcome({ ticker, seriesTicker: "PICKS", closeTs: FROM + 10 * MINUTE })

  beforeAll(() =>
    save({
      predictions: [
        ...contract("PICKS-A"),
        ...contract("PICKS-B", { bid: null, ask: null }),
        ...contract("PICKS-OLD", { pick: null }),
        ...contract("PICKS-OPEN"),
        ...contract("PICKS-HOUR", { kind: "above" }),
      ],
      outcomes: ["A", "B", "OLD", "HOUR"].map((name) =>
        settled(`PICKS-${name}`)
      ),
    })
  )

  it("gives one pick of each finished contract, with the prices of the minutes after it", async () => {
    const found = await listSettledPicks(db, documents, {
      from: FROM,
      kind: "updown",
      secondsLeft: LEFT,
    })
    expect(found.map(({ ticker }) => ticker)).toEqual(["PICKS-A", "PICKS-B"])
    expect(found[0]).toEqual({
      ticker: "PICKS-A",
      ts: FROM + 5 * MINUTE,
      closeTs: FROM + 10 * MINUTE,
      settledTs: FROM + 11 * MINUTE,
      model: prediction().model,
      blended: prediction().blended,
      pick,
      result: "yes",
      quotes: [
        { ts: FROM + 6 * MINUTE, bid: 5_004, ask: 5_104 },
        { ts: FROM + 7 * MINUTE, bid: 5_003, ask: 5_103 },
        { ts: FROM + 8 * MINUTE, bid: 5_002, ask: null },
        { ts: FROM + 9 * MINUTE, bid: 5_001, ask: 5_101 },
      ],
    })
    expect(found[1]?.quotes).toHaveLength(4)
    expect(found[1]?.quotes[0]).toMatchObject({ bid: null, ask: null })
  })

  it.each([0, 1, 400, 999, 1_000, 12_400, 59_999])(
    "gives one when the job writes %i ms after the minute",
    async (lateMs) => {
      const ticker = `LATE${lateMs}-A`
      const seriesTicker = `LATE${lateMs}`
      const made = contract(ticker, {
        seriesTicker,
        kind: "above",
      })
      const kept = made
        .map((row) => ({ ...row, ts: row.ts + lateMs }))
        .filter(isForPostgres)
      // The scored one and the one before it.
      expect(kept).toHaveLength(2)
      await save({
        predictions: kept,
        outcomes: [{ ...settled(ticker), seriesTicker }],
      })
      const { rows: scored } = await listPredictions(db, documents, {
        ticker,
        settled: true,
        secondsLeft: SCORED_SECONDS_LEFT,
      })
      expect(scored).toHaveLength(1)
    }
  )

  it("has no prices for a pick of the last minute", async () => {
    const found = await listSettledPicks(db, documents, {
      from: FROM,
      kind: "above",
      secondsLeft: { min: 60, max: 60 },
    })
    expect(found).toMatchObject([{ ticker: "PICKS-HOUR", quotes: [] }])
  })

  it("reads nothing from before the start or about what is left out", async () => {
    const query = { kind: "updown", secondsLeft: LEFT } as const
    const count = async (from: number, after?: number) =>
      (
        await listSettledPicks(db, documents, {
          ...query,
          from,
          leftOut: after === undefined ? undefined : { PICKS: after },
        })
      ).length
    expect(await count(FROM + 5 * MINUTE)).toBe(2)
    expect(await count(FROM + 5 * MINUTE + 1)).toBe(0)
    expect(await count(FROM, FROM + 10 * MINUTE)).toBe(2)
    expect(await count(FROM, FROM + 10 * MINUTE - 1)).toBe(0)
  })
})
