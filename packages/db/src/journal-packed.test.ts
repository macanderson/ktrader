import type { Prediction } from "@ktrader/core"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { type DocumentStore, memoryStore } from "./blob"
import { type Db, ensureSchema } from "./client"
import { insertMinute, type Minute, readMinutes, recordMinute } from "./journal"
import {
  freeSpace,
  keptDays,
  listPackedDays,
  packOldestDay,
} from "./journal-packed"
import {
  listPredictions,
  listSettledPicks,
  listTierDays,
  listWhaleOrders,
  type PredictionQuery,
} from "./journal-queries"
import type { Page } from "./paging"
import { saveBotHistory } from "./personal"
import {
  deployAndSignIn,
  openTestDatabase,
  signInAsOwner,
  type TestDatabase,
} from "./testing/database"
import {
  fill,
  newsItem,
  order,
  outcome,
  prediction,
  run,
  tierResult,
  whaleOrder,
} from "./testing/samples"
import { sumTiers } from "./tier-totals"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** Five days of rows, from here on. */
const FIRST = Date.UTC(2026, 9, 30)
const DAYS = [0, 1, 2, 3, 4].map((n) => FIRST + n * DAY)
const END = FIRST + 5 * DAY
const nameOf = (day: number): string =>
  `journal-packed/${new Date(day).toISOString().slice(0, 10)}.json.gz`

const blobLike = (): DocumentStore => ({ ...memoryStore(), kind: "blob" })

let test: TestDatabase
let db: Db
let store: DocumentStore
beforeEach(async () => {
  test = await openTestDatabase()
  db = test.db
  store = blobLike()
})
afterEach(() => test.close())

async function save(rows: Partial<Minute>): Promise<void> {
  const journal = memoryStore()
  expect(await recordMinute(journal, END, rows)).toEqual({ rejected: [] })
  await insertMinute(db, await readMinutes(journal, END, END), END)
}

/** Every kind of row, on every day, and right on both sides of midnight UTC. */
async function fillTables(): Promise<void> {
  const rows = {
    predictions: [] as Prediction[],
    outcomes: [] as Minute["outcomes"],
    tierResults: [] as Minute["tierResults"],
    whaleOrders: [] as Minute["whaleOrders"],
    news: [newsItem()],
  }
  for (const [n, day] of DAYS.entries()) {
    const closes = [
      day + 15 * MINUTE,
      day + 9 * HOUR,
      // Its rows are of this day, and its result is of the next.
      day + DAY,
    ]
    for (const [c, closeTs] of closes.entries()) {
      const ticker = `${c === 1 ? "HOURS" : "TESTS"}-${n}-${c}`
      const about = {
        ticker,
        eventTicker: ticker,
        seriesTicker: c === 1 ? "HOURS" : "TESTS",
        kind: c === 1 ? ("above" as const) : ("updown" as const),
        closeTs,
      }
      for (const minutes of [15, 10, 8, 5, 1])
        rows.predictions.push(
          prediction({
            ...about,
            ts: closeTs - minutes * MINUTE,
            bid: minutes === 8 ? null : 5_000 + n * 100 + minutes,
            // One of each: what cannot be told, and a call to trade.
            ...(minutes === 1 ? { index: null, pick: null } : {}),
            ...(minutes === 5
              ? {
                  verdict: {
                    kind: "trade" as const,
                    side: "no" as const,
                    price: 4_300,
                    maxPrice: 4_400,
                    edge: 312.5,
                    contracts: 12.5,
                  },
                }
              : {}),
          })
        )
      // The last contract of each day has no result yet.
      if (c !== 2) rows.outcomes.push(outcome({ ...about, openTs: day }))
      rows.tierResults.push(
        tierResult("whale", { ticker, closeTs, orders: 3 + n }),
        tierResult("retail", { ticker, closeTs, after60s: null })
      )
      for (const id of ["a", "b"])
        rows.whaleOrders.push(
          whaleOrder({
            id: `${ticker}-${id}`,
            ticker,
            // Two at the same moment, so that a page can end between them.
            ts: closeTs - 7 * MINUTE,
            msToClose: 7 * MINUTE,
          })
        )
    }
  }
  await save(rows)
}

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

/** Every question that a reader of these tables can ask, over stretches that begin and end anywhere. */
async function everyAnswer(from: DocumentStore = store): Promise<unknown> {
  const leftOut = { HOURS: DAYS[2]! + 9 * HOUR }
  const secondsLeft = { min: 480, max: 600 }
  const lists: PredictionQuery[] = [
    {},
    { limit: 4 },
    { limit: 7, kind: "above" },
    { limit: 3, trades: true },
    { limit: 3, settled: true, features: false },
    { limit: 2, ticker: "TESTS-1-2" },
    { limit: 5, secondsLeft, leftOut },
    { limit: 5, from: DAYS[1]!, to: DAYS[3]! },
    { limit: 5, from: DAYS[1]! + 1, to: DAYS[3]! + 9 * HOUR },
    { ticker: "NOBODY" },
  ]
  const answers: unknown[] = []
  for (const query of lists)
    answers.push(
      await all((cursor) => listPredictions(db, from, { ...query, cursor }))
    )
  for (const start of [0, DAYS[1]!, DAYS[2]! + 9 * HOUR, DAYS[4]!, END])
    answers.push(
      await listSettledPicks(db, from, { from: start, secondsLeft }),
      await listSettledPicks(db, from, {
        from: start,
        secondsLeft,
        kind: "updown",
        leftOut,
      }),
      await sumTiers(db, from, { from: start }),
      await sumTiers(db, from, { from: start, to: DAYS[3]!, leftOut }),
      await sumTiers(db, from, { from: start, kind: "above" })
    )
  answers.push(await sumTiers(db, from), await sumTiers(db, from, { to: END }))
  for (const query of [
    {},
    { limit: 1 },
    { limit: 2, kind: "updown" as const },
    { limit: 3, leftOut },
  ])
    answers.push(
      await all((cursor) => listTierDays(db, from, { ...query, cursor }))
    )
  for (const query of [
    {},
    { limit: 1 },
    { limit: 4, leftOut },
    { ticker: "HOURS-2-1" },
  ])
    answers.push(
      await all((cursor) => listWhaleOrders(db, from, { ...query, cursor }))
    )
  return answers
}

const countRows = async (table: string): Promise<number> =>
  (
    await test.postgres.query<{ n: number }>(
      `select count(*)::int as n from ktrader.${table}`
    )
  ).rows[0]!.n
const PACKED = ["predictions", "tier_results", "whale_orders"]
const rowsLeft = async (): Promise<number[]> =>
  Promise.all(PACKED.map(countRows))

/** What Postgres has, letter by letter. Without `only`, every table that is never packed. */
async function dump(only?: string[]): Promise<Record<string, unknown>> {
  const { rows } = await test.postgres.query<{ name: string }>(
    "select tablename as name from pg_tables where schemaname = 'ktrader' order by 1"
  )
  const found: Record<string, unknown> = {}
  for (const { name } of rows)
    if (only ? only.includes(name) : !PACKED.includes(name))
      found[name] = (
        await test.postgres.query(
          `select to_json(t)::text as row from ktrader.${name} t order by 1`
        )
      ).rows
  return found
}

describe("packOldestDay", () => {
  beforeEach(async () => {
    await ensureSchema(db)
    await fillTables()
  })

  it("leaves every answer as it was, with each day that it moves", async () => {
    const before = await everyAnswer()
    expect(JSON.stringify(before)).toContain("5e-324")
    for (const day of DAYS) {
      expect(await packOldestDay(db, store, END + DAY)).toBe(day)
      expect(await listPackedDays(store)).toContain(day)
      expect(await everyAnswer()).toEqual(before)
    }
    // The result of a contract that closed at the last midnight belongs to the day after.
    expect(await rowsLeft()).toEqual([0, 2, 0])
    expect(await packOldestDay(db, store, END + DAY)).toBe(END)
    expect(await rowsLeft()).toEqual([0, 0, 0])
    expect(await everyAnswer()).toEqual(before)
    expect(await packOldestDay(db, store, END + 9 * DAY)).toBeNull()
  })

  it("moves nothing of a day that is not over by then", async () => {
    const rows = await rowsLeft()
    expect(await packOldestDay(db, store, DAYS[1]! - 1)).toBeNull()
    expect(await rowsLeft()).toEqual(rows)
    expect(await packOldestDay(db, store, DAYS[1]!)).toBe(DAYS[0])
    expect(await packOldestDay(db, store, DAYS[1]!)).toBeNull()
  })

  it("touches no other table: a running bot reads and writes what it did before", async () => {
    await saveBotHistory(
      db,
      { userId: "owner", role: "owner" },
      {
        run: run({ startedTs: FIRST, updatedTs: FIRST }),
        orders: [order({ createdTs: FIRST, updatedTs: FIRST })],
        fills: [fill({ ts: FIRST })],
        equity: [{ ts: FIRST, pnl: 1_000_000 }],
      }
    )
    const others = await dump()
    for (const table of [
      "bot_runs",
      "bot_orders",
      "bot_fills",
      "bot_equity",
      "outcomes",
      "news_items",
    ])
      expect(others[table]).not.toEqual([])
    while ((await packOldestDay(db, store, END + 9 * DAY)) !== null);
    await freeSpace(db)
    expect(await dump()).toEqual(others)
  })

  it("adds a result that comes in for a packed day to its file", async () => {
    await packOldestDay(db, store, END)
    await packOldestDay(db, store, END)
    const late = {
      tierResults: [
        tierResult("mega", { ticker: "LATE", closeTs: FIRST + HOUR }),
      ],
      whaleOrders: [
        whaleOrder({ id: "late", ticker: "LATE", ts: FIRST + HOUR / 2 }),
      ],
    }
    await save(late)
    const between = await everyAnswer()
    expect(JSON.stringify(between)).toContain("mega")
    expect(await packOldestDay(db, store, END)).toBe(FIRST)
    expect(await everyAnswer()).toEqual(between)
    expect(await packOldestDay(db, store, END)).toBe(DAYS[2])
    expect(await everyAnswer()).toEqual(between)
  })

  describe("removes no row", () => {
    let before: unknown
    let rows: Record<string, unknown>
    beforeEach(async () => {
      before = await everyAnswer()
      rows = await dump(PACKED)
    })
    /** The day stays in Postgres, whatever is in the file, and the next run moves it. */
    async function expectAnotherChance(
      broken: DocumentStore,
      problem: string | RegExp
    ): Promise<void> {
      await expect(packOldestDay(db, broken, END)).rejects.toThrow(problem)
      expect(await dump(PACKED)).toEqual(rows)
      expect(await everyAnswer()).toEqual(before)
      expect(await packOldestDay(db, store, END)).toBe(FIRST)
      expect(await everyAnswer()).toEqual(before)
    }

    it("when the file cannot be saved", () =>
      expectAnotherChance(
        {
          ...store,
          compareAndSwap: () => Promise.reject(new Error("No answer.")),
        },
        "No answer."
      ))

    it("when another run saved the file first", () =>
      expectAnotherChance(
        { ...store, compareAndSwap: () => Promise.resolve(null) },
        "written by another run"
      ))

    it("when the file is not there afterwards", () =>
      expectAnotherChance(
        { ...store, compareAndSwap: () => Promise.resolve("saved") },
        "does not have"
      ))

    it("when the list does not show the file, by which readers go", () =>
      expectAnotherChance(
        {
          ...store,
          list: () => Promise.resolve({ documents: [], next: null }),
        },
        "not in the list"
      ))

    it("when a row was changed while the day was being saved", async () => {
      const changed: DocumentStore = {
        ...store,
        async list(...asked) {
          await test.postgres.exec(
            `update ktrader.whale_orders set prints = 99 where id = 'TESTS-0-0-a'`
          )
          return store.list(...asked)
        },
      }
      await expect(packOldestDay(db, changed, END)).rejects.toThrow(
        "TESTS-0-0-a of whaleOrders as it was saved"
      )
      const now = await dump(PACKED)
      expect(now.predictions).toEqual(rows.predictions)
      expect(now.tier_results).toEqual(rows.tier_results)
      // The next run saves the row as it is now.
      expect(await packOldestDay(db, store, END)).toBe(FIRST)
      const { rows: orders } = await listWhaleOrders(db, store, {
        ticker: "TESTS-0-0",
      })
      expect(orders.find(({ id }) => id === "TESTS-0-0-a")?.prints).toBe(99)
    })

    it("when what comes back is damaged, and it does not write over a damaged file", async () => {
      const damaged = Buffer.from("not a file of ours")
      await expect(
        packOldestDay(
          db,
          {
            ...store,
            compareAndSwap: (name) => store.compareAndSwap(name, damaged, null),
          },
          END
        )
      ).rejects.toThrow("damaged")
      expect(await dump(PACKED)).toEqual(rows)
      await expect(packOldestDay(db, store, END)).rejects.toThrow("damaged")
      expect(
        Buffer.from((await store.read(nameOf(FIRST)))!.body).equals(damaged)
      ).toBe(true)
      expect(await dump(PACKED)).toEqual(rows)
    })

    it("into memory, which forgets", async () => {
      await expect(packOldestDay(db, memoryStore(), END)).rejects.toThrow(
        "Memory does not keep"
      )
      expect(await dump(PACKED)).toEqual(rows)
    })
  })

  it("makes a reader fail, and not leave rows out, when a packed day cannot be read", async () => {
    await packOldestDay(db, store, END)
    const gone: DocumentStore = { ...store, read: () => Promise.resolve(null) }
    await expect(everyAnswer(gone)).rejects.toThrow(
      `${nameOf(FIRST)} could not be read.`
    )
  })

  it("opens no file of a day outside the stretch", async () => {
    await packOldestDay(db, store, END)
    await packOldestDay(db, store, END)
    const closed: DocumentStore = {
      ...store,
      read: (name) => Promise.reject(new Error(`${name} was opened.`)),
    }
    const from = DAYS[2]!
    const secondsLeft = { min: 480, max: 600 }
    expect(await sumTiers(db, closed, { from })).not.toEqual([])
    expect(
      await listSettledPicks(db, closed, { from, secondsLeft })
    ).not.toEqual([])
    const { rows } = await listPredictions(db, closed, { limit: 9 })
    expect(rows).toHaveLength(9)
    expect((await listPredictions(db, closed, { from })).rows).toHaveLength(45)
    await expect(sumTiers(db, closed)).rejects.toThrow("was opened")
  })
})

describe("freeSpace", () => {
  it("lets new rows use the space of moved ones, signed in as the app's own login", async () => {
    await signInAsOwner(test)
    await deployAndSignIn(test, "ktrader_runtime, made after accounts")
    const size = async () =>
      (
        await test.postgres.query<{ bytes: number }>(
          "select pg_total_relation_size('ktrader.predictions')::int as bytes"
        )
      ).rows[0]!.bytes
    const oneDay = (day: number) =>
      save({
        predictions: Array.from({ length: 1_400 }, (_, n) =>
          prediction({ ticker: `T-${n % 3}`, ts: day + n * MINUTE })
        ),
      })
    await oneDay(FIRST)
    const full = await size()
    for (const day of DAYS.slice(1)) {
      await packOldestDay(db, store, END)
      await freeSpace(db)
      await oneDay(day)
    }
    expect(await listPackedDays(store)).toHaveLength(4)
    expect(await size()).toBeLessThan(full * 1.5)
  })
})

describe("keptDays", () => {
  it("is off without a number, and never below what the pages add up", () => {
    for (const value of [undefined, "", " ", "no", "0", "-5", "Infinity"])
      expect(keptDays({ JOURNAL_KEEP_DAYS: value })).toBeNull()
    expect(keptDays({ JOURNAL_KEEP_DAYS: "1" })).toBe(31)
    expect(keptDays({ JOURNAL_KEEP_DAYS: "45" })).toBe(45)
  })
})
