import type { BooksDay } from "@ktrader/core/records/books-check"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { memoryStore } from "./blob"
import {
  listBookedMarkets,
  listBookedOrders,
  listRunStarts,
  readBooksCheck,
  readBooksOf,
  saveBooksCheck,
} from "./books-check"
import { type Db, ensureSchema } from "./client"
import { saveBotHistory } from "./personal"
import { listRunBooks } from "./run-books"
import { marketPayouts, outcomes, predictions } from "./schema"
import { addTenant } from "./testing/accounts"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import { fill, followed, NOW, outcome, run } from "./testing/samples"
import type { Viewer } from "./viewer"

const ME: Viewer = { userId: "owner", role: "owner" }
const OTHER: Viewer = {
  userId: "other",
  role: "member",
  accountId: "other",
}

describe("what ktrader booked", () => {
  let test: TestDatabase
  let db: Db
  beforeAll(async () => {
    test = await openTestDatabase()
    db = test.db
    await ensureSchema(db)
    await addTenant(db, OTHER)
    const save = (
      who: Viewer,
      id: string,
      mode: "live" | "paper",
      fills: ReturnType<typeof fill>[],
      startedTs = NOW,
      equity: { ts: number; pnl: number }[] = []
    ) =>
      saveBotHistory(db, who, {
        run: run({ id, mode, startedTs }),
        fills,
        equity: equity.map((point) => ({ ...point, runId: id })),
      })
    const one = { price: 4_000, qty: 200, fee: 30_000, ts: NOW }
    await save(ME, "later", "live", [
      fill({ ...one, id: "d", orderId: "o-2", ticker: "WON", book: "ask" }),
      fill({ ...one, id: "e", orderId: "o-3", ticker: "BETWEEN" }),
      fill({ ...one, id: "f", orderId: "o-4", ticker: "OPEN" }),
    ])
    await save(
      ME,
      "first",
      "live",
      [
        fill({ ...one, id: "a", orderId: "o-0", ticker: "WON", ts: NOW - 9 }),
        fill({ ...one, id: "b", orderId: "o-1", ticker: "WON", ts: NOW + 3 }),
        fill({ ...one, id: "c", orderId: "o-1", ticker: "WON", ts: NOW + 2 }),
        fill({ ...one, id: "g", orderId: "o-9", ticker: "OLD", ts: NOW - 9 }),
      ],
      NOW - 10,
      [-9, -7, -5, 1].map((at, index) => ({ ts: NOW + at, pnl: index }))
    )
    await save(ME, "paper", "paper", [fill({ ...one, ticker: "ON PAPER" })])
    await save(OTHER, "theirs", "live", [fill({ ...one, ticker: "THEIRS" })])
    await db
      .insert(outcomes)
      .values({ ...outcome({ ticker: "WON" }), recordedTs: NOW })
    await db.insert(predictions).values(followed("WON"))
    await db.insert(marketPayouts).values({
      ticker: "BETWEEN",
      eventTicker: "TEST",
      seriesTicker: "TESTS",
      closeTs: NOW,
      payout: 2_500,
      settledTs: NOW,
    })
  })
  afterAll(() => test.close())

  it("is one line for each order, of the viewer's runs of one kind", async () => {
    const orders = await listBookedOrders(db, ME, "live", NOW)
    expect(orders.sort((a, b) => (a.orderId < b.orderId ? -1 : 1))).toEqual([
      {
        orderId: "o-1",
        ticker: "WON",
        ts: NOW + 2,
        qty: 400,
        value: 1_600_000,
        fees: 60_000,
      },
      ...[
        { orderId: "o-2", ticker: "WON", qty: -200 },
        { orderId: "o-3", ticker: "BETWEEN", qty: 200 },
        { orderId: "o-4", ticker: "OPEN", qty: 200 },
      ].map((one) => ({ ...one, ts: NOW, value: 800_000, fees: 30_000 })),
    ])
  })

  it("is what each market was left with after all its fills, and its result", async () => {
    const markets = await listBookedMarkets(
      db,
      ME,
      "live",
      NOW,
      new Map([["OPEN", { payout: 7_500, closeTs: NOW + 5 }]])
    )
    const { closeTs } = outcome()
    const is = { held: 200, traded: 200, isFollowed: false }
    expect(markets.sort((a, b) => (a.ticker < b.ticker ? -1 : 1))).toEqual([
      { ...is, ticker: "BETWEEN", result: 2_500, closeTs: NOW },
      { ...is, ticker: "OPEN", result: 7_500, closeTs: NOW + 5 },
      // With the fill from before `fromTs`, and 200 that were sold.
      {
        ...{ ticker: "WON", held: 400, traded: 800 },
        ...{ result: "yes", closeTs, isFollowed: true },
      },
    ])
    const paper = await listBookedMarkets(db, ME, "paper", NOW)
    expect(paper).toEqual([
      { ...is, ticker: "ON PAPER", result: null, closeTs: null },
    ])
  })

  it("is what each run made, with its fills on the markets that were asked for", async () => {
    const runs = await listRunBooks(db, ME, "live", {
      ...{ lookedTs: NOW - 6, backMs: 1 },
      markets: [
        { ticker: "WON", closeTs: NOW + 5 },
        { ticker: "OPEN", closeTs: null },
        { ticker: "OLD", closeTs: NOW - 9 },
      ],
    })
    expect(
      runs.map(({ runId, startedTs, fills }) => ({
        ...{ runId, startedTs },
        fills: fills.map(({ ticker, ts }) => [ticker, ts - NOW]).sort(),
      }))
    ).toEqual([
      {
        ...{ runId: "first", startedTs: NOW - 10 },
        fills: [
          ["WON", -9],
          ["WON", 2],
          ["WON", 3],
        ],
      },
      {
        ...{ runId: "later", startedTs: NOW },
        fills: [
          ["OPEN", 0],
          ["WON", 0],
        ],
      },
    ])
    // With the last word before that moment, and none before it.
    expect(runs.map(({ curve }) => curve)).toEqual([
      [
        { ts: NOW - 7, pnl: 1 },
        { ts: NOW - 5, pnl: 2 },
        { ts: NOW + 1, pnl: 3 },
      ],
      [],
    ])
    const later = (...tickers: string[]) =>
      listRunBooks(db, ME, "live", {
        ...{ lookedTs: NOW + 1, backMs: 1 },
        markets: tickers.map((ticker) => ({ ticker, closeTs: null })),
      })
    expect(await later()).toEqual([])
    expect(await later("ON PAPER", "THEIRS")).toEqual([])
    expect(await later("OPEN")).toMatchObject([{ runId: "later" }])
  })

  it("begins earlier for a run that stood still, with what ended while it did", async () => {
    // Its last word was five moments before, and it wrote the next one after that.
    const [first] = await listRunBooks(db, ME, "live", {
      ...{ lookedTs: NOW, backMs: 1 },
      markets: [
        { ticker: "OLD", closeTs: NOW - 5 },
        { ticker: "WON", closeTs: NOW - 7 },
      ],
    })
    expect(first).toMatchObject({ runId: "first", fills: [{ ticker: "OLD" }] })
    expect(first?.curve.map(({ ts }) => ts - NOW)).toEqual([-5, 1])
  })

  it("begins with the first run of that kind", async () => {
    expect(await listRunStarts(db, ME, "live")).toEqual([
      { id: "first", startedTs: NOW - 10 },
      { id: "later", startedTs: NOW },
    ])
    expect(await listRunStarts(db, ME, "demo")).toEqual([])
  })
})

describe("what the check found", () => {
  const day = (name: string, comparedTs = NOW): BooksDay => ({
    day: name,
    comparedTs,
    orders: 1,
    markets: 1,
    runs: 1,
    unfollowed: 0,
    waiting: 0,
    totals: null,
    differences: [
      {
        kind: "fee",
        ticker: "MARKET",
        orderId: "o-1",
        booked: null,
        kalshi: 10_000,
      },
      {
        ...{ kind: "profit", ticker: null, orderId: null, runId: "first" },
        ...{ booked: -1, kalshi: 20_000 },
      },
    ],
    more: 0,
  })
  const cash = { ts: NOW, booked: 1, kalshi: 2, offSince: NOW - 1 }

  it("is kept for each bot, and a day that is compared again replaces itself", async () => {
    const store = memoryStore()
    const real = { ...ME, side: "real" } as const
    expect(await readBooksCheck(store, real)).toBeNull()
    await saveBooksCheck(store, real, {
      days: [day("2026-12-28"), day("2026-12-27")],
      cash,
    })
    await saveBooksCheck(store, real, { problem: "Kalshi did not answer." })
    expect(await readBooksCheck(store, real)).toEqual({
      days: [day("2026-12-27"), day("2026-12-28")],
      cash,
      problem: "Kalshi did not answer.",
    })
    // The cash says nothing about the days.
    await saveBooksCheck(store, real, { cash })
    expect((await readBooksCheck(store, real))?.problem).not.toBeNull()
    await saveBooksCheck(store, real, {
      days: [day("2026-12-28", NOW + 1)],
      problem: null,
    })
    expect(await readBooksCheck(store, real)).toEqual({
      days: [day("2026-12-27"), day("2026-12-28", NOW + 1)],
      cash,
      problem: null,
    })
    expect(await readBooksCheck(store, ME)).toBeNull()
  })

  it("is the days of all bots with real money and the cash of its own for each of them", async () => {
    const store = memoryStore()
    const real = { ...ME, side: "real" } as const
    const eth = { ...real, botId: "b00001" }
    expect(await readBooksOf(store, eth)).toBeNull()
    const days = [day("2026-12-28")]
    await saveBooksCheck(store, real, { days, cash, problem: "No answer." })
    const own = { days, cash: null, problem: "No answer." }
    expect(await readBooksOf(store, eth)).toEqual(own)
    const part = { ...cash, kalshi: 400, part: { of: 4_000, whole: 10_000 } }
    await saveBooksCheck(store, eth, { cash: part })
    expect(await readBooksOf(store, eth)).toEqual({ ...own, cash: part })
    expect(await readBooksOf(store, real)).toEqual({ ...own, cash })
  })

  it("is nothing when the document is damaged, and is made again", async () => {
    const store = memoryStore()
    await store.write("bot/owner/books-check.json", '{"days":[{}]}')
    expect(await readBooksCheck(store, ME)).toBeNull()
    await saveBooksCheck(store, ME, { days: [day("2026-12-28")] })
    expect((await readBooksCheck(store, ME))?.days).toHaveLength(1)
  })
})
