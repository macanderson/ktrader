import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { memoryStore } from "./blob"
import { type Db, ensureSchema } from "./client"
import { flushJournal, type Minute, recordMinute } from "./journal"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import { NOW, outcome, tierResult } from "./testing/samples"
import { sumTiers } from "./tier-totals"

const HOUR = 3_600_000

let test: TestDatabase
let db: Db
/** No day is packed in these tests: `journal-packed.test.ts` has that. */
const documents = memoryStore()

/** The way every row gets there in production. */
async function save(rows: Partial<Minute>): Promise<void> {
  const store = memoryStore()
  expect(await recordMinute(store, NOW, rows)).toEqual({ rejected: [] })
  const { status } = await flushJournal(store, NOW, () => Promise.resolve(db))
  expect(status).toBe("done")
}

beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
  await save({
    outcomes: [
      outcome({ ticker: "TEST-A", closeTs: NOW }),
      outcome({ ticker: "TEST-B", closeTs: NOW + HOUR, kind: "above" }),
      outcome({ ticker: "TEST-C", closeTs: NOW + 2 * HOUR }),
    ],
    tierResults: [
      tierResult("retail", { ticker: "TEST-A", closeTs: NOW }),
      tierResult("whale", {
        ticker: "TEST-A",
        closeTs: NOW,
        orders: 2,
        yes: 1_000_000,
        no: 0,
        profit: 400_000,
        after60s: 100,
      }),
      tierResult("whale", {
        ticker: "TEST-B",
        closeTs: NOW + HOUR,
        orders: 1,
        yes: 0,
        no: 3_000_000,
        profit: -1_000_000,
        after60s: -20,
      }),
      // Nothing could be measured here, so it has no say in the average.
      tierResult("whale", {
        ticker: "TEST-C",
        closeTs: NOW + 2 * HOUR,
        orders: 4,
        yes: 6_000_000,
        no: 0,
        profit: 100_000,
        after60s: null,
      }),
      tierResult("mega", {
        ticker: "TEST-C",
        closeTs: NOW + 2 * HOUR,
        after60s: null,
      }),
    ],
  })
})
afterAll(() => test.close())

describe("sumTiers", () => {
  it("adds up every size class, largest first, and weighs the move by dollars", async () => {
    expect(await sumTiers(db, documents)).toEqual([
      {
        tier: "mega",
        markets: 1,
        orders: 10,
        yes: 3_000_000,
        no: 1_000_000,
        profit: -250_001,
        after60s: null,
      },
      {
        tier: "whale",
        markets: 3,
        orders: 7,
        yes: 7_000_000,
        no: 3_000_000,
        profit: -500_000,
        // (100 × $1 − 20 × $3) / $4
        after60s: 10,
      },
      {
        tier: "retail",
        markets: 1,
        orders: 10,
        yes: 3_000_000,
        no: 1_000_000,
        profit: -250_001,
        after60s: 12.5,
      },
    ])
  })

  it("keeps to the stretch of time: after `from`, up to and including `to`", async () => {
    const whale = async (from?: number, to?: number) =>
      (await sumTiers(db, documents, { from, to })).find(
        ({ tier }) => tier === "whale"
      )
    expect((await whale(NOW))?.markets).toBe(2)
    expect((await whale(NOW - 1))?.markets).toBe(3)
    expect((await whale(undefined, NOW + HOUR))?.markets).toBe(2)
    expect(await whale(NOW, NOW + HOUR)).toMatchObject({
      markets: 1,
      orders: 1,
      after60s: -20,
    })
    expect(await sumTiers(db, documents, { from: NOW + 2 * HOUR })).toEqual([])
  })

  it("leaves out the contracts of a series that close after a moment", async () => {
    const whales = async (leftOut: Record<string, number>) =>
      (await sumTiers(db, documents, { leftOut })).find(
        ({ tier }) => tier === "whale"
      )?.markets
    // The series is the start of the ticker: all three are of TEST.
    expect(await whales({ TEST: NOW - 1 })).toBeUndefined()
    expect(await whales({ TEST: NOW })).toBe(1)
    expect(await whales({ TEST: NOW + HOUR })).toBe(2)
    expect(await whales({ TES: 0, "TEST-A": 0, OTHER: 0 })).toBe(3)
    expect(await whales({})).toBe(3)
    expect(
      await sumTiers(db, documents, { leftOut: { TEST: NOW }, kind: "above" })
    ).toEqual([])
  })

  it("leaves out the markets of a series that closed after a moment, and no others", async () => {
    await save({
      tierResults: [
        tierResult("mid", { ticker: "OTHER-A", closeTs: NOW + HOUR }),
        // Another series whose name only begins the same way.
        tierResult("mid", { ticker: "TESTS-A", closeTs: NOW + HOUR }),
      ],
    })
    const markets = async (leftOut: Record<string, number>) =>
      Object.fromEntries(
        (await sumTiers(db, documents, { leftOut })).map(
          ({ tier, markets }) => [tier, markets]
        )
      )
    const all = { mega: 1, whale: 3, mid: 2, retail: 1 }
    expect(await markets({})).toEqual(all)
    expect(await markets({ NOBODY: 0 })).toEqual(all)
    // TEST-A closed at this very moment, so it stays.
    expect(await markets({ TEST: NOW })).toEqual({
      whale: 1,
      mid: 2,
      retail: 1,
    })
    expect(await markets({ TEST: NOW - 1 })).toEqual({ mid: 2 })
    expect(await markets({ TEST: NOW + HOUR, OTHER: NOW })).toEqual({
      whale: 2,
      mid: 1,
      retail: 1,
    })
    // What is left takes part in the average, what is left out does not.
    const [whale] = await sumTiers(db, documents, {
      leftOut: { TEST: NOW },
      kind: "updown",
    })
    expect(whale).toMatchObject({ tier: "whale", markets: 1, after60s: 100 })
  })

  it("refuses a moment that is none, instead of leaving nothing out", async () => {
    for (const after of [NaN, Infinity, -1])
      await expect(
        sumTiers(db, documents, { leftOut: { TEST: after } })
      ).rejects.toThrow("not a moment")
  })

  it("can keep to one kind of market", async () => {
    expect(await sumTiers(db, documents, { kind: "above" })).toEqual([
      expect.objectContaining({ tier: "whale", markets: 1, no: 3_000_000 }),
    ])
    expect(
      (await sumTiers(db, documents, { kind: "updown" })).map(
        ({ tier, markets }) => [tier, markets]
      )
    ).toEqual([
      ["mega", 1],
      ["whale", 2],
      ["retail", 1],
    ])
  })
})
