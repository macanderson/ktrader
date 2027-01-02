/**
 * The books job against the stand-in exchange and a real database.
 *
 * Its parts, in this order: the tools (`books` runs the job, `list`, `buy`, `settle` and
 * `note` make a market with its trade and its result, `saveFills` and `madeBy` what the bot
 * wrote down), then the books of the bots with real money, also in several accounts, the cash
 * of one, while it comes from another exchange, of several that share the account, and of those
 * that do not, the paper bot, many days at once, the account that is read,
 * and what happens without a store or a database.
 * What the owner hears of it: `books-news.test.ts`. The math: `core/src/records`.
 */
import type { BotStatus, Fill, MarketSpec } from "@ktrader/core"
import { CONTRACT, DOLLAR, endingOf, PAYOUT_MS } from "@ktrader/core"
import type { BotStatusDetails } from "@ktrader/core/bot"
import { addBot } from "@ktrader/core/bots/list"
import { cashOnBothSides, isCashOff } from "@ktrader/core/records/books-check"
import type { BooksDifference } from "@ktrader/core/records/books-check"
import { openAccount as openBooks } from "@ktrader/core/risk/account"
import type { Db, DocumentStore, Viewer } from "@ktrader/db"
import { changeBotList, NO_SIGNALS, saveBotHistory } from "@ktrader/db"
import { readBooksCheck } from "@ktrader/db/books-check"
import { writeBotStatus } from "@ktrader/db/bot"
import type { BotSaved } from "@ktrader/db/bot-state"
import { ensureSchema } from "@ktrader/db/client"
import { notePayouts } from "@ktrader/db/payouts"
import { outcomes, predictions } from "@ktrader/db/schema"
import { openTestDatabase, startOver } from "@ktrader/db/testing/database"
import type { TestDatabase } from "@ktrader/db/testing/database"
import { followed, outcome, RULE, run } from "@ktrader/db/testing/samples"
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
  vi,
} from "vitest"

import type { Clock } from "../clock"
import { runBooks } from "./books"
import { openAccount } from "./books-account"
import type { BooksRequest } from "./books-days"
import { countAnswers, noAnswers } from "./kalshi"
import { KALSHI_LEASE, takeLease } from "./lease"
import { blobLike } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** The day of the trades in New York. `NOON` is its middle. */
const TODAY = "2027-01-05"
/** 18 minutes past three in the morning after it: the first run that compares it. */
const AFTER = NOON + 15 * HOUR + 18 * MINUTE
const SUBACCOUNT = 3
/** The one that the second bot trades in where a test says so. */
const OTHER_SUBACCOUNT = 5
const ME: Viewer = { userId: "owner", role: "owner" }
const REAL = { ...ME, side: "real" } as const
/** A second bot with real money. It is on the list once `addEther` has run, with 40% of the capital. */
const ETHER = { ...REAL, botId: "b00001" } as const
const SOLANA = { ...REAL, botId: "b00002" } as const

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
  contracts = 10,
  subaccount = SUBACCOUNT,
  side: "yes" | "no" = "yes"
): MockOrder =>
  exchange.floor.place({
    ...{ clientId, ticker, subaccount, qty: contracts * CONTRACT },
    ...(side === "yes"
      ? { book: "bid", price: 4_000 }
      : { book: "ask", price: 3_900 }),
    ...{ tif: "ioc", postOnly: false },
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
const quarterHourOf = (coinId: string): UpDownSeries => {
  const found = UPDOWN_SERIES.find(
    ({ coin, minutes }) => coin.id === coinId && minutes === 15
  )
  if (!found) throw new Error(`There is no such series of ${coinId}.`)
  return found
}
const ELSEWHERE = quarterHourOf("ETH")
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

/** What a bot saved of itself: no trade so far. */
const saved = (over: Partial<BotSaved> = {}): BotSaved => ({
  ...{ version: 1, mode: "live", shelved: {}, run: null, ledger: {} },
  ...{ booked: {}, fills: {}, rules: {}, markets: {}, results: {} },
  lease: { holder: "s", startedTs: now, endsTs: null, leaseUntil: now },
  account: openBooks(100 * DOLLAR),
  signals: { head: NO_SIGNALS, outbox: [], watching: [], refused: {} },
  unsaved: { orders: [], fills: [] },
  ...over,
})
const saveState = (state: BotSaved) =>
  store.write("bot/owner/real/state.json", JSON.stringify(state))

const addEther = () =>
  changeBotList(store, ME, (bots) =>
    addBot(bots, {
      ...{ id: ETHER.botId, name: "Ether", side: "real", share: 4_000 },
      ...{ series: ELSEWHERE.series, version: null, createdTs: NOON },
    })
  )

/** What a bot says of the account at Kalshi that it trades in. */
const inAccount = (used: number): Pick<BotStatusDetails, "accounts"> => ({
  accounts: { used, usable: null, isBound: false },
})

/** A person sells 10 contracts in the subaccount of the bots. */
const sellByHand = ({ ticker }: MarketSpec, subaccount = SUBACCOUNT) =>
  exchange.floor.place({
    ...{ clientId: "by hand", ticker, subaccount, book: "ask" },
    ...{ price: 3_900, qty: 10 * CONTRACT, tif: "ioc", postOnly: false },
    ...{ reduceOnly: false, expiresTs: null, groupId: null },
  })

const differences = async (): Promise<BooksDifference[]> =>
  (await readBooksCheck(store, REAL))?.days.at(-1)?.differences ?? []

describe("the books of the bots with real money", () => {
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

  it.each([
    { bot: "the old bot", owner: REAL },
    { bot: "another one", owner: ETHER },
  ])(
    "lack the fills of a run of $bot that the database has not heard of yet",
    async ({ owner }) => {
      await saveFills([])
      await addEther()
      const market = list()
      now += MINUTE
      const { orderId } = buy(market, "m2-A-1")
      now = AFTER
      await writeBotStatus(store, owner, status({ runId: "m2" }))
      await books()
      expect(await differences()).toMatchObject([
        { kind: "contracts", orderId },
      ])
    }
  )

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

  // The day of the close is compared again for three days. After that nobody looks at it.
  it.each([
    { late: 2, differ: [] },
    { late: 5, differ: [TODAY] },
  ])(
    "have no payout on the day on which ktrader learned a result $late days late",
    async ({ late, differ }) => {
      const market = list()
      now += MINUTE
      await saveFills([fillOf(buy(market, "m1-A-1"))])
      await settle(market, false)
      for (let days = 0; days <= late + 1; days++) {
        now = AFTER + days * DAY
        // In the evening before, so on the day that is compared now for the first time.
        if (days === late) await note(market, now - 4 * HOUR)
        await books()
        if (days === 0)
          expect(await differences()).toMatchObject([{ kind: "payout" }])
      }
      const { days = [] } = (await readBooksCheck(store, REAL)) ?? {}
      expect(days).toHaveLength(late + 2)
      expect(
        days.filter((one) => one.differences.length > 0).map(({ day }) => day)
      ).toEqual(differ)
    }
  )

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
    sellByHand(market)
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

  it("miss no payout there either when the bot had bought days before, also when Kalshi has archived that", async () => {
    // Bought on the 5th, sold by hand on the 6th, and it ends on the 8th.
    const market = { ...list(), closeTs: NOON + 3 * DAY }
    exchange.floor.addMarket(market)
    exchange.floor.setBook(market.ticker, {
      ask: [[4_000, 100 * CONTRACT]],
      bid: [[3_900, 100 * CONTRACT]],
    })
    now += MINUTE
    await saveFills([fillOf(buy(market, "m1-A-1"))])
    now = AFTER
    await books()
    now = NOON + DAY
    sellByHand(market)
    for (const days of [1, 2]) {
      now = AFTER + days * DAY
      await books()
    }
    await settle(market)
    exchange.floor.settlements.length = 0
    exchange.archivedBefore = NOON + 2 * DAY
    now = AFTER + 3 * DAY
    await books()
    expect((await readBooksCheck(store, REAL))?.days.at(-1)).toMatchObject({
      ...{ day: "2027-01-08", markets: 1, waiting: 0, differences: [] },
    })
  })

  describe("while another job reads Kalshi in bulk", () => {
    /** The bot buys, and Kalshi settles nothing. Only the result can say why. */
    async function tradeUnpaid(isSold: boolean): Promise<void> {
      const market = list()
      now += MINUTE
      await saveFills([fillOf(buy(market, "m1-A-1"))])
      if (isSold) sellByHand(market)
      await settle(market)
      exchange.floor.settlements.length = 0
      now = AFTER
    }
    const lookWhileBusy = async () => {
      const lease = await takeLease(store, KALSHI_LEASE, now, now + HOUR)
      const report = await books()
      await lease?.release()
      return report
    }
    const day = async () =>
      (await readBooksCheck(store, REAL))?.days.find((one) => one.day === TODAY)

    it("miss no payout that nobody could ask about, and wait for the next run", async () => {
      await tradeUnpaid(true)
      const report = await lookWhileBusy()
      expect(report.failed).toBeUndefined()
      expect(report.left).toMatch(/next run tries again/)
      expect(report.did.real).toEqual({
        ...{ state: "busy", days: [TODAY], differ: [] },
      })
      expect(await day()).toMatchObject({ waiting: 1, differences: [] })
      now = AFTER + HOUR
      expect((await books()).did.real?.state).toBe("compared")
      expect(await day()).toMatchObject({ waiting: 0, differences: [] })
    })

    it("come before a job that came later, once their next run is there", async () => {
      await tradeUnpaid(true)
      const reader = await takeLease(store, KALSHI_LEASE, now, now + HOUR)
      expect((await books()).did.real?.state).toBe("busy")
      now = AFTER + HOUR / 2
      const later = { name: "archive", forMs: HOUR }
      const ask = () => takeLease(store, KALSHI_LEASE, now, now + 1, later)
      expect(await ask()).toBeNull()
      await reader?.release()
      now = AFTER + HOUR
      expect((await books()).did.real?.state).toBe("compared")
    })

    it("keep a difference that was found before", async () => {
      await tradeUnpaid(false)
      await books()
      const before = await day()
      expect(before?.differences).toMatchObject([{ kind: "payout" }])
      now = AFTER + HOUR
      expect((await lookWhileBusy()).did.real?.state).toBe("busy")
      expect(await day()).toEqual(before)
    })

    it("fail once a day has waited for a day, and the cash is compared all the same", async () => {
      await tradeUnpaid(true)
      now = AFTER + DAY
      await writeBotStatus(
        store,
        REAL,
        // Alive also after the wait for the turn.
        status({ cash: 1, heartbeatTs: now + HOUR })
      )
      const { failed } = await lookWhileBusy()
      expect(failed).toBe(
        `The books with real money were not compared. Other jobs read Kalshi's past all the while, so ${TODAY} still waits for its turn.`
      )
      const check = await readBooksCheck(store, REAL)
      expect(check?.problem).toContain(TODAY)
      expect(check?.cash).toMatchObject({ booked: 1 })
      await books()
      expect((await readBooksCheck(store, REAL))?.problem).toBeNull()
    })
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
      "The books with real money were not compared. There is no key."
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

  const broken = () => books({ account: { problem: "There is no key." } })
  const savedDays = async () =>
    (await readBooksCheck(store, REAL))?.days.map(({ day }) => day)

  it("go on after an outage of more than a week from the newest day that was compared", async () => {
    await saveFills([])
    now = AFTER
    await books()
    expect(await savedDays()).toEqual([TODAY])
    // Traded on the second day with a fee that the bot books wrong.
    now = NOON + DAY
    const market = list(now)
    now += MINUTE
    await saveFills([fillOf(buy(market, "m1-A-1"), { fee: 0 })])
    await settle(market)
    for (let day = 1; day <= 10; day++) {
      now = AFTER + day * DAY
      expect((await broken()).failed).toContain("There is no key.")
    }
    expect((await books()).did.real?.differ).toEqual(["2027-01-06"])
    expect(await savedDays()).toEqual(
      [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map(
        (day) => `2027-01-${String(day).padStart(2, "0")}`
      )
    )
  })

  it("reach no more than 30 days back after an outage, however long it was", async () => {
    await saveFills([])
    now = AFTER
    await books()
    now = AFTER + 45 * DAY
    const { did } = await books()
    // The 45th day before this one is long gone from Kalshi's recent lists.
    expect(did.real?.days.at(0)).toBe("2027-01-21")
    expect(did.real?.days).toHaveLength(30)
  })

  it("leave what is older than the first run's week alone on the runs after it", async () => {
    await saveBotHistory(db, ME, {
      run: run({ id: "m1", mode: "live", startedTs: NOON - 40 * DAY }),
      fills: [],
      equity: [],
    })
    now = AFTER
    await books()
    const first = await savedDays()
    expect(first?.at(0)).toBe("2026-12-30")
    now += HOUR
    expect((await books()).did.real).toMatchObject({ days: [] })
    expect(await savedDays()).toEqual(first)
  })
})

describe("the books of bots with real money in several accounts at Kalshi", () => {
  /** One contract for each bot, and a bet of a person on the first one in the main account. */
  async function trade(): Promise<[bitcoin: MarketSpec, ether: MarketSpec]> {
    exchange.floor.openSubaccount(OTHER_SUBACCOUNT, 100 * DOLLAR)
    await addEther()
    const [bitcoin, ether] = [list(), list(NOON, ELSEWHERE)]
    now += MINUTE
    buy(bitcoin, "by hand", 20, 0)
    await saveFills([
      fillOf(buy(bitcoin, "m1-A-1")),
      fillOf(buy(ether, "m1-B-1", 10, OTHER_SUBACCOUNT)),
    ])
    await writeBotStatus(store, ETHER, {
      ...status({}),
      ...inAccount(OTHER_SUBACCOUNT),
    })
    await settle(bitcoin)
    exchange.floor.settle(ether.ticker, "yes")
    await note(ether)
    now = AFTER
    return [bitcoin, ether]
  }

  it("agree when each trade is in the account of its bot, whatever a person has in another", async () => {
    await trade()
    expect((await books()).failed).toBeUndefined()
    expect((await readBooksCheck(store, REAL))?.days).toMatchObject([
      { orders: 2, markets: 2, waiting: 0, differences: [] },
    ])
  })

  it("miss the payout of a bot also where a person was paid for the same contract in another", async () => {
    const [bitcoin] = await trade()
    const { settlements } = exchange.floor
    settlements.splice(
      settlements.findIndex(
        ({ ticker, subaccount }) =>
          ticker === bitcoin.ticker && subaccount === SUBACCOUNT
      ),
      1
    )
    await books()
    expect(await differences()).toEqual([
      {
        ...{ kind: "payout", ticker: bitcoin.ticker, orderId: null },
        ...{ booked: 10 * DOLLAR, kalshi: null },
      },
    ])
  })

  describe("that hold the same contract", () => {
    /** Both bots buy it, 10 contracts each, and it ends in yes `days` later. The first one buys YES. */
    async function tradeBoth(
      days = 0,
      second: "yes" | "no" = "yes"
    ): Promise<MarketSpec> {
      exchange.floor.openSubaccount(OTHER_SUBACCOUNT, 100 * DOLLAR)
      await addEther()
      const listed = list()
      const market = { ...listed, closeTs: listed.closeTs + days * DAY }
      exchange.floor.addMarket(market)
      exchange.floor.setBook(market.ticker, {
        ask: [[4_000, 100 * CONTRACT]],
        bid: [[3_900, 100 * CONTRACT]],
      })
      now += MINUTE
      await saveFills([
        fillOf(buy(market, "m1-A-1")),
        fillOf(buy(market, "m1-B-1", 10, OTHER_SUBACCOUNT, second)),
      ])
      return market
    }
    async function end(market: MarketSpec, days = 0): Promise<void> {
      // Every night is compared, so the last one reads no fill of the first day by itself.
      for (let day = 0; day < days; day++) {
        now = AFTER + day * DAY
        await books()
      }
      await settle(market)
      now = AFTER + days * DAY
    }
    const paidIn = (subaccount: number) =>
      exchange.floor.settlements.findIndex(
        (one) => one.subaccount === subaccount
      )
    const last = async () => (await readBooksCheck(store, REAL))?.days.at(-1)

    it.each([
      ["bought today", 0],
      ["bought days before", 3],
    ])("miss what one account was not paid, when they %s", async (_, days) => {
      const market = await tradeBoth(days)
      await end(market, days)
      const { settlements } = exchange.floor
      const [row] = settlements.splice(paidIn(OTHER_SUBACCOUNT), 1)
      if (!row) throw new Error("Kalshi settled nothing.")
      const missing = {
        ...{ kind: "payout", ticker: market.ticker, orderId: null },
        ...{ booked: 20 * DOLLAR, kalshi: 10 * DOLLAR },
      }
      await books()
      expect(await differences()).toEqual([missing])
      // The same when Kalshi settled it there and paid nothing.
      settlements.push({ ...row, paid: 0 })
      now += HOUR
      await books()
      expect(await differences()).toEqual([missing])
      // And once it is paid, all is right.
      settlements.splice(-1, 1, row)
      now += HOUR
      await books()
      expect(await last()).toMatchObject({
        ...{ markets: 1, waiting: 0, differences: [] },
      })
    })

    it.each([
      ["bought today", 0],
      ["bought days before", 3],
    ])(
      "miss what one account was not paid when the other one holds as much of the other side, %s",
      async (_, days) => {
        const market = await tradeBoth(days, "no")
        await end(market, days)
        const { settlements } = exchange.floor
        const at = paidIn(SUBACCOUNT)
        const row = settlements[at]
        if (!row) throw new Error("Kalshi settled nothing.")
        settlements[at] = { ...row, paid: 0 }
        await books()
        expect(await differences()).toEqual([
          {
            ...{ kind: "payout", ticker: market.ticker, orderId: null },
            ...{ booked: 10 * DOLLAR, kalshi: 0 },
          },
        ])
        settlements[at] = row
        now += HOUR
        await books()
        expect(await last()).toMatchObject({
          ...{ markets: 1, waiting: 0, differences: [] },
          totals: {
            booked: { payouts: 10 * DOLLAR },
            kalshi: { payouts: 10 * DOLLAR },
          },
        })
      }
    )

    it("miss nothing in the account where a person had sold it", async () => {
      const market = await tradeBoth()
      sellByHand(market, OTHER_SUBACCOUNT)
      await end(market)
      exchange.floor.settlements.splice(
        0,
        Infinity,
        ...exchange.floor.settlements.filter(
          ({ subaccount }) => subaccount === SUBACCOUNT
        )
      )
      expect(exchange.floor.settlements).toHaveLength(1)
      await books()
      expect(await last()).toMatchObject({
        ...{ markets: 1, waiting: 0, differences: [] },
      })
    })
  })

  it("are not called wrong by a key that sees one account alone", async () => {
    await trade()
    exchange.lockedTo = SUBACCOUNT
    expect((await books()).failed).toMatch(
      /It sees only subaccount 3 at Kalshi\. Set KALSHI_API_KEY_ID/
    )
    expect((await readBooksCheck(store, REAL))?.days ?? []).toEqual([])
  })

  it("agree by such a key when all bots trade in its account", async () => {
    const market = list()
    now += MINUTE
    await saveFills([fillOf(buy(market, "m1-A-1"))])
    await settle(market)
    exchange.lockedTo = SUBACCOUNT
    now = AFTER
    expect((await books()).failed).toBeUndefined()
    expect(await differences()).toEqual([])
  })
})

describe("the cash of a bot with real money", () => {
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
      elsewhere: 0,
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

  describe("whose status is always some seconds old", () => {
    /** The bot writes one every 30 seconds. At each look the newest is 15 seconds old. */
    const say = (cash: number) =>
      writeBotStatus(
        store,
        REAL,
        status({ cash, heartbeatTs: now - 15 * SECOND })
      )
    beforeEach(async () => {
      await saveFills([])
      now = AFTER
    })

    it("is no difference while the bot cannot know yet what Kalshi says", async () => {
      await say(95 * DOLLAR)
      let looks = 1
      meanwhile = async () => {
        looks += 1
        // Money arrives right before the second look. The bot reads its cash only after the status that the third one finds.
        if (looks === 2) exchange.floor.openSubaccount(SUBACCOUNT, 110 * DOLLAR)
        await say((looks < 4 ? 100 : 110) * DOLLAR)
      }
      await books()
      expect(looks).toBe(4)
      const found = await cash()
      expect(found).toMatchObject({
        ...{ booked: 110 * DOLLAR, kalshi: 110 * DOLLAR },
      })
      expect(found?.offSince).toBeUndefined()
    })

    it("is one when the bot had the time and says another number all the same", async () => {
      await say(95 * DOLLAR)
      meanwhile = () => say(95 * DOLLAR)
      await books()
      expect(await cash()).toMatchObject({
        ...{ booked: 95 * DOLLAR, kalshi: 100 * DOLLAR },
        offSince: AFTER + 80 * SECOND,
      })
    })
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
      const settled = { M: { ts: now - 2 * MINUTE, qty: 1_000, cost: 0 } }
      const account = { ...openBooks(110 * DOLLAR), settled }
      await saveState(saved({ account }))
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

describe("the cash of a bot while Kalshi keeps some of it on another exchange", () => {
  const cash = async () => (await readBooksCheck(store, REAL))?.cash
  const MOVE = { clientId: "6b747264-1", from: 0, to: 2, amount: 95 * DOLLAR }
  const say = (cash: number) =>
    writeBotStatus(store, REAL, {
      ...status({ cash, heartbeatTs: now + 20 * MINUTE }),
      ...inAccount(0),
    })
  /** What the bot has noted of the move that it asked for. */
  const noteMove = (open: object | null) => {
    const cashMoves = { open, seen: null, left: [] }
    return saveState({ ...saved(), ...{ cashMoves } })
  }
  beforeEach(async () => {
    await saveFills([])
    now = AFTER
    // Kalshi lets a bot move cash in the main account only.
    exchange.floor.open(5 * DOLLAR, 95 * DOLLAR)
  })

  it("is compared where the bot trades, with what lies elsewhere beside it", async () => {
    await say(5 * DOLLAR)
    await books()
    const found = {
      ...{ ts: AFTER, booked: 5 * DOLLAR, kalshi: 5 * DOLLAR },
      elsewhere: 95 * DOLLAR,
    }
    expect(await cash()).toEqual(found)
    expect(cashOnBothSides(found)).toEqual({
      ...{ booked: 100 * DOLLAR, kalshi: 100 * DOLLAR },
    })
  })

  it("is no difference while it is on its way, and nobody says how much there is in all", async () => {
    exchange.floor.transferring = "pending"
    exchange.floor.transfer(MOVE)
    await noteMove(MOVE)
    await say(5 * DOLLAR)
    await books()
    expect(await cash()).toEqual({
      ...{ ts: AFTER, booked: 5 * DOLLAR, kalshi: 5 * DOLLAR },
    })
  })

  it("is no difference when it arrives before the bot has heard of it", async () => {
    exchange.floor.transfer(MOVE)
    await noteMove(MOVE)
    await say(5 * DOLLAR)
    let looks = 0
    meanwhile = async () => {
      looks += 1
      if (looks < 2) return
      await noteMove(null)
      await say(100 * DOLLAR)
    }
    await books()
    expect(looks).toBe(2)
    expect(await cash()).toMatchObject({
      ...{ booked: 100 * DOLLAR, kalshi: 100 * DOLLAR, elsewhere: 0 },
    })
    expect((await cash())?.offSince).toBeUndefined()
  })

  it("is a difference when the bot never books what arrived", async () => {
    exchange.floor.transfer(MOVE)
    await say(5 * DOLLAR)
    await books()
    expect(await cash()).toMatchObject({
      ...{ booked: 5 * DOLLAR, kalshi: 100 * DOLLAR, elsewhere: 0 },
    })
    expect((await cash())?.offSince).toBeDefined()
  })

  it("is not compared while the books still have the cash of the exchange before", async () => {
    await say(5 * DOLLAR)
    await saveState({ ...saved(), ...{ shard: 0, awaitsCash: true } })
    await books()
    expect(await cash()).toBeNull()
    // Now they have heard what lies there.
    await saveState({ ...saved(), ...{ shard: 0 } })
    await say(95 * DOLLAR)
    await books()
    expect(await cash()).toMatchObject({
      ...{ booked: 95 * DOLLAR, kalshi: 95 * DOLLAR, elsewhere: 5 * DOLLAR },
    })
  })
})

describe("the cash of several bots that share the account", () => {
  const cashOf = async (owner: typeof REAL) =>
    (await readBooksCheck(store, owner))?.cash ?? null
  /** What a bot says that uses so much of the capital. */
  const say = (
    owner: typeof REAL,
    cash: number,
    of: number,
    whole = 10_000,
    over: Partial<BotStatus> = {},
    account = SUBACCOUNT
  ) => {
    const said: BotStatus & BotStatusDetails = {
      ...status({ cash, heartbeatTs: now + 20 * MINUTE, ...over }),
      ...{ listed: true, capital: { all: 0, of, whole } },
      ...inAccount(account),
    }
    return writeBotStatus(store, owner, said)
  }
  beforeEach(async () => {
    await saveFills([])
    await addEther()
    now = AFTER
  })

  it("is each one's part of it, and no difference", async () => {
    await say(REAL, 60 * DOLLAR, 6_000)
    await say(ETHER, 40 * DOLLAR, 4_000)
    const report = await books()
    expect(report.failed).toBeUndefined()
    expect(await cashOf(REAL)).toEqual({
      ...{ ts: AFTER, booked: 60 * DOLLAR, kalshi: 60 * DOLLAR },
      part: { of: 6_000, whole: 10_000 },
    })
    expect(await cashOf(ETHER)).toMatchObject({
      ...{ booked: 40 * DOLLAR, kalshi: 40 * DOLLAR },
      part: { of: 4_000, whole: 10_000 },
    })
  })

  it("counts what every bot holds at its cost, and nothing that a person holds elsewhere", async () => {
    now = NOON
    const [bitcoin, ether, other] = [
      list(),
      list(NOON, ELSEWHERE),
      list(NOON, quarterHourOf("SOL")),
    ]
    now += MINUTE
    const orders = [
      buy(bitcoin, "m1-A-1"),
      buy(ether, "e1-A-1"),
      buy(other, "by hand"),
    ]
    const spent = orders.reduce((sum, { fees }) => sum + fees.taker, 0)
    // $12 are in contracts, and $8 of them are the bots'.
    const capital = 96 * DOLLAR - spent
    const { ticker } = ether
    const held = {
      positions: [
        { ticker, qty: 1_000, cost: 4 * DOLLAR, fees: 0, realized: 0 },
      ],
    }
    // The run of the old bot says what it trades, also before it knows of the fill.
    const checksum = "r1-0123456789abcdef0123456789ab"
    const about = { id: "m1", mode: "live", startedTs: NOON - HOUR } as const
    await saveState(
      saved({
        run: {
          ...{
            ...about,
            endedTs: null,
            stopReason: null,
            note: "",
            carried: 0,
          },
          ...{ rule: RULE, checksum, counted: false },
        },
      })
    )
    const part = (of: number) =>
      Math.round((capital * of) / 10_000) - 4 * DOLLAR
    await say(REAL, part(6_000), 6_000)
    await say(ETHER, part(4_000), 4_000, 10_000, held)
    await books()
    for (const [owner, of] of [
      [REAL, 6_000],
      [ETHER, 4_000],
    ] as const) {
      const found = await cashOf(owner)
      expect(found).toMatchObject({ booked: part(of), part: { of } })
      expect(isCashOff(found ?? { booked: 0, kalshi: DOLLAR })).toBe(false)
    }
  })

  it("is compared of the second one also while the first one is off, and has the fault of its own", async () => {
    await say(REAL, 1, 6_000, 10_000, { stopReason: "stopped_by_owner" })
    // It trades alone, so all of the capital is its own, and $1 is missing in its books.
    await say(ETHER, 99 * DOLLAR, 4_000, 4_000)
    await books()
    expect(await cashOf(REAL)).toBeNull()
    const found = await cashOf(ETHER)
    expect(found).toEqual({
      ...{ ts: found?.ts, booked: 99 * DOLLAR, kalshi: 100 * DOLLAR },
      ...{ elsewhere: 0, offSince: found?.ts },
    })
  })

  it("is no difference while the part of a bot moves, because another one trades", async () => {
    await say(REAL, 60 * DOLLAR, 6_000)
    await say(ETHER, DOLLAR, 4_000)
    let cash = 100 * DOLLAR
    meanwhile = () => {
      cash += DOLLAR
      exchange.floor.openSubaccount(SUBACCOUNT, cash)
      return Promise.resolve()
    }
    await books()
    expect(await cashOf(ETHER)).toBeNull()
    meanwhile = null
    now = AFTER + HOUR
    await say(ETHER, 41 * DOLLAR, 4_000)
    await books()
    expect((await cashOf(ETHER))?.offSince).toBeDefined()
  })

  it("is all of the account for each one that trades in an account of its own", async () => {
    exchange.floor.openSubaccount(OTHER_SUBACCOUNT, 70 * DOLLAR, 30 * DOLLAR)
    // Neither leaves a part to the other, whatever their shares say.
    await say(REAL, 100 * DOLLAR, 6_000, 6_000)
    await say(ETHER, 70 * DOLLAR, 4_000, 4_000, {}, OTHER_SUBACCOUNT)
    expect((await books()).failed).toBeUndefined()
    expect(await cashOf(REAL)).toEqual({
      ...{ ts: AFTER, booked: 100 * DOLLAR, kalshi: 100 * DOLLAR },
      elsewhere: 0,
    })
    expect(await cashOf(ETHER)).toEqual({
      ...{ ts: AFTER, booked: 70 * DOLLAR, kalshi: 70 * DOLLAR },
      elsewhere: 30 * DOLLAR,
    })
  })

  it("does not count what a bot in another account holds", async () => {
    // Another bot shares the account with the first one, so what is held there counts.
    await changeBotList(store, ME, (bots) =>
      addBot(bots, {
        ...{ id: SOLANA.botId, name: "Solana", side: "real", share: 2_000 },
        ...{ series: quarterHourOf("SOL").series, version: null },
        createdTs: NOON,
      })
    )
    exchange.floor.openSubaccount(OTHER_SUBACCOUNT, 70 * DOLLAR)
    now = NOON
    const ether = list(NOON, ELSEWHERE)
    now += MINUTE
    // A person holds the contract of the second bot in the account of the other two.
    const byHand = buy(ether, "by hand")
    now = AFTER
    const there = 96 * DOLLAR - byHand.fees.taker
    const part = (of: number) => Math.floor((there * of) / 8_000 / 100) * 100
    await say(REAL, part(6_000), 6_000, 8_000)
    await say(SOLANA, part(2_000), 2_000, 8_000)
    await say(ETHER, 70 * DOLLAR, 4_000, 4_000, {}, OTHER_SUBACCOUNT)
    await books()
    for (const owner of [REAL, SOLANA, ETHER]) {
      const found = await cashOf(owner)
      expect(found?.ts).toBe(AFTER)
      expect(isCashOff(found ?? { booked: 0, kalshi: DOLLAR })).toBe(false)
    }
  })

  it("is left open for one that has not looked at the account yet", async () => {
    await writeBotStatus(store, ETHER, {
      ...status({ cash: 0, heartbeatTs: now + 20 * MINUTE }),
      listed: true,
    })
    await books()
    expect(await cashOf(ETHER)).toBeNull()
  })

  it("is not guessed when the list of the bots cannot be read", async () => {
    await say(REAL, 60 * DOLLAR, 6_000)
    await store.write("bot/owner/bots.json", "{")
    expect((await books()).failed).toMatch(
      /^The cash of the bots with real money was not compared\. The list of the bots cannot be read/
    )
    expect(await cashOf(REAL)).toBeNull()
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

  it.each([
    { late: GAIN, next: GAIN, gap: null },
    { late: -4 * DOLLAR, next: GAIN, gap: { booked: 2, kalshi: 12 } },
    { late: -4 * DOLLAR, next: null, gap: { booked: -4, kalshi: 6 } },
  ])(
    "counts what the bot booked on its return after two days: $late, and then $next",
    async ({ late, next, gap }) => {
      const minutes = (from: number, until: number, pnl: number) =>
        Array.from({ length: (until - from) / MINUTE }, (_, index) => ({
          ts: from + index * MINUTE,
          pnl,
        }))
      const settled = async (market: MarketSpec): Promise<void> => {
        await note(market)
        exchange.floor.settle(market.ticker, "yes")
      }
      // It buys at noon, and five minutes later nothing is heard of it any more.
      const first = list()
      const fills = [onPaper(first, "1", 10)]
      await saveFills(fills, "paper", minutes(NOON, NOON + 5 * MINUTE, 0))
      await settled(first)
      for (const days of [0, 1]) {
        now = AFTER + days * DAY
        await books()
      }
      // At nine in the morning it books the first result, and later that of another trade.
      const back = NOON + 45 * HOUR
      const second = list(back + HOUR)
      const won = second.closeTs + MINUTE
      if (next !== null) fills.push(onPaper(second, "2", 10))
      await saveFills(fills, "paper", [
        ...minutes(back, won, late),
        ...minutes(won, NOON + 3 * DAY, late + (next ?? 0)),
      ])
      if (next !== null) await settled(second)
      now = AFTER + 2 * DAY
      await books()
      expect((await paper())?.days.at(-1)).toMatchObject({
        ...{ day: "2027-01-07", runs: 1 },
        differences: gap
          ? [
              {
                ...{ kind: "profit", ticker: first.ticker },
                ...{ booked: gap.booked * DOLLAR, kalshi: gap.kalshi * DOLLAR },
              },
            ]
          : [],
      })
    }
  )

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

  it("counts its requests and refusals for the run that reads it", async () => {
    const account = openAccount(key(), {})
    if ("problem" in account) throw new Error(account.problem)
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response("{}", { status: 429, headers: { "retry-after": "3600" } })
      )
    )
    const answers = noAnswers()
    try {
      await expect(
        countAnswers(answers, () => account.rest.read("/portfolio/fills"))
      ).rejects.toMatchObject({ status: 429 })
    } finally {
      vi.unstubAllGlobals()
    }
    expect(answers).toEqual({
      ...noAnswers(),
      account: { asked: 1, refused: 1 },
    })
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
