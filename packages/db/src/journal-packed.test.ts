import type { Prediction } from "@ktrader/core"
import { getTableColumns } from "drizzle-orm"
import type { PgTable } from "drizzle-orm/pg-core"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { type DocumentStore, memoryStore } from "./blob"
import { type Db, ensureSchema } from "./client"
import { insertMinute, type Minute, readMinutes, recordMinute } from "./journal"
import {
  freeSpace,
  keptDays,
  listPackedDays,
  OldDaysError,
  packOldestDay,
  spaceProblem,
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
import { predictions, tierResults, whaleOrders } from "./schema"
import {
  deployAndSignIn,
  openTestDatabase,
  SETUP_NAMES,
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
/** It refuses every read and every list, and says which it was. */
const closed = (): DocumentStore => ({
  ...blobLike(),
  read: (name) => Promise.reject(new Error(`${name} was opened.`)),
  list: (prefix) => Promise.reject(new Error(`${prefix} was listed.`)),
})

const call = {
  kind: "trade" as const,
  side: "no" as const,
  price: 4_300,
  maxPrice: 4_400,
  edge: 312.5,
  contracts: 12.5,
}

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
            ...(minutes === 5 ? { verdict: call } : {}),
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
    { limit: 4, series: ["HOURS"] },
    { series: [] },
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
      await listSettledPicks(db, from, {
        from: start,
        secondsLeft,
        series: ["HOURS"],
      }),
      // These are calls, which Postgres keeps without the minutes that follow.
      await listSettledPicks(db, from, {
        from: start,
        secondsLeft: { min: 300, max: 360 },
      }),
      await sumTiers(db, from, { from: start }),
      await sumTiers(db, from, { from: start, to: DAYS[3]!, leftOut }),
      await sumTiers(db, from, { from: start, kind: "above" }),
      await sumTiers(db, from, { from: start, series: ["HOURS"] })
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
/** In what `fillTables` writes. */
const CALLS = 15
const rowsLeft = async (): Promise<number[]> =>
  Promise.all(PACKED.map(countRows))

/** What Postgres has, letter by letter. Without `only`, every table that packing leaves alone. */
async function dump(only?: string[]): Promise<Record<string, unknown>> {
  const { rows } = await test.postgres.query<{ name: string }>(
    "select tablename as name from pg_tables where schemaname = 'ktrader' order by 1"
  )
  const found: Record<string, unknown> = {}
  for (const { name } of rows)
    if (only ? only.includes(name) : ![...PACKED, "packed_days"].includes(name))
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
      expect((await listPackedDays(db))[0]).toBe(day)
      expect(await everyAnswer()).toEqual(before)
    }
    // The result of a contract that closed at the last midnight belongs to the day after.
    expect(await rowsLeft()).toEqual([CALLS, 2, 0])
    expect(await packOldestDay(db, store, END + DAY)).toBe(END)
    expect(await rowsLeft()).toEqual([CALLS, 0, 0])
    expect(await everyAnswer()).toEqual(before)
    expect(await packOldestDay(db, store, END + 9 * DAY)).toBeNull()
  })

  it("asks the document store for nothing that Postgres has: it may be down", async () => {
    const before = await everyAnswer()
    expect(await everyAnswer(closed())).toEqual(before)
    await packOldestDay(db, store, END)
    await packOldestDay(db, store, END)
    const from = DAYS[2]!
    const secondsLeft = { min: 480, max: 600 }
    expect(await sumTiers(db, closed(), { from })).not.toEqual([])
    expect(
      await listSettledPicks(db, closed(), { from, secondsLeft })
    ).not.toEqual([])
    const { rows } = await listPredictions(db, closed(), { limit: 9 })
    expect(rows).toHaveLength(9)
    expect((await listPredictions(db, closed(), { from })).rows).toHaveLength(
      45
    )
    await expect(sumTiers(db, closed())).rejects.toThrow(OldDaysError)
  })

  it("moves nothing in a database from before migration 0013, and every reader works", async () => {
    const before = await everyAnswer()
    const rows = await dump(PACKED)
    await test.postgres.exec("drop table ktrader.packed_days")
    expect(await everyAnswer()).toEqual(before)
    await expect(packOldestDay(db, store, END)).rejects.toThrow()
    expect(await dump(PACKED)).toEqual(rows)
    expect(await everyAnswer()).toEqual(before)
  })

  it("lists every call without opening a file", async () => {
    const calls = (from: DocumentStore) =>
      all((cursor) =>
        listPredictions(db, from, { cursor, limit: 4, trades: true })
      )
    const before = await calls(store)
    expect(before.flat()).toHaveLength(CALLS)
    while ((await packOldestDay(db, store, END + 9 * DAY)) !== null);
    expect(await listPackedDays(db)).toHaveLength(6)
    expect(await calls(closed())).toEqual(before)
  })

  it("opens the files of ten old days at most for a page of chosen series, and the next page goes on there", async () => {
    const about = (day: number, series: string) =>
      prediction({
        ticker: `${series}-${day}`,
        eventTicker: `${series}-${day}`,
        seriesTicker: series,
        ts: day,
        closeTs: day + 9 * MINUTE,
      })
    const earlier = Array.from({ length: 25 }, (_, n) => FIRST - (n + 1) * DAY)
    await save({
      predictions: [
        ...earlier.map((day) => about(day, "HOURS")),
        about(earlier.at(-1)!, "RARE"),
      ],
    })
    const lists = (from: DocumentStore) =>
      Promise.all(
        [["RARE"], ["HOURS"], ["RARE", "HOURS"]].map(async (series) =>
          (
            await all((cursor) =>
              listPredictions(db, from, { cursor, limit: 7, series })
            )
          ).flat()
        )
      )
    const before = await lists(store)
    expect(before.map((rows) => rows.length)).toEqual([1, 50, 51])
    while ((await packOldestDay(db, store, END + 9 * DAY)) !== null);
    expect(await listPackedDays(db)).toHaveLength(31)
    expect(await lists(store)).toEqual(before)

    const opened: string[] = []
    const watched: DocumentStore = {
      ...store,
      read: (name) => {
        opened.push(name)
        return store.read(name)
      },
    }
    const series = ["RARE"]
    const first = await listPredictions(db, watched, { series })
    expect(first.rows).toEqual([])
    expect(first.next).not.toBeNull()
    expect(opened).toHaveLength(10)
    // Whoever says how far back it goes gets all of it at once.
    const { rows, next } = await listPredictions(db, store, {
      series,
      from: earlier.at(-1)!,
    })
    expect([rows.length, next]).toEqual([1, null])
  })

  it("keeps the order of rows of the same moment, wherever a page ends", async () => {
    const ts = FIRST + HOUR
    const at = (tickers: string) =>
      tickers.split("").map((ticker) => ({
        ticker,
        ts,
      }))
    const orders = (ids: string) =>
      at(ids).map((one) => whaleOrder({ ...one, id: one.ticker }))
    await save({
      predictions: at("ABCDE").map((one) =>
        prediction({
          ...one,
          closeTs: ts + 9 * MINUTE,
          ...(one.ticker === "B" ? { verdict: call } : {}),
        })
      ),
      whaleOrders: orders("ABDE"),
    })
    const lists = async (limit: number): Promise<unknown[]> => [
      await all((cursor) =>
        listPredictions(db, store, { cursor, limit, to: ts + 1 })
      ),
      await all((cursor) => listWhaleOrders(db, store, { cursor, limit })),
    ]
    await packOldestDay(db, store, END)
    // This one comes when its day is packed already.
    await save({ whaleOrders: orders("C") })
    const found = [await lists(1), await lists(2), await lists(500)]
    await packOldestDay(db, store, END)
    expect([await lists(1), await lists(2), await lists(500)]).toEqual(found)
    const { rows } = await listWhaleOrders(db, store)
    expect(rows.filter((order) => order.ts === ts).map(({ id }) => id)).toEqual(
      ["E", "D", "C", "B", "A"]
    )
    const { rows: made } = await listPredictions(db, store, { to: ts + 1 })
    expect(made.slice(0, 5).map((row) => row.prediction.ticker)).toEqual([
      "E",
      "D",
      "C",
      "B",
      "A",
    ])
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

  it("counts a result once that comes in again, corrected, for a packed day", async () => {
    await packOldestDay(db, store, END)
    const day = { from: FIRST - 1, to: DAYS[1]! - 1 }
    const markets = async () =>
      (await sumTiers(db, store, day)).map((one) => [
        one.tier,
        one.markets,
        one.orders,
      ])
    expect(await markets()).toEqual([
      ["whale", 2, 6],
      ["retail", 2, 20],
    ])
    const again = { ticker: "TESTS-0-0", closeTs: FIRST + 15 * MINUTE }
    await save({ tierResults: [tierResult("whale", { ...again, orders: 9 })] })
    const corrected = [
      ["whale", 2, 12],
      ["retail", 2, 20],
    ]
    expect(await markets()).toEqual(corrected)
    expect(await packOldestDay(db, store, END)).toBe(FIRST)
    expect(await markets()).toEqual(corrected)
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

    it("when the day cannot be written down as packed, by which readers go", async () => {
      await test.postgres.exec(
        "alter table ktrader.packed_days add constraint shut check (false)"
      )
      await expect(packOldestDay(db, store, END)).rejects.toThrow()
      await test.postgres.exec(
        "alter table ktrader.packed_days drop constraint shut"
      )
      await expectAnotherChance(
        { ...store, read: () => Promise.reject(new Error("No answer.")) },
        "No answer."
      )
    })

    it("when a row was changed while the day was being saved", async () => {
      const changed: DocumentStore = {
        ...store,
        async compareAndSwap(...asked) {
          await test.postgres.exec(
            `update ktrader.whale_orders set prints = 99 where id = 'TESTS-0-0-a'`
          )
          return store.compareAndSwap(...asked)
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
    for (const from of [gone, closed()])
      await expect(everyAnswer(from)).rejects.toThrow(
        new OldDaysError(`${nameOf(FIRST)} could not be read.`)
      )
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
    expect(await listPackedDays(db)).toHaveLength(4)
    expect(await size()).toBeLessThan(full * 1.5)
  })

  it.each(SETUP_NAMES)("is allowed to %s", async (setup) => {
    await signInAsOwner(test)
    await deployAndSignIn(test, setup)
    expect(await spaceProblem(db)).toBeNull()
  })

  it("has a problem that says what to do where Postgres would only skip a table", async () => {
    await signInAsOwner(test)
    await deployAndSignIn(test, "ktrader_runtime, made before accounts")
    const asOwner = (statement: string) =>
      test.postgres.exec(
        `set session authorization ktrader_migrator; ${statement}; set session authorization ktrader_runtime`
      )
    await asOwner(
      "revoke maintain on ktrader.whale_orders from ktrader_runtime"
    )
    // This is why somebody has to ask: it does not fail.
    await freeSpace(db)
    const problem = await spaceProblem(db)
    expect(problem).toContain("cannot be used again")
    const [grant] = /grant maintain on .* to ktrader_runtime/.exec(
      problem ?? ""
    )!
    await asOwner(grant)
    expect(await spaceProblem(db)).toBeNull()
  })
})

/**
 * What the files in journal-packed/ hold, by these names and in these types. They are the
 * only copy of the rows, and a name or a type that is not here any more reads as null in
 * every one of them. You added a column? Add it here: it is null in older files. You renamed,
 * retyped or dropped one? Write every file again first, or keep the column.
 */
const IN_FILES = {
  predictions: `ts timestamp with time zone, closeTs timestamp with time zone,
    floorStrike double precision, capStrike double precision, indexValue double precision,
    model double precision, market double precision, blended double precision,
    edge double precision, contracts double precision, price integer, maxPrice integer,
    bid integer, ask integer, featureVersion integer, minute integer, verdict text, side text,
    ticker text, eventTicker text, seriesTicker text, kind text, indexSource text,
    modelVersion text, features double precision[], pickBuyUpTo integer, pickSellFrom integer,
    pickFinish text, pickSide text, pickConfidence text, spotPrice double precision,
    spotVenue text, spotTs timestamp with time zone`,
  tierResults: `ticker text, tier text, closeTs timestamp with time zone, orders integer,
    yes bigint, no bigint, profit bigint, after60s double precision,
    recordedTs timestamp with time zone`,
  whaleOrders: `id text, ticker text, ts timestamp with time zone, taker text, qty bigint,
    avgPrice double precision, worstPrice integer, cost bigint, effective bigint, tier text,
    prints integer, levels integer, sweep boolean, tail boolean, direction smallint,
    msToClose bigint`,
}

describe("the columns of the packed files", () => {
  it.each(Object.entries({ predictions, tierResults, whaleOrders }))(
    "are those of %s",
    (name, table) => {
      const columns = Object.entries(getTableColumns(table as PgTable)).map(
        ([key, column]) => `${key} ${column.getSQLType()}`
      )
      expect(
        columns.sort(),
        "The files in journal-packed/ hold these columns by name, and they are the only copy. Read the comment on IN_FILES in journal-packed.test.ts before you change this list."
      ).toEqual(IN_FILES[name as keyof typeof IN_FILES].split(/,\s+/).sort())
    }
  )
})

describe("keptDays", () => {
  it("is off without a number, and never below what the pages add up", () => {
    for (const value of [undefined, "", " ", "no", "0", "-5", "Infinity"])
      expect(keptDays({ JOURNAL_KEEP_DAYS: value })).toBeNull()
    expect(keptDays({ JOURNAL_KEEP_DAYS: "1" })).toBe(31)
    expect(keptDays({ JOURNAL_KEEP_DAYS: "45" })).toBe(45)
  })
})
