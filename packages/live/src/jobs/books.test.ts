import type { BotStatus, Fill, MarketSpec } from "@ktrader/core"
import { CONTRACT, DOLLAR, endingOf, PAYOUT_MS } from "@ktrader/core"
import type {
  BooksCheck,
  BooksDifference,
  DifferenceKind,
} from "@ktrader/core/records/books-check"
import type { Db, DocumentStore, Viewer } from "@ktrader/db"
import { saveBotHistory } from "@ktrader/db"
import { readBooksCheck } from "@ktrader/db/books-check"
import { notePayouts } from "@ktrader/db/payouts"
import { writeBotStatus } from "@ktrader/db/bot"
import { ensureSchema } from "@ktrader/db/client"
import { outcomes, predictions } from "@ktrader/db/schema"
import { NO_SIGNALS } from "@ktrader/db"
import type { BotSaved } from "@ktrader/db/bot-state"
import { openAccount as openBooks } from "@ktrader/core/risk/account"
import { openTestDatabase, startOver } from "@ktrader/db/testing/database"
import type { TestDatabase } from "@ktrader/db/testing/database"
import { followed, outcome, run } from "@ktrader/db/testing/samples"
import { createBudget } from "@ktrader/kalshi/budget"
import { BITCOIN_15M, UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import type { UpDownSeries } from "@ktrader/kalshi/coins"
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
import { runBooks } from "./books"
import { openAccount } from "./books-account"
import type { BooksRequest } from "./books-days"
import { booksNews } from "./books-news"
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
  meanwhile = null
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

/** What happens while the job waits, for a test that says so. */
let meanwhile: (() => Promise<void>) | null = null
/** A clock on which waiting takes no time. */
const clock: Clock = {
  now: () => now,
  every: () => () => undefined,
  after(ms, work) {
    now += ms
    void (meanwhile?.() ?? Promise.resolve()).then(work)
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
function list(openTs = NOON, of: UpDownSeries = BITCOIN_15M): MarketSpec {
  const market = windowSpec(openTs, {}, of)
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
async function saveFills(
  fills: Fill[],
  mode: "live" | "paper" = "live",
  curve: readonly { ts: number; pnl: number }[] = []
): Promise<void> {
  await saveBotHistory(db, ME, {
    run: run({ id: "m1", mode, startedTs: NOON - HOUR }),
    fills,
    equity: curve.map((point) => ({ ...point, runId: "m1" })),
  })
  // The web app makes predictions about Bitcoin's contracts, and follows the results of those alone.
  const own = fills.filter(({ ticker }) =>
    ticker.startsWith(BITCOIN_15M.series)
  )
  if (own.length > 0)
    await db
      .insert(predictions)
      .values(own.map(({ ticker, ts }) => followed(ticker, ts)))
      .onConflictDoNothing()
}

/** What the bot writes down once a minute, from noon until `until`: what it had made by the last of these steps. */
const madeBy = (
  steps: readonly (readonly [ts: number, pnl: number])[],
  until = NOON + 15 * HOUR
) =>
  Array.from({ length: (until - NOON) / MINUTE }, (_, index) => {
    const ts = NOON + index * MINUTE
    return { ts, pnl: steps.findLast(([at]) => at <= ts)?.[1] ?? 0 }
  })

/** A contract on another coin than Bitcoin, as a bot trades them too. */
const ELSEWHERE = UPDOWN_SERIES.find(
  ({ coin, minutes }) => coin.id === "ETH" && minutes === 15
)
/** 10 contracts for $4 that end in yes pay $10. */
const GAIN = 6 * DOLLAR

/** Kalshi settles the market, and the minute job writes the result down. */
async function settle(market: MarketSpec, isNoted = true): Promise<void> {
  now = market.closeTs + 10_000
  exchange.floor.settle(market.ticker, "yes")
  if (isNoted) await note(market)
}
const note = (
  { ticker, closeTs }: MarketSpec,
  /** When ktrader learned the result. */
  settledTs = closeTs + MINUTE
) =>
  db.insert(outcomes).values({
    ...outcome({ ticker, closeTs, settledTs }),
    recordedTs: settledTs,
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
    const fee = order.fees.taker
    await saveFills(
      [fillOf(order)],
      "live",
      madeBy([
        [now, -fee],
        [market.closeTs + MINUTE, GAIN - fee],
      ])
    )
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
        runs: 1,
        unfollowed: 0,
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

  it("have a payout that Kalshi never paid on a market that ended in between", async () => {
    const market = list()
    now += MINUTE
    await saveFills([fillOf(buy(market, "m1-A-1"))])
    now = market.closeTs + 10_000
    exchange.floor.settle(market.ticker, 2_500)
    await notePayouts(store, [
      {
        ...{ ticker: market.ticker, closeTs: market.closeTs, payout: 2_500 },
        ...{ eventTicker: "TEST", seriesTicker: "TESTS", settledTs: now },
      },
    ])
    exchange.floor.settlements.length = 0
    now = AFTER
    await books()
    expect(await differences()).toEqual([
      {
        kind: "payout",
        ticker: market.ticker,
        orderId: null,
        booked: 2.5 * DOLLAR,
        kalshi: null,
      },
    ])
  })

  it("agree on the day of a close whose result ktrader learned two days later, and on the day it did", async () => {
    const market = list()
    now += MINUTE
    await saveFills([fillOf(buy(market, "m1-A-1"))])
    await settle(market, false)
    now = AFTER
    await books()
    expect(await differences()).toMatchObject([{ kind: "payout" }])
    now = AFTER + 2 * DAY
    await note(market, now - 4 * HOUR)
    await books()
    now = AFTER + 3 * DAY
    await books()
    const { days = [] } = (await readBooksCheck(store, REAL)) ?? {}
    expect(days).toHaveLength(4)
    expect(days.filter((one) => one.differences.length > 0)).toEqual([])
  })

  describe("on a contract whose result the journal does not follow", () => {
    /** The bot buys one, Kalshi settles it, and the bot books this profit for it. */
    async function trade(gain: number): Promise<MarketSpec> {
      const market = list(NOON, ELSEWHERE)
      now += MINUTE
      const order = buy(market, "m1-A-1")
      const fee = order.fees.taker
      await saveFills(
        [fillOf(order)],
        "live",
        madeBy([
          [now, -fee],
          [market.closeTs + MINUTE, gain - fee],
        ])
      )
      await settle(market, false)
      now = AFTER
      return market
    }

    it("agree by the profit of the run, and are done with after one look", async () => {
      await trade(GAIN)
      expect((await books()).did.real?.differ).toEqual([])
      expect((await readBooksCheck(store, REAL))?.days).toMatchObject([
        { orders: 1, markets: 0, runs: 1, unfollowed: 1, waiting: 0 },
      ])
      now += HOUR
      expect((await books()).did.real?.state).toBe("up_to_date")
    })

    it("differ when the bot went by another result", async () => {
      const market = await trade(-4 * DOLLAR)
      await books()
      const [found] = await differences()
      expect(await differences()).toHaveLength(1)
      expect(found).toMatchObject({
        ...{ kind: "profit", runId: "m1", ticker: market.ticker },
      })
      expect((found?.kalshi ?? 0) - (found?.booked ?? 0)).toBe(10 * DOLLAR)
    })
  })

  it("miss no payout where a person had sold what the bot held", async () => {
    const market = list()
    now += MINUTE
    const order = buy(market, "m1-A-1")
    const fee = order.fees.taker
    await saveFills(
      [fillOf(order)],
      "live",
      madeBy([
        [now, -fee],
        [market.closeTs + MINUTE, GAIN - fee],
      ])
    )
    exchange.floor.place({
      ...{ clientId: "by hand", ticker: market.ticker, subaccount: SUBACCOUNT },
      ...{ book: "ask", price: 3_900, qty: 10 * CONTRACT, tif: "ioc" },
      ...{ postOnly: false, reduceOnly: false, expiresTs: null, groupId: null },
    })
    // Nothing was left to pay for, and the bot goes by the result all the same.
    await settle(market)
    for (const rows of [exchange.floor.settlements, []]) {
      exchange.floor.settlements.splice(0, Infinity, ...rows)
      store = blobLike()
      now = AFTER
      await books()
      expect((await readBooksCheck(store, REAL))?.days).toMatchObject([
        { markets: 1, runs: 1, waiting: 0, differences: [] },
      ])
    }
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

  describe("right after a result that Kalshi has not paid yet", () => {
    /** The bot booked $10 two minutes before this look, and lives on. */
    async function booked(): Promise<void> {
      await saveFills([])
      now = AFTER
      await writeBotStatus(
        store,
        REAL,
        status({ cash: 110 * DOLLAR, heartbeatTs: now + 20 * MINUTE })
      )
      const state: BotSaved = {
        ...{ version: 1, mode: "live", shelved: {}, run: null, ledger: {} },
        ...{ booked: {}, fills: {}, rules: {}, markets: {}, results: {} },
        lease: { holder: "s", startedTs: now, endsTs: null, leaseUntil: now },
        account: {
          ...openBooks(110 * DOLLAR),
          settled: { M: { ts: now - 2 * MINUTE, qty: 1_000, cost: 0 } },
        },
        signals: { head: NO_SIGNALS, outbox: [], watching: [], refused: {} },
        unsaved: { orders: [], fills: [] },
      }
      await store.write("bot/owner/real/state.json", JSON.stringify(state))
    }

    it("is no difference when the money comes within the time Kalshi may take", async () => {
      await booked()
      const looks: number[] = []
      meanwhile = async () => {
        looks.push(now)
        if (now >= AFTER + 2.5 * MINUTE)
          await writeBotStatus(
            store,
            REAL,
            status({ cash: 100 * DOLLAR, heartbeatTs: now + 20 * MINUTE })
          )
      }
      await books()
      expect(looks.length).toBeGreaterThan(2)
      expect(await cash()).toMatchObject({ booked: 100 * DOLLAR })
    })

    it("is a difference when it does not", async () => {
      await booked()
      await books()
      const found = await cash()
      expect(found).toMatchObject({
        ...{ booked: 110 * DOLLAR, kalshi: 100 * DOLLAR },
        offSince: found?.ts,
      })
      expect((found?.ts ?? 0) - (AFTER - 2 * MINUTE)).toBeGreaterThan(PAYOUT_MS)
      // An hour later it is still the same one.
      const { ts = 0 } = found ?? {}
      now += HOUR
      await writeBotStatus(
        store,
        REAL,
        status({ cash: 110 * DOLLAR, heartbeatTs: now + 20 * MINUTE })
      )
      await books()
      expect(await cash()).toMatchObject({ offSince: ts })
      expect((await cash())?.ts).toBeGreaterThan(ts)
    })
  })

  it("is left open while the bot holds something and goes by its own sum", async () => {
    await saveFills([])
    now = AFTER
    const { ticker } = list()
    const holding = status({
      ...{ cash: 90 * DOLLAR, heartbeatTs: now + 20 * MINUTE },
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

describe("what the paper bot traded", () => {
  const paper = () => readBooksCheck(store, ME)
  const onPaper = (
    { ticker, openTs }: MarketSpec,
    id: string,
    contracts = 1
  ): Fill => ({
    ...{ id, orderId: `p${id}`, clientId: `m1-${id}`, ticker, book: "bid" },
    ...{ price: 4_000, qty: contracts * CONTRACT, maker: false, fee: 0 },
    ts: openTs + MINUTE,
  })
  /** It bought 10 of these for $4 at noon and booked this profit after the close. */
  const trade = (market: MarketSpec, gain: number, bookedTs = NOON + HOUR) =>
    saveFills(
      [onPaper(market, "1", 10)],
      "paper",
      madeBy([[bookedTs, gain]], NOON + 3 * DAY)
    )

  it("has the results in ktrader's journal compared with Kalshi's, and never the account", async () => {
    const [same, other, missing, open] = [0, 15, 30, 45].map((minutes) =>
      list(NOON + minutes * MINUTE)
    )
    if (!same || !other || !missing || !open) throw new Error("no markets")
    await saveFills(
      [same, other, missing, open].map((one, index) =>
        onPaper(one, index.toString())
      ),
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

  it("is no difference for a contract on another coin, whose result nobody writes down", async () => {
    const market = list(NOON, ELSEWHERE)
    await trade(market, GAIN)
    exchange.floor.settle(market.ticker, "yes")
    now = AFTER
    expect((await books()).did.paper).toMatchObject({ differ: [] })
    expect((await paper())?.days).toMatchObject([
      { markets: 0, unfollowed: 1, runs: 1, waiting: 0, differences: [] },
    ])
    // One look is enough, and Kalshi is not asked about it every hour from now on.
    now += HOUR
    expect((await books()).did.paper?.state).toBe("up_to_date")
  })

  it("shows a result that the bot itself had wrong or never got, also with the right one in the journal", async () => {
    for (const gain of [-4 * DOLLAR, 0]) {
      await startOver(test)
      store = blobLike()
      now = NOON
      const market = list()
      await trade(market, gain)
      await note(market)
      exchange.floor.settle(market.ticker, "yes")
      now = AFTER
      await books()
      expect((await paper())?.days.at(-1)?.differences).toEqual([
        {
          ...{ kind: "profit", ticker: market.ticker, orderId: null },
          ...{ runId: "m1", booked: gain, kalshi: GAIN },
        },
      ])
    }
  })

  it("is compared again, so a result that the bot booked a day later ends the difference", async () => {
    const market = list()
    await trade(market, GAIN, NOON + DAY)
    await note(market)
    exchange.floor.settle(market.ticker, "yes")
    now = AFTER
    expect((await books()).did.paper?.differ).toEqual([TODAY])
    now += DAY
    expect((await books()).did.paper?.differ).toEqual([])
    const { days = [] } = (await paper()) ?? {}
    expect(days).toHaveLength(2)
    expect(days.flatMap(({ differences }) => differences)).toEqual([])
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

describe("what the owner hears", () => {
  const check = (over: Partial<BooksCheck>): BooksCheck => ({
    days: [],
    cash: null,
    problem: null,
    ...over,
  })
  const bad = (
    day: string,
    comparedTs = AFTER,
    kind: DifferenceKind = "fee"
  ): BooksCheck["days"][number] => ({
    ...{ day, comparedTs, orders: 1, markets: 0, runs: 0, unfollowed: 0 },
    ...{ waiting: 0, totals: null, more: 0 },
    differences: [
      { kind, ticker: "M", orderId: "o", booked: 0, kalshi: 12_345_678 },
    ],
  })
  const cash = { ts: AFTER, booked: 0, kalshi: 12_345_678 }

  it("is one thing for each bot and day, by a name that stays, and no amount", () => {
    const news = booksNews(
      {
        real: check({
          days: [bad("2027-01-04"), bad(TODAY)],
          cash: { ...cash, offSince: AFTER - DAY },
        }),
        paper: check({ days: [bad(TODAY, AFTER, "profit")] }),
      },
      AFTER
    )
    expect(news.map(({ id }) => id)).toEqual([
      "books-real-2027-01-04",
      `books-real-${TODAY}`,
      `books-real-cash-${AFTER - DAY}`,
      `books-paper-${TODAY}`,
    ])
    expect(news[1]?.title).toBe(
      "the books of the bot with real money differ from Kalshi's"
    )
    expect(news[1]?.text).toContain(`on ${TODAY}`)
    expect(news[1]?.text).toContain("the fees")
    expect(news[2]?.title).toContain("the cash of the bot with real money")
    expect(news[3]?.text).toContain("the profit that the bot booked")
    expect(JSON.stringify(news)).not.toMatch(/12\.34|12345/)
    // The server writes the id into a file name.
    for (const { id } of news) expect(id).toMatch(/^[\w.-]+$/)
  })

  it("is nothing while both sides agree, and once nobody has looked for days", () => {
    const good = check({
      days: [{ ...bad(TODAY), differences: [] }],
      cash: { ts: AFTER, booked: 9_999, kalshi: 0 },
    })
    expect(booksNews({ real: good, paper: null }, AFTER)).toEqual([])
    const old = check({ days: [bad(TODAY)], cash })
    const later = (days: number) =>
      booksNews({ real: null, paper: old }, AFTER + days * DAY)
    expect(later(3)).toHaveLength(2)
    expect(later(5)).toEqual([])
  })

  it("is also a day that was compared for the first time long after it ended", () => {
    const found = check({ days: [bad("2026-12-30", AFTER)] })
    expect(booksNews({ real: found, paper: null }, AFTER)).toHaveLength(1)
  })
})
