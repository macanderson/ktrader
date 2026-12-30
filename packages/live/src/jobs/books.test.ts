import type { BotStatus, Fill, MarketSpec, Order } from "@ktrader/core"
import { CONTRACT, DOLLAR, endingOf } from "@ktrader/core"
import type {
  BooksCheck,
  BooksDifference,
} from "@ktrader/core/records/books-check"
import type { Db, DocumentStore, Viewer } from "@ktrader/db"
import { saveBotHistory } from "@ktrader/db"
import { readBooksCheck } from "@ktrader/db/books-check"
import { writeBotStatus } from "@ktrader/db/bot"
import { ensureSchema } from "@ktrader/db/client"
import { outcomes } from "@ktrader/db/schema"
import { openTestDatabase, startOver } from "@ktrader/db/testing/database"
import type { TestDatabase } from "@ktrader/db/testing/database"
import { outcome, run } from "@ktrader/db/testing/samples"
import { createBudget } from "@ktrader/kalshi/budget"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { authHeaders } from "@ktrader/kalshi/sign"
import { NOON, windowSpec } from "@ktrader/kalshi/testing/markets"
import type { MockOrder } from "@ktrader/kalshi/testing/memory-exchange"
import { MockExchange } from "@ktrader/kalshi/testing/mock-exchange"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import type { Clock } from "../clock"
import { booksProblems, openAccount, runBooks } from "./books"
import type { BooksRequest } from "./books"
import { KALSHI_LEASE, takeLease } from "./lease"
import { blobLike } from "./testing/market"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** The day of the trades in New York. `NOON` is its middle. */
const TODAY = "2027-01-05"
/** 18 minutes past three in the morning after it: the first run that compares it. */
const AFTER = NOON + 15 * HOUR + 18 * MINUTE
const SUBACCOUNT = 3
const ME: Viewer = { userId: "owner", role: "owner" }
const REAL = { ...ME, side: "real" } as const

let test: TestDatabase
let db: Db
let store: DocumentStore
let exchange: MockExchange
let now = NOON
let rest: KalshiRest
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
})
afterAll(() => test.close())
beforeEach(async () => {
  store = blobLike()
  now = NOON
  await startOver(test)
  exchange = await MockExchange.start({ now: () => now })
  const { credentials, hosts, floor } = exchange
  rest = new KalshiRest({
    hosts,
    sign: (method, path, ts) => authHeaders(credentials, method, path, ts),
    now: () => now,
    // The clock stands still, so what is spent never comes back.
    budget: createBudget({ capacity: 100_000, perSecond: 1 }),
    tries: 1,
  })
  floor.open(100 * DOLLAR)
  floor.openSubaccount(SUBACCOUNT, 100 * DOLLAR)
})
afterEach(async () => {
  // It only ever asks: whatever happened in a test, nothing was sent.
  expect(
    exchange.requests.filter(({ call }) => !call.startsWith("GET "))
  ).toEqual([])
  await exchange.stop()
})

/** A clock on which waiting takes no time. */
const clock: Clock = {
  now: () => now,
  every: () => () => undefined,
  after(ms, work) {
    now += ms
    queueMicrotask(work)
    return () => undefined
  },
}

const books = (over: Partial<BooksRequest> = {}) =>
  runBooks({
    store,
    clock,
    deadline: now + 13 * MINUTE,
    viewer: ME,
    openDb: () => Promise.resolve(db),
    rest,
    account: { rest, subaccount: SUBACCOUNT },
    ...over,
  })

/** Lists a contract on which somebody offers YES at 40 cents. */
function list(openTs = NOON): MarketSpec {
  const market = windowSpec(openTs)
  exchange.floor.addMarket(market)
  exchange.floor.setBook(market.ticker, {
    ask: [[4_000, 100 * CONTRACT]],
    bid: [[3_900, 100 * CONTRACT]],
  })
  return market
}

/** The bot's own order at the exchange. */
const buy = (
  { ticker }: MarketSpec,
  clientId: string,
  contracts = 10
): MockOrder =>
  exchange.floor.place({
    ...{ clientId, ticker, subaccount: SUBACCOUNT, qty: contracts * CONTRACT },
    ...{ book: "bid", price: 4_000, tif: "ioc", postOnly: false },
    ...{ reduceOnly: false, expiresTs: null, groupId: null },
  })

/** What the bot books for it. */
const fillOf = (order: MockOrder, over: Partial<Fill> = {}): Fill => ({
  id: `fill of ${order.orderId}`,
  orderId: order.orderId,
  clientId: order.clientId,
  ticker: order.ticker,
  book: order.book,
  price: order.price,
  qty: order.filled,
  maker: false,
  fee: order.fees.taker,
  ts: order.createdTs,
  ...over,
})
const saveFills = (
  fills: Fill[],
  mode: "live" | "paper" = "live",
  orders: Order[] = []
) =>
  saveBotHistory(db, ME, {
    run: run({ id: "m1", mode, startedTs: NOON - HOUR }),
    orders,
    fills,
  })

/** Kalshi settles the market, and the minute job writes the result down. */
async function settle(market: MarketSpec, isNoted = true): Promise<void> {
  now = market.closeTs + 10_000
  exchange.floor.settle(market.ticker, "yes")
  if (isNoted) await note(market)
}
const note = ({ ticker, closeTs }: MarketSpec) =>
  db.insert(outcomes).values({
    ...outcome({ ticker, closeTs, settledTs: closeTs + MINUTE }),
    recordedTs: closeTs,
  })

const status = (over: Partial<BotStatus>): BotStatus =>
  ({
    runId: "m1",
    heartbeatTs: now,
    revision: 1,
    mode: "live",
    state: "running",
    stopReason: null,
    note: "",
    limits: run().limits,
    cash: 0,
    atRisk: 0,
    pnlToday: 0,
    pnlTotal: 0,
    feesTotal: 0,
    drawdown: 0,
    armedUntil: null,
    rule: null,
    shift: { holder: "s", startedTs: now, endsTs: null, leaseUntil: now },
    signals: { seq: 0, hash: "0".repeat(64) },
    problem: null,
    openOrders: [],
    positions: [],
    ...over,
  }) satisfies BotStatus

const differences = async (): Promise<BooksDifference[]> =>
  (await readBooksCheck(store, REAL))?.days.at(-1)?.differences ?? []

describe("the books of the bot with real money", () => {
  it("agree with the account at Kalshi, and the day says so", async () => {
    const market = list()
    now += MINUTE
    const order = buy(market, "m1-A-1")
    await saveFills([fillOf(order)])
    await settle(market)
    now = AFTER
    const report = await books()
    expect(report.failed).toBeUndefined()
    expect(report.did.real).toEqual({
      state: "compared",
      days: [TODAY],
      differ: [],
    })
    const totals = {
      contracts: 10 * CONTRACT,
      value: 4 * DOLLAR,
      fees: order.fees.taker,
      payouts: 10 * DOLLAR,
    }
    expect((await readBooksCheck(store, REAL))?.days).toEqual([
      {
        day: TODAY,
        comparedTs: AFTER,
        orders: 1,
        markets: 1,
        waiting: 0,
        totals: { booked: totals, kalshi: totals },
        differences: [],
        more: 0,
      },
    ])

    // It is done with for good, and Kalshi is left alone.
    const asked = exchange.requests.length
    now += HOUR
    expect((await books()).did.real?.state).toBe("up_to_date")
    expect(exchange.requests).toHaveLength(asked)
  })

  it("lack a fill, have another fee and miss a payout: each is found with both sides", async () => {
    const [first, second, third] = [0, 15, 30].map((minutes) =>
      list(NOON + minutes * MINUTE)
    )
    if (!first || !second || !third) throw new Error("no markets")
    now += MINUTE
    const lacking = buy(first, "m1-A-1")
    now += 15 * MINUTE
    const costly = buy(second, "m1-B-1")
    now += 15 * MINUTE
    const unpaid = buy(third, "m1-C-1")
    await saveFills([
      fillOf(costly, { fee: costly.fees.taker - 10_000 }),
      fillOf(unpaid),
    ])
    for (const market of [first, second]) await settle(market)
    await settle(third, false)
    now = AFTER
    const report = await books()
    expect(report.did.real).toMatchObject({ days: [TODAY], differ: [TODAY] })
    const none = { orderId: null, kind: "payout" }
    const found = await differences()
    expect(found).toHaveLength(4)
    expect(found).toEqual(
      expect.arrayContaining([
        {
          kind: "contracts",
          ticker: first.ticker,
          orderId: lacking.orderId,
          booked: null,
          kalshi: 10 * CONTRACT,
        },
        {
          ...none,
          ticker: first.ticker,
          booked: null,
          kalshi: 10 * DOLLAR,
        },
        {
          kind: "fee",
          ticker: second.ticker,
          orderId: costly.orderId,
          booked: costly.fees.taker - 10_000,
          kalshi: costly.fees.taker,
        },
        {
          ...none,
          ticker: third.ticker,
          booked: null,
          kalshi: 10 * DOLLAR,
        },
      ])
    )
  })

  it("lack the fills of a run that the database has not heard of yet", async () => {
    await saveFills([])
    const market = list()
    now += MINUTE
    const { orderId } = buy(market, "m2-A-1")
    now = AFTER
    await writeBotStatus(store, REAL, status({ runId: "m2" }))
    await books()
    expect(await differences()).toMatchObject([{ kind: "contracts", orderId }])
  })

  it("have a payout that Kalshi never paid", async () => {
    const market = list()
    now += MINUTE
    await saveFills([fillOf(buy(market, "m1-A-1"))])
    await settle(market)
    exchange.floor.settlements.length = 0
    now = AFTER
    await books()
    expect(await differences()).toEqual([
      {
        kind: "payout",
        ticker: market.ticker,
        orderId: null,
        booked: 10 * DOLLAR,
        kalshi: null,
      },
    ])
  })

  it("leave out what a person traded, there and in another subaccount", async () => {
    const market = list()
    now += MINUTE
    await saveFills([fillOf(buy(market, "m1-A-1"))])
    buy(market, "by hand")
    exchange.floor.byHand(market.ticker, "bid", 4_000, 5 * CONTRACT)
    await settle(market)
    now = AFTER
    await books()
    expect((await readBooksCheck(store, REAL))?.days).toMatchObject([
      { orders: 1, markets: 1, differences: [] },
    ])
  })

  it("are compared again until what was late has come", async () => {
    const market = list()
    now += MINUTE
    await saveFills([fillOf(buy(market, "m1-A-1"))])
    await settle(market, false)
    now = AFTER
    await books()
    expect(await differences()).toHaveLength(1)
    await note(market)
    now += HOUR
    expect((await books()).did.real).toEqual({
      state: "compared",
      days: [TODAY],
      differ: [],
    })
    expect(await differences()).toEqual([])
  })

  it("keep a difference that nothing explained within three days", async () => {
    const market = list()
    now += MINUTE
    await saveFills([fillOf(buy(market, "m1-A-1"), { fee: 0 })])
    await settle(market)
    now = AFTER + 3 * DAY
    expect((await books()).did.real?.differ).toEqual([TODAY])
    now += HOUR
    expect((await books()).did.real?.state).toBe("up_to_date")
    const found = (await readBooksCheck(store, REAL))?.days
    expect(found?.find(({ day }) => day === TODAY)?.differences).toHaveLength(1)
  })

  it("are not compared before the results of the day are in", async () => {
    await saveFills([])
    now = NOON + 14 * HOUR
    expect((await books()).did.real).toMatchObject({ days: [] })
    expect(exchange.requests).toEqual([])
  })

  it("need no key while no run with real money was ever on", async () => {
    now = AFTER
    const report = await books({ account: { problem: "There is no key." } })
    expect(report.failed).toBeUndefined()
    expect(report.did.real?.state).toBe("never_traded")
  })

  it("fail in words when Kalshi or the key does not answer, and the next run makes up for it", async () => {
    await saveFills([])
    now = AFTER
    const report = await books({ account: { problem: "There is no key." } })
    expect(report.failed).toBe(
      "The books of the bot with real money were not compared. There is no key."
    )
    expect((await readBooksCheck(store, REAL))?.problem).toBe(
      "There is no key."
    )
    exchange.trouble("GET /portfolio/fills", {
      kind: "refused",
      status: 400,
      code: "invalid_parameters",
    })
    expect((await books()).failed).toContain("invalid parameters")
    expect((await books()).did.real).toMatchObject({ days: [TODAY] })
    expect((await readBooksCheck(store, REAL))?.problem).toBeNull()
  })
})

describe("the cash of the bot with real money", () => {
  const cash = async () => (await readBooksCheck(store, REAL))?.cash

  it("is compared once a day while the bot trades", async () => {
    await saveFills([])
    now = AFTER
    await writeBotStatus(store, REAL, status({ cash: 100 * DOLLAR }))
    await books()
    expect(await cash()).toEqual({
      ts: AFTER,
      booked: 100 * DOLLAR,
      kalshi: 100 * DOLLAR,
    })
    now += HOUR
    await writeBotStatus(store, REAL, status({ cash: 1 }))
    await books()
    expect(await cash()).toMatchObject({ ts: AFTER })
  })

  it("is looked at again before a difference counts", async () => {
    await saveFills([])
    now = AFTER
    await writeBotStatus(store, REAL, status({ cash: 99 * DOLLAR }))
    await books()
    const found = { booked: 99 * DOLLAR, kalshi: 100 * DOLLAR }
    // The last sign of life is over a minute old at the third look, so nobody knows.
    expect(await cash()).toBeNull()
    await writeBotStatus(
      store,
      REAL,
      status({ cash: 99 * DOLLAR, heartbeatTs: now + 2 * MINUTE })
    )
    await books()
    expect(await cash()).toMatchObject(found)
    // An hour later it is right, and nobody waits a day to hear that.
    now += HOUR
    await writeBotStatus(store, REAL, status({ cash: 100 * DOLLAR }))
    await books()
    expect(await cash()).toMatchObject({ ts: now, booked: 100 * DOLLAR })
  })

  it("is left open while the bot holds something and goes by its own sum", async () => {
    await saveFills([])
    now = AFTER
    const { ticker } = list()
    const holding = status({
      ...{ cash: 90 * DOLLAR, heartbeatTs: now + 5 * MINUTE },
      positions: [{ ticker, qty: 100, cost: 400_000, fees: 0, realized: 0 }],
    })
    await writeBotStatus(store, REAL, holding)
    await books()
    expect(await cash()).toBeNull()
    // The same on both sides counts all the same.
    await writeBotStatus(store, REAL, { ...holding, cash: 100 * DOLLAR })
    await books()
    expect(await cash()).toMatchObject({ booked: 100 * DOLLAR })
  })

  it("is not compared with what a bot left behind that is off", async () => {
    await saveFills([])
    now = AFTER
    await writeBotStatus(
      store,
      REAL,
      status({ cash: 1, stopReason: "stopped_by_owner" })
    )
    await books()
    expect(await cash()).toBeNull()
  })
})

describe("the results that the paper bot went by", () => {
  const paper = () => readBooksCheck(store, ME)

  it("are compared with what Kalshi published, and never with the account", async () => {
    const [same, other, missing, open] = [0, 15, 30, 45].map((minutes) =>
      list(NOON + minutes * MINUTE)
    )
    if (!same || !other || !missing || !open) throw new Error("no markets")
    await saveFills(
      [same, other, missing, open].map(({ ticker, openTs }, index) => ({
        ...{ id: `f${index}`, orderId: `p${index}`, clientId: `m1-${index}` },
        ...{ ticker, book: "bid", price: 4_000, qty: 100, maker: false },
        ...{ fee: 0, ts: openTs + MINUTE },
      })),
      "paper"
    )
    exchange.floor.settle(same.ticker, "yes")
    exchange.floor.settle(other.ticker, "no")
    exchange.floor.settle(missing.ticker, 2_500)
    await note(same)
    await note(other)
    now = AFTER
    const report = await books({ account: { problem: "There is no key." } })
    expect(report.failed).toBeUndefined()
    expect(report.did.paper).toEqual({
      state: "compared",
      days: [TODAY],
      differ: [TODAY],
    })
    const [day] = (await paper())?.days ?? []
    expect(day).toMatchObject({ markets: 3, waiting: 1, totals: null })
    const about = { kind: "result", orderId: null }
    expect(day?.differences).toHaveLength(2)
    expect(day?.differences).toEqual(
      expect.arrayContaining([
        { ...about, ticker: other.ticker, booked: 10_000, kalshi: 0 },
        { ...about, ticker: missing.ticker, booked: null, kalshi: 2_500 },
      ])
    )
    expect(
      exchange.requests.filter(({ call }) => call.includes("/portfolio"))
    ).toEqual([])
    expect(endingOf(missing)).toBeNull()
  })
})

describe("many days of the paper bot at once", () => {
  /** One contract that closes at noon of the day `ago` days before. */
  const trade = (ago: number) => {
    const market = list(NOON - ago * DAY)
    exchange.floor.settle(market.ticker, "yes")
    return market
  }
  const bought = async (markets: MarketSpec[]) => {
    await saveBotHistory(db, ME, {
      run: run({ id: "m1", mode: "paper", startedTs: NOON - 3 * DAY }),
      orders: [],
      fills: markets.map(({ ticker, openTs }, index) => ({
        ...{ id: `f${index}`, orderId: `p${index}`, clientId: `m1-${index}` },
        ...{ ticker, book: "bid", price: 4_000, qty: 100, maker: false },
        ...{ fee: 0, ts: openTs + MINUTE },
      })),
    })
    for (const market of markets) await note(market)
  }

  it("are kept one by one, and the next run goes on where the time ran out", async () => {
    await bought([trade(2), trade(1), trade(0)])
    now = AFTER
    // Room for one day: the first is always tried.
    const cut = await books({ deadline: now + MINUTE })
    expect(cut.did.paper).toMatchObject({ state: "behind" })
    expect(cut.did.paper?.days).toHaveLength(1)
    expect(cut.left).toMatch(/left to compare/)
    expect(cut.failed).toBeUndefined()
    const rest = await books()
    expect(rest.did.paper).toMatchObject({ state: "compared", differ: [] })
    expect(rest.did.paper?.days.at(-1)).toBe(TODAY)
    expect((await books()).did.paper?.state).toBe("up_to_date")
  })

  it("wait for the job that reads Kalshi in bulk, and leave Kalshi alone when it does not end", async () => {
    await bought([trade(0)])
    now = AFTER
    const lease = await takeLease(store, KALSHI_LEASE, now, now + HOUR)
    const report = await books()
    expect(report.did.paper?.state).toBe("busy")
    expect(report.left).toMatch(/next run tries again/)
    expect(report.failed).toBeUndefined()
    expect(
      exchange.requests.filter(({ call }) => call.includes("/markets"))
    ).toEqual([])
    await lease?.release()
    // A day later that is a failure, so that the health check hears of it.
    now = AFTER + DAY
    const other = await takeLease(store, KALSHI_LEASE, now, now + HOUR)
    expect((await books()).failed).toMatch(/still waits for its turn\.$/)
    await other?.release()
    expect((await books()).did.paper?.days).toContain(TODAY)
    // It gave the lease back.
    expect(await takeLease(store, KALSHI_LEASE, now, now + 1)).not.toBeNull()
  })
})

describe("the account that the web app reads", () => {
  const key = () => ({ credentials: exchange.credentials })

  it("is the main one, or the subaccount that the bot trades in", () => {
    expect(openAccount(key(), {})).toMatchObject({ subaccount: 0 })
    expect(
      openAccount(key(), { KALSHI_TRADE_SUBACCOUNT: " 3 " })
    ).toMatchObject({ subaccount: 3 })
  })

  it("is nothing but a sentence without a key or with a wrong number", () => {
    expect(openAccount({ credentials: null }, {})).toEqual({
      problem: expect.stringContaining("KALSHI_PRIVATE_KEY") as string,
    })
    for (const wrong of ["64", "-1", "1.5", "two"])
      expect(openAccount(key(), { KALSHI_TRADE_SUBACCOUNT: wrong })).toEqual({
        problem: expect.stringContaining(`is "${wrong}"`) as string,
      })
  })
})

describe("without a store or a database", () => {
  it("nothing is compared, and the report says why", async () => {
    const report = await books({ openDb: () => Promise.resolve(null) })
    expect(report).toMatchObject({
      job: "books",
      missing: ["database"],
      left: "There is no database, so there are no books to compare.",
    })
    expect(report.failed).toBeUndefined()
    store = { ...blobLike(), kind: "memory" }
    expect((await books()).missing).toEqual(["file_storage"])
  })
})

describe("what the health check says", () => {
  const check = (over: Partial<BooksCheck>): BooksCheck => ({
    days: [],
    cash: null,
    problem: null,
    ...over,
  })
  const bad = (day: string): BooksCheck["days"][number] => ({
    day,
    comparedTs: AFTER,
    orders: 1,
    markets: 0,
    waiting: 0,
    totals: null,
    differences: [
      { kind: "fee", ticker: "M", orderId: "o", booked: 0, kalshi: 12_345_678 },
    ],
    more: 0,
  })

  it("names the bot and the days of the last few days, and no amount", () => {
    const checks = {
      real: check({
        days: [bad("2026-12-20"), bad(TODAY), { ...bad("2027-01-04") }],
        cash: { ts: AFTER, booked: 0, kalshi: 12_345_678 },
      }),
      paper: check({ days: [bad(TODAY)] }),
    }
    const said = booksProblems(checks, AFTER)
    expect(said).toHaveLength(3)
    expect(said[0]).toContain(`bot with real money`)
    expect(said[0]).toContain(`on 2027-01-04, ${TODAY}.`)
    expect(said[1]).toContain("The cash of the bot with real money")
    expect(said[2]).toContain("The results that the paper bot went by")
    expect(said.join(" ")).not.toMatch(/12\.34|12345/)
  })

  it("is nothing while both sides agree, and once the days are long over", () => {
    const good = check({
      days: [{ ...bad(TODAY), differences: [] }],
      cash: { ts: AFTER, booked: 9_999, kalshi: 0 },
    })
    expect(booksProblems({ real: good, paper: null }, AFTER)).toEqual([])
    const old = check({
      days: [bad(TODAY)],
      cash: { ts: AFTER, booked: DOLLAR, kalshi: 0 },
    })
    expect(booksProblems({ real: null, paper: old }, AFTER + 5 * DAY)).toEqual(
      []
    )
  })
})
