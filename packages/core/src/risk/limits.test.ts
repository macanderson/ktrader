import { describe, expect, it } from "vitest"

import { DEFAULT_LIMITS } from "../bot"
import type { MarketSpec } from "../market"
import type { Fill, Order, OrderRequest, Position, RiskLimits } from "../orders"
import { CLOSE, market, orderWith, requestWith, viewWith } from "../sim/testing"
import { createRandom } from "../testing/random"
import { newYorkDay } from "../time"
import { CONTRACT, DOLLAR } from "../units"
import { flatPosition, openAccount, recordFill, recordResult } from "./account"
import type { Account } from "./account"
import { checkOrder, lossStop, MAX_ORDER_LIFE_MS } from "./limits"
import type { OrderContext } from "./limits"
import { noteFill, openOrders, startOrder } from "./order-machine"
import type { OrderLedger } from "./order-machine"

const { ts: NOW } = viewWith()

let lastId = 0
const filled = (
  account: Account,
  book: Fill["book"],
  cents: number,
  contracts: number,
  changes: Partial<Fill> = {}
): Account =>
  recordFill(account, {
    id: `fill-${++lastId}`,
    orderId: "exchange-0",
    clientId: "run-0",
    ticker: "TEST-1",
    book,
    price: cents * 100,
    qty: contracts * CONTRACT,
    maker: true,
    fee: 0,
    ts: NOW,
    ...changes,
  })

const HUNDRED = openAccount(100 * DOLLAR)
/** Holds five YES contracts bought at 50¢. */
const HOLDING = filled(HUNDRED, "bid", 50, 5)
/** Holds five NO contracts bought at 50¢. */
const HOLDING_NO = filled(HUNDRED, "ask", 50, 5)

/** An order that nobody has answered. */
const LOST = { clientId: "lost", status: "unknown" } as const

const contextWith = (changes: Partial<OrderContext> = {}): OrderContext => ({
  now: NOW,
  spec: market(),
  quoteAgeMs: 100,
  account: HUNDRED,
  orders: [],
  sentTimes: [],
  limits: DEFAULT_LIMITS,
  ...changes,
})

/** Sells all five at once. */
const SELL_ALL: Partial<OrderRequest> = {
  book: "ask",
  qty: 5 * CONTRACT,
  tif: "ioc",
  postOnly: false,
  reduceOnly: true,
  expiresTs: null,
}
/** Limits that leave no room for anything. */
const NOTHING: RiskLimits = {
  maxOrderContracts: 0,
  maxMarketLoss: 0,
  maxOpenLoss: 0,
  maxDailyLoss: 0,
  maxTotalLoss: 0,
  maxDrawdown: 0,
  maxOrdersPerMinute: 0,
  maxOpenOrders: 0,
  maxQuoteAgeMs: 0,
  minSecondsToClose: 900,
}

const reasonFor = (
  request: Partial<OrderRequest>,
  context: Partial<OrderContext> = {}
): string | null => {
  const check = checkOrder(requestWith(request), contextWith(context))
  return check.ok ? null : check.reason
}

const limits = (changes: Partial<RiskLimits>): RiskLimits => ({
  ...DEFAULT_LIMITS,
  ...changes,
})

describe("a no for want of money", () => {
  const forMoney = (
    request: Partial<OrderRequest>,
    context: Partial<OrderContext> = {}
  ): boolean | null => {
    const check = checkOrder(requestWith(request), contextWith(context))
    return check.ok ? null : check.forMoney
  }
  const NO_LIMITS = limits({
    maxOrderContracts: null,
    maxMarketLoss: null,
    maxOpenLoss: null,
    maxDailyLoss: null,
    maxTotalLoss: null,
    maxDrawdown: null,
  })

  it("is said of a loss limit, of the largest order and of the cash", () => {
    const five = { qty: 5 * CONTRACT }
    expect(
      forMoney(five, { limits: { ...NO_LIMITS, maxOrderContracts: 4 } })
    ).toBe(true)
    // Five contracts at 50 cents can lose $2.50 and their fee.
    for (const name of [
      "maxMarketLoss",
      "maxOpenLoss",
      "maxDailyLoss",
      "maxTotalLoss",
      "maxDrawdown",
    ] as const)
      expect(
        forMoney(five, { limits: { ...NO_LIMITS, [name]: 2 * DOLLAR } })
      ).toBe(true)
    expect(
      forMoney(five, { limits: NO_LIMITS, account: openAccount(2 * DOLLAR) })
    ).toBe(true)
    expect(forMoney(five, { limits: NO_LIMITS })).toBeNull()
  })

  it("is not said of an old price, of the clock, of the pace or of an order that is wrong", () => {
    expect(forMoney({}, { quoteAgeMs: 60_000 })).toBe(false)
    expect(forMoney({}, { now: CLOSE - 1_000 })).toBe(false)
    expect(forMoney({}, { limits: limits({ maxOpenOrders: 0 }) })).toBe(false)
    expect(
      forMoney(
        {},
        { limits: limits({ maxOrdersPerMinute: 1 }), sentTimes: [NOW] }
      )
    ).toBe(false)
    expect(forMoney({ qty: 0 })).toBe(false)
    expect(forMoney({}, { limits: null })).toBe(false)
    // A fee that nobody knows is no matter of money either.
    const spec = market({ fees: { kind: "flat", multiplier: 1 } })
    expect(forMoney({}, { spec })).toBe(false)
  })
})

describe("an order that is all right", () => {
  it.each<[string, Partial<OrderRequest>, Partial<OrderContext>]>([
    ["a waiting order", {}, {}],
    ["one that may trade at once", { postOnly: false }, {}],
    ["a hundredth of a contract", { qty: 1 }, {}],
    ["selling everything", SELL_ALL, { account: HOLDING }],
    ["selling a part", { ...SELL_ALL, qty: 100 }, { account: HOLDING }],
    ["waiting to sell", { book: "ask", qty: 500 }, { account: HOLDING }],
    ["selling NO", { ...SELL_ALL, book: "bid" }, { account: HOLDING_NO }],
    [
      "selling the last hundredth",
      { ...SELL_ALL, qty: 1 },
      { account: filled(HUNDRED, "bid", 50, 0.01) },
    ],
    ["with a clock that is a second behind", {}, { quoteAgeMs: -1_000 }],
    [
      "waiting to sell until the close",
      { book: "ask", expiresTs: CLOSE },
      { account: HOLDING, now: CLOSE - 5_000 },
    ],
  ])("%s", (_name, request, context) => {
    const check = checkOrder(requestWith(request), contextWith(context))
    expect(check).toEqual({ ok: true })
  })

  it("may wait ten seconds, rounded up to a whole one", () => {
    for (const late of [0, 1, 500, 999]) {
      const now = NOW + late
      const expiresTs = Math.ceil((now + MAX_ORDER_LIFE_MS) / 1_000) * 1_000
      expect(reasonFor({ expiresTs }, { now })).toBeNull()
      expect(reasonFor({ expiresTs: expiresTs + 1_000 }, { now })).toMatch(
        /10 seconds/
      )
    }
  })
})

/** For what the types rule out, and what arrives all the same. */
const broken = (changes: Record<string, unknown>): Partial<OrderRequest> =>
  changes

describe("an order that is wrong in itself", () => {
  it.each<[string, Partial<OrderRequest>, RegExp]>([
    ["no id", { clientId: "" }, /usable id/],
    ["no id at all", broken({ clientId: undefined }), /usable id/],
    ["a number for an id", broken({ clientId: 7 }), /usable id/],
    ["no market", broken({ ticker: undefined }), /do not match/],
    ["no side", broken({ book: undefined }), /valid side/],
    ["a side that nobody knows", broken({ book: "buy" }), /valid side/],
    ["a size too large to be exact", { qty: 2 ** 53 }, /valid size/],
    ["a size in words", broken({ qty: "100" }), /valid size/],
    ["half a hundredth of a cent", { price: 5_000.5 }, /accept that price/],
    ["a negative price", { price: -5_000 }, /accept that price/],
    ["no time in force", broken({ tif: undefined }), /how long it may wait/],
    ["a time in force nobody knows", broken({ tif: "day" }), /how long/],
    ["no word on waiting", broken({ postOnly: undefined }), /trade at once/],
    [
      "no word on closing",
      broken({ reduceOnly: undefined }),
      /open a position/,
    ],
    ["an expiry that is no time", { expiresTs: NaN }, /whole seconds/],
    ["an expiry that was left out", broken({ expiresTs: undefined }), /expiry/],
    ["no reason", { reason: "" }, /why it exists/],
    ["an id Kalshi does not take", { clientId: "a.b" }, /usable id/],
    ["another market", { ticker: "TEST-2" }, /do not match/],
    ["no size", { qty: 0 }, /valid size/],
    ["a negative size", { qty: -100 }, /valid size/],
    ["part of a hundredth", { qty: 0.5 }, /valid size/],
    ["no number for a size", { qty: NaN }, /valid size/],
    ["a price between two steps", { price: 5_050 }, /accept that price/],
    ["a price of nothing", { price: 0 }, /accept that price/],
    ["a price of a dollar", { price: 10_000 }, /accept that price/],
    ["no number for a price", { price: NaN }, /accept that price/],
    ["no expiry", { expiresTs: null }, /needs an expiry/],
    ["a part of a second", { expiresTs: NOW + 1_500 }, /whole seconds/],
    ["an expiry in the past", { expiresTs: NOW }, /already expired/],
    ["an expiry too far off", { expiresTs: NOW + 11_000 }, /10 seconds/],
    ["opening without expiry", { ...SELL_ALL, reduceOnly: false }, /expiry/],
    ["waiting, but only to close", { reduceOnly: true }, /fills at once/],
    ["trading at once, but waiting", { ...SELL_ALL, postOnly: true }, /wait/],
  ])("%s", (_name, request, reason) => {
    expect(reasonFor(request, { account: HOLDING })).toMatch(reason)
  })

  it("does not take the same id twice", () => {
    const orders = [orderWith({ clientId: "run-1", ticker: "TEST-2" })]
    expect(reasonFor({}, { orders })).toBe("This order was already sent.")
  })

  it("does not take prices from a list that starts at nothing", () => {
    const spec = market({ bands: [{ from: 0, to: 10_000, step: 100 }] })
    for (const price of [0, 10_000])
      expect(reasonFor({ price }, { spec })).toMatch(/accept that price/)
    expect(reasonFor({ price: 5_000 }, { spec })).toBeNull()
  })
})

describe("an order at the wrong moment", () => {
  it.each<[string, Partial<OrderContext>, RegExp]>([
    ["on a paused market", { spec: market({ status: "paused" }) }, /not open/],
    ["without a price", { quoteAgeMs: null }, /no live price/],
    ["with a broken price age", { quoteAgeMs: NaN }, /no live price/],
    ["with a price from the future", { quoteAgeMs: -1_001 }, /future/],
    ["with an old price", { quoteAgeMs: 2_001 }, /2.0 seconds old/],
    ["without a clock", { now: NaN }, /time is not known/],
    ["without limits", { limits: null }, /No limits/],
    [
      "on a market that has a result",
      { spec: market({ result: "yes" }) },
      /not open/,
    ],
    [
      "on a market whose result is in the books",
      { account: recordResult(HUNDRED, "TEST-1", "no", NOW) },
      /already has a result/,
    ],
    [
      "on a market without a list of prices",
      { spec: { ...market(), bands: undefined } as unknown as MarketSpec },
      /about the market makes no sense/,
    ],
    [
      "on a market whose times are not known",
      { spec: market({ openTs: NaN }) },
      /about the market makes no sense/,
    ],
  ])("%s", (_name, context, reason) => {
    expect(reasonFor({}, context)).toMatch(reason)
  })

  it("keeps away from the close by the time of its last possible fill", () => {
    const at = (left: number): string | null => {
      const now = CLOSE - left * 1_000
      return reasonFor({ expiresTs: now + 5_000 }, { now })
    }
    expect(at(25)).toBeNull()
    expect(at(24)).toBe("It could fill with less than 20 seconds left.")
    expect(at(3)).toBe("The order would outlive the market.")
    expect(at(0)).toBe("The market is not open.")
    expect(at(900)).toBeNull()
    expect(at(901)).toBe("The market is not open.")
  })

  it("sends nothing while a number in the books is broken", () => {
    const broken = (changes: Partial<Account>): Partial<OrderContext> => ({
      account: { ...HOLDING, ...changes },
    })
    const position = HOLDING.positions["TEST-1"]
    const contexts = [
      broken({ cash: NaN }),
      broken({ days: { "2026-12-28": NaN } }),
      ...["qty", "cost", "realized", "fees"].map((name) =>
        broken({
          positions: {
            "TEST-1": { ...flatPosition("TEST-1"), ...position, [name]: NaN },
          },
        })
      ),
      ...["price", "qty", "filledQty"].map((name) => ({
        account: HOLDING,
        orders: [orderWith({ clientId: "other", [name]: NaN })],
      })),
    ]
    for (const context of contexts)
      for (const request of [{}, { book: "ask" } as const, SELL_ALL])
        expect(reasonFor(request, context)).toMatch(/makes no sense/)
  })

  it("sends nothing while a position makes no sense", () => {
    const position = HOLDING.positions["TEST-1"] ?? flatPosition("TEST-1")
    const holding = (changes: Partial<Position>): Partial<OrderContext> => ({
      account: {
        ...HOLDING,
        positions: { "TEST-1": { ...position, ...changes } },
      },
    })
    const contexts = [
      // Five contracts cannot have cost less than nothing or more than five dollars.
      holding({ cost: -1 }),
      holding({ cost: -2_500_000 }),
      holding({ cost: 5 * DOLLAR + 1 }),
      holding({ qty: 0 }),
      holding({ qty: 500.5 }),
      holding({ ticker: "TEST-2" }),
    ]
    for (const context of contexts)
      for (const request of [{}, { book: "ask" } as const, SELL_ALL])
        expect(reasonFor(request, context)).toMatch(/makes no sense/)
  })

  it("sends nothing while the books do not add up", () => {
    const off = (changes: Partial<Account>): string | null =>
      reasonFor(SELL_ALL, { account: { ...HOLDING, ...changes } })
    expect(off({})).toBeNull()
    expect(off({ cash: HOLDING.cash + 1 })).toMatch(/do not add up/)
    expect(off({ start: HOLDING.start - 1 })).toMatch(/do not add up/)
    expect(off({ days: { "2026-12-28": 1 }, peak: 1 })).toMatch(/do not add up/)
    // A best point below the start, or below where the books stand, is none.
    expect(off({ peak: -1 })).toMatch(/makes no sense/)
    const { peak: _, ...old } = HOLDING
    expect(reasonFor(SELL_ALL, { account: old as Account })).toMatch(
      /makes no sense/
    )
  })

  it("sends nothing while an open order makes no sense", () => {
    const others: Record<string, unknown>[] = [
      { qty: -100 },
      { qty: 0 },
      { filledQty: 101 },
      { filledQty: -1 },
      { price: 0 },
      { price: 10_000 },
      { book: undefined },
      { book: "buy" },
      { status: "open" },
      { ticker: "" },
      { clientId: undefined },
      { reduceOnly: undefined },
    ]
    for (const other of others) {
      const orders = [orderWith({ clientId: "other", ...other })]
      for (const request of [{}, { book: "ask" } as const, SELL_ALL])
        expect(reasonFor(request, { account: HOLDING, orders })).toMatch(
          /open order contains something that makes no sense/
        )
    }
    const orders = [orderWith({ clientId: "other", qty: 100, filledQty: 100 })]
    expect(reasonFor({}, { orders })).toBeNull()
  })

  it("sends nothing while the times of the last orders are broken", () => {
    for (const sentTimes of [[NaN], [NOW, Infinity], [undefined], "none"])
      expect(
        reasonFor({}, { sentTimes: sentTimes as unknown as number[] })
      ).toMatch(/times of the last orders make no sense/)
  })

  it("sends nothing while an order on the same market is lost, except to close everything", () => {
    const context = { orders: [orderWith(LOST)], account: HOLDING }
    expect(reasonFor({}, context)).toMatch(/not known yet/)
    expect(reasonFor({ ...SELL_ALL, qty: 400 }, context)).toMatch(
      /not known yet/
    )
    expect(reasonFor(SELL_ALL, context)).toBeNull()
    const buyBack = { ...SELL_ALL, book: "bid" } as const
    expect(reasonFor(buyBack, { ...context, account: HOLDING_NO })).toBeNull()
    const elsewhere = { ...LOST, ticker: "TEST-2" }
    expect(reasonFor({}, { orders: [orderWith(elsewhere)] })).toBeNull()
  })
})

describe("each limit", () => {
  it.each<
    [
      name: keyof RiskLimits,
      tooStrict: number,
      wideEnough: number,
      reason: string,
      request?: Partial<OrderRequest>,
      context?: Partial<OrderContext>,
    ]
  >([
    [
      "maxOrderContracts",
      2,
      3,
      "The order is for 3 contracts. The limit is 2.",
      { qty: 300 },
    ],
    // One contract at 50¢ can lose $0.50, a fee of $0.0175 and a cent for rounding.
    [
      "maxMarketLoss",
      527_499,
      527_500,
      "This could bring the loss on this market to $0.53. The limit is $0.53.",
    ],
    [
      "maxOpenLoss",
      400_000,
      527_500,
      "This could bring the loss across everything open to $0.53. The limit is $0.40.",
    ],
    [
      "maxDailyLoss",
      527_499,
      527_500,
      "This could bring the loss today to $0.53. The limit is $0.53.",
    ],
    [
      "maxTotalLoss",
      527_499,
      527_500,
      "This could bring the loss in total to $0.53. The limit is $0.53.",
    ],
    [
      "maxDrawdown",
      527_499,
      527_500,
      "This could bring the loss since the best point to $0.53. The limit is $0.53.",
    ],
    [
      "maxOrdersPerMinute",
      2,
      3,
      "2 orders went out in the last minute. The limit is 2.",
      {},
      { sentTimes: [NOW - 60_000, NOW - 59_999, NOW] },
    ],
    [
      "maxOrdersPerMinute",
      1,
      2,
      "1 order went out in the last minute. The limit is 1.",
      {},
      { sentTimes: [NOW] },
    ],
    [
      "maxOpenOrders",
      1,
      2,
      "There is already 1 open order. The limit is 1.",
      {},
      { orders: [orderWith({ clientId: "other" })] },
    ],
    [
      "maxQuoteAgeMs",
      1_999,
      2_000,
      "The last price is 2.0 seconds old. The limit is 1.999.",
      {},
      { quoteAgeMs: 2_000 },
    ],
    // It expires 70 seconds after the open.
    [
      "minSecondsToClose",
      831,
      830,
      "It could fill with less than 831 seconds left.",
    ],
  ])(
    "%s stops an order that goes past it",
    (name, tooStrict, wideEnough, reason, request = {}, context = {}) => {
      const at = (value: number): string | null =>
        reasonFor(request, { ...context, limits: limits({ [name]: value }) })
      expect(at(tooStrict)).toBe(reason)
      expect(at(wideEnough)).toBeNull()
    }
  )

  it("refuses everything when one of them is missing or broken", () => {
    for (const name of Object.keys(DEFAULT_LIMITS))
      for (const value of [undefined, NaN, Infinity, -1, "10"]) {
        const broken = { ...DEFAULT_LIMITS, [name]: value }
        const context = { account: HOLDING, limits: broken }
        expect(reasonFor({}, context)).toMatch(/missing or not a number/)
        expect(reasonFor(SELL_ALL, context)).toMatch(/missing or not a number/)
      }
  })

  it("never stops an order that only closes", () => {
    const yes = { account: HOLDING, limits: NOTHING }
    const no = { account: HOLDING_NO, limits: NOTHING }
    expect(reasonFor(SELL_ALL, yes)).toBeNull()
    expect(reasonFor({ ...SELL_ALL, book: "bid" }, no)).toBeNull()
    expect(reasonFor({ book: "ask", qty: 500 }, yes)).toBeNull()
    expect(reasonFor({ book: "bid", qty: 500 }, no)).toBeNull()
  })

  it("stops an order that also opens a position or adds to one", () => {
    const yes = { account: HOLDING, limits: NOTHING }
    const no = { account: HOLDING_NO, limits: NOTHING }
    expect(reasonFor({ book: "bid", qty: 1 }, yes)).not.toBeNull()
    expect(reasonFor({ book: "ask", qty: 1 }, no)).not.toBeNull()
    expect(reasonFor({ book: "ask", qty: 501 }, yes)).not.toBeNull()
    expect(reasonFor({ book: "bid", qty: 501 }, no)).not.toBeNull()
    expect(
      reasonFor({ book: "ask", qty: 1 }, { limits: NOTHING })
    ).not.toBeNull()
  })

  it("lets only as many wait to be sold as are held", () => {
    const other = { clientId: "other", book: "ask", qty: 500 } as const
    const at = (qty: number, order: Partial<Order>): string | null => {
      const orders = [orderWith({ ...other, ...order })]
      const context = { account: HOLDING, limits: NOTHING, orders }
      return reasonFor({ book: "ask", qty }, context)
    }
    expect(at(1, {})).not.toBeNull()
    expect(at(300, { filledQty: 300 })).toBeNull()
    expect(at(301, { filledQty: 300 })).not.toBeNull()
    expect(at(500, { ticker: "TEST-2" })).toBeNull()
    expect(at(500, { book: "bid" })).toBeNull()
  })

  it("holds a closing order back while another one could take its place", () => {
    // Sells all five at 40¢ or better. With them gone, the five on offer at 54¢ would be a bet against YES.
    const stop = { ...SELL_ALL, price: 4_000 }
    const target: Partial<Order> = {
      clientId: "target",
      book: "ask",
      price: 5_400,
      qty: 500,
    }
    const elsewhere = orderWith({ clientId: "other", ticker: "TEST-2" })
    const at = (maxMarketLoss: number, order: Partial<Order>): string | null =>
      reasonFor(stop, {
        account: HOLDING,
        orders: [orderWith({ ...target, ...order }), elsewhere],
        limits: limits({ maxMarketLoss }),
      })
    // $2.50 paid, $2.00 back, then up to $2.30 more, fees of $0.17094 and two cents for rounding.
    expect(at(2_690_939 + 300_000, {})).toMatch(/on this market/)
    expect(at(2_690_940 + 300_000, {})).toBeNull()
    expect(at(0, { book: "bid" })).toBeNull()
    expect(at(0, { ticker: "TEST-2" })).toBeNull()
    expect(at(0, { tif: "ioc", reduceOnly: true })).toBeNull()
  })

  it("sees a new bet behind an order that has just traded", () => {
    // Two quotes went out: buy five at 50¢, sell five at 54¢. The first one traded.
    const quotes = [
      requestWith({ clientId: "buy", qty: 500 }),
      requestWith({ clientId: "sell", book: "ask", price: 5_400, qty: 500 }),
    ]
    const sent = quotes.reduce<OrderLedger>(
      (ledger, request) =>
        startOrder(ledger, { request, until: request.expiresTs }, NOW) ??
        ledger,
      {}
    )
    // The trade is in the account. The exchange has not said yet that the order is over.
    const noted = noteFill(sent, {
      clientId: "buy",
      ticker: "TEST-1",
      book: "bid",
      qty: 500,
    })
    expect(openOrders(noted).map(({ clientId }) => clientId)).toEqual([
      "buy",
      "sell",
    ])
    const stop = { ...SELL_ALL, clientId: "stop", price: 4_000 }
    const at = (ledger: OrderLedger): string | null =>
      reasonFor(stop, {
        account: HOLDING,
        orders: openOrders(ledger),
        limits: limits({ maxMarketLoss: 2_990_939 }),
      })
    // With all five sold at 40¢, the five on offer at 54¢ would be a bet against YES.
    expect(at(noted)).toMatch(/on this market to \$2\.99/)
    // The limits go by the orders they are given. An order that still counts in full
    // after its trade is in the account looks like five more to buy, and hides the bet.
    expect(at(sent)).toBeNull()
  })

  it("counts two orders that close the same contracts once", () => {
    // Five are held. One order sells them at 54¢ or better, another at 40¢ or better.
    const closing = (clientId: string, price: number): Order =>
      orderWith({
        ...SELL_ALL,
        clientId,
        price,
        tif: "gtc",
        expiresTs: NOW + 5_000,
      })
    const orders = [closing("target", 5_400), closing("stop", 4_000)]
    // $2.50 is the most that the five can lose. An order on another market adds $0.5275.
    const all = 2_500_000 + 527_500
    const at = (maxOpenLoss: number): string | null =>
      reasonFor(
        { ticker: "TEST-2" },
        {
          spec: market({ ticker: "TEST-2" }),
          account: HOLDING,
          orders,
          limits: limits({ maxOpenLoss }),
        }
      )
    expect(at(all)).toBeNull()
    expect(at(all - 1)).toMatch(/across everything open to \$3\.03/)
  })

  it("does not sell what is not held", () => {
    const wrongWay = { ...SELL_ALL, book: "bid" } as const
    expect(reasonFor(SELL_ALL)).toMatch(/nothing for this order to close/)
    expect(reasonFor(wrongWay, { account: HOLDING })).toMatch(/nothing/)
    for (const [book, account] of [
      ["ask", HOLDING],
      ["bid", HOLDING_NO],
    ] as const)
      expect(reasonFor({ ...SELL_ALL, book, qty: 501 }, { account })).toMatch(
        /more than is held/
      )
  })

  it("adds up everything that is open, on every market", () => {
    const account = filled(HUNDRED, "bid", 60, 10, { ticker: "TEST-2" })
    const orders = [orderWith({ clientId: "other", ticker: "TEST-3" })]
    // $6 on one market, $0.5275 on each of two others.
    const all = 6_000_000 + 2 * 527_500
    const at = (maxOpenLoss: number): string | null =>
      reasonFor({}, { account, orders, limits: limits({ maxOpenLoss }) })
    expect(at(all)).toBeNull()
    expect(at(all - 1)).toMatch(/across everything open to \$7\.0/)
  })

  it("adds up what is already open on the same market", () => {
    // $2.50 for what is held, and $0.5275 each for this order and another one.
    const all = 2_500_000 + 2 * 527_500
    const orders = [orderWith({ clientId: "other" })]
    for (const name of ["maxMarketLoss", "maxOpenLoss"] as const) {
      const at = (value: number): string | null => {
        const context = { account: HOLDING, orders }
        return reasonFor({}, { ...context, limits: limits({ [name]: value }) })
      }
      expect(at(all)).toBeNull()
      expect(at(all - 1)).not.toBeNull()
    }
  })

  it("keeps the markets apart where a limit is for one", () => {
    const orders = [orderWith({ clientId: "other", ticker: "TEST-2" })]
    const strict = limits({ maxMarketLoss: 527_500 })
    expect(reasonFor({}, { orders, limits: strict })).toBeNull()
  })

  it("counts the losses and fees already paid on a market", () => {
    const account = filled(HOLDING, "ask", 20, 5, { fee: 80_000 })
    // $1.58 is gone. This order could lose $0.5275 more.
    for (const name of ["maxMarketLoss", "maxTotalLoss"] as const) {
      const at = (value: number): string | null =>
        reasonFor({}, { account, limits: limits({ [name]: value }) })
      expect(at(2_107_500)).toBeNull()
      expect(at(2_107_499)).toMatch(/to \$2\.11/)
    }
  })

  it("counts the way down from the best point, and not the profit before it", () => {
    // Won $5.00, then lost $2.00: $3.00 ahead and $2.00 below the best point.
    const won = recordResult(
      filled(HUNDRED, "bid", 50, 10, { ticker: "TEST-2" }),
      "TEST-2",
      "yes",
      NOW
    )
    const account = recordResult(
      filled(won, "bid", 20, 10, { ticker: "TEST-3" }),
      "TEST-3",
      "no",
      NOW
    )
    const at = (maxDrawdown: number, maxTotalLoss = 0): string | null =>
      reasonFor({}, { account, limits: limits({ maxDrawdown, maxTotalLoss }) })
    // This order could lose $0.5275 more.
    expect(at(2_527_500)).toBeNull()
    expect(at(2_527_499)).toBe(
      "This could bring the loss since the best point to $2.53. The limit is $2.53."
    )
    expect(at(2_527_500, DEFAULT_LIMITS.maxTotalLoss)).toBeNull()
    // An order that only closes gets out, however far down the run is.
    const holding = filled(account, "bid", 50, 5)
    expect(
      reasonFor(SELL_ALL, {
        account: holding,
        limits: limits({ maxDrawdown: 0 }),
      })
    ).toBeNull()
  })

  it("does not stop the second of two quotes, because only one of them can lose", () => {
    // The limits may have been lowered since the first one went out.
    const tight = limits({
      maxMarketLoss: 0,
      maxOpenLoss: 0,
      maxDailyLoss: 0,
      maxDrawdown: 0,
    })
    const orders = [orderWith({ clientId: "other" })]
    const offer = { book: "ask", price: 5_200 } as const
    expect(reasonFor(offer, { orders, limits: tight })).toBeNull()
    expect(reasonFor(offer, { limits: tight })).not.toBeNull()
  })

  it("needs the money to be there", () => {
    const at = (cash: number): string | null =>
      reasonFor({}, { account: openAccount(cash) })
    expect(at(527_500)).toBeNull()
    // 52.7499 cents. Rounded up they would read as money that pays for the order, which needs 52.75.
    expect(at(527_499)).toBe(
      "$0.52 in cash does not cover this order and the others that are open."
    )
    // What is held was paid for already.
    const holding = (cash: number): string | null =>
      reasonFor({}, { account: filled(openAccount(cash), "bid", 50, 5) })
    expect(holding(2_500_000 + 527_500)).toBeNull()
    expect(holding(2_500_000 + 527_499)).toMatch(/does not cover/)
  })

  it("does not trade where the fee is a sum that it does not know", () => {
    const spec = market({ fees: { kind: "flat", multiplier: 1 } })
    expect(reasonFor({}, { spec })).toMatch(/fees .* not known/)
  })

  it("does not buy where nobody knows which price decides the market, and still sells what is held there", () => {
    const spec = market({ kind: "other" })
    expect(reasonFor({}, { spec })).toMatch(/does not know which price decides/)
    expect(reasonFor({}, { spec: market({ kind: "updown" }) })).toBeNull()
    expect(reasonFor(SELL_ALL, { spec, account: HOLDING })).toBeNull()
  })

  // One contract at 50¢: the price, the fee, which is usually 1.75¢, and a cent for rounding.
  describe.each([
    ["no fee", 0, 510_000],
    ["the usual fee", 1, 527_500],
    ["one and a half times the usual fee", 1.5, 536_250],
    ["twice the usual fee", 2, 545_000],
    ["ten times the usual fee", 10, 685_000],
  ])("on a market with %s", (_name, multiplier, needed) => {
    const spec = market({ fees: { kind: "quadratic", multiplier } })

    it("needs the cash for that fee, and no more", () => {
      const at = (cash: number): string | null =>
        reasonFor({}, { spec, account: openAccount(cash) })
      expect(at(needed)).toBeNull()
      expect(at(needed - 1)).toMatch(/does not cover/)
    })

    it("holds a loss limit against that fee", () => {
      const at = (maxMarketLoss: number): string | null =>
        reasonFor({}, { spec, limits: limits({ maxMarketLoss }) })
      expect(at(needed)).toBeNull()
      expect(at(needed - 1)).toMatch(/loss on this market/)
    })
  })

  it("counts the orders on other markets at what those charge", () => {
    const orders = [orderWith({ clientId: "other", ticker: "TEST-2" })]
    const at = (
      cash: number,
      more: Pick<OrderContext, "feesOf"> = {}
    ): string | null =>
      reasonFor({}, { orders, account: openAccount(cash), ...more })
    const double = {
      feesOf: () => ({ kind: "quadratic", multiplier: 2 }) as const,
    }
    // Two orders for one contract at 50¢. This one needs 52.75¢, the other 54.5¢ at twice the fee.
    expect(at(527_500 + 545_000, double)).toBeNull()
    expect(at(527_500 + 545_000 - 1, double)).toMatch(/does not cover/)
    // Where nobody knows the other market, it counts with the usual fee.
    expect(at(2 * 527_500, { feesOf: () => undefined })).toBeNull()
    expect(at(2 * 527_500)).toBeNull()
    expect(at(2 * 527_500 - 1)).toMatch(/does not cover/)
  })
})

describe("the loss of a day", () => {
  const midnight = Date.UTC(2026, 11, 29, 5)
  const spec = market({
    openTs: midnight - 600_000,
    closeTs: midnight + 300_000,
  })
  /** Lost $24 on another market in the last second of the day. */
  const lost = recordResult(
    filled(HUNDRED, "bid", 80, 30, { ticker: "TEST-2", ts: midnight - 1_000 }),
    "TEST-2",
    "no",
    midnight - 1_000
  )

  it("counts until midnight in New York and is forgotten then", () => {
    const at = (now: number): string | null =>
      reasonFor(
        { qty: 200, expiresTs: now + 1_000 },
        { now, spec, account: lost }
      )
    expect(at(midnight - 2_000)).toMatch(/loss today to \$25\.0/)
    expect(at(midnight)).toBeNull()
  })

  it("is not made up for by earlier profits", () => {
    const won = recordResult(
      filled(HUNDRED, "bid", 50, 10, { ticker: "TEST-2", ts: midnight }),
      "TEST-2",
      "yes",
      midnight
    )
    const context = {
      now: midnight,
      spec,
      account: won,
      limits: limits({ maxDailyLoss: 527_499 }),
    }
    expect(reasonFor({ expiresTs: midnight + 1_000 }, context)).toMatch(/today/)
  })

  it("ends the run once it is reached, and so does the total", () => {
    const now = midnight - 1_000
    const at = (daily: number, total: number, ts = now): string | null =>
      lossStop(lost, limits({ maxDailyLoss: daily, maxTotalLoss: total }), ts)
    expect(at(24_000_001, 24_000_001)).toBeNull()
    expect(at(24_000_000, 24_000_001)).toBe("daily_loss")
    expect(at(24_000_000, 24_000_001, midnight)).toBeNull()
    expect(at(24_000_001, 24_000_000, midnight)).toBe("total_loss")
    expect(at(NaN, 24_000_001)).toBe("daily_loss")
  })

  it("ends the run when nobody knows which day it is", () => {
    expect(lossStop(HUNDRED, DEFAULT_LIMITS, NaN)).toBe("daily_loss")
    expect(lossStop(HUNDRED, DEFAULT_LIMITS, NOW)).toBeNull()
  })

  it("ends the run when a limit or the books are missing or broken", () => {
    const now = midnight - 1_000
    for (const value of [undefined, NaN, Infinity, -1, "25000000", {}]) {
      const stopWith = (name: keyof RiskLimits): string | null =>
        lossStop(lost, { ...DEFAULT_LIMITS, [name]: value }, now)
      expect(stopWith("maxDailyLoss")).toBe("daily_loss")
      expect(stopWith("maxTotalLoss")).toBe("total_loss")
    }
    for (const value of [undefined, null, NaN, Infinity, 0.5, "-1", {}]) {
      const days = { "2026-12-28": value } as Account["days"]
      expect(lossStop({ ...lost, days }, DEFAULT_LIMITS, now)).toBe(
        "total_loss"
      )
    }
    const nothing = {} as Account
    expect(lossStop(nothing, DEFAULT_LIMITS, now)).toBe("total_loss")
    expect(lossStop(lost, DEFAULT_LIMITS, now)).toBeNull()
  })
})

describe("the fall from the best point", () => {
  const settled = (
    account: Account,
    ticker: string,
    cents: number,
    result: "yes" | "no"
  ): Account =>
    recordResult(
      filled(account, "bid", cents, 10, { ticker }),
      ticker,
      result,
      NOW
    )
  /** Won $6.00, then lost $2.35: $3.65 ahead and $2.35 below the best point. */
  const fallen = settled(
    settled(HUNDRED, "TEST-2", 40, "yes"),
    "TEST-3",
    23.5,
    "no"
  )
  const stopAt = (account: Account, maxDrawdown: unknown): string | null =>
    lossStop(account, { ...DEFAULT_LIMITS, maxDrawdown } as RiskLimits, NOW)

  it("ends the run exactly when the limit is reached, and not a millionth before", () => {
    expect([fallen.peak, fallen.days]).toEqual([
      6_000_000,
      { "2026-12-28": 3_650_000 },
    ])
    expect(stopAt(fallen, 2_350_001)).toBeNull()
    expect(stopAt(fallen, 2_350_000)).toBe("drawdown")
    expect(stopAt(fallen, 2_349_999)).toBe("drawdown")
    // The run is ahead, so neither of the other two limits has anything to say.
    const none = limits({ maxDailyLoss: 1, maxTotalLoss: 1 })
    expect(lossStop(fallen, none, NOW)).toBeNull()
  })

  it("is counted from the start for a run that was never ahead", () => {
    const lost = settled(HUNDRED, "TEST-2", 23.5, "no")
    expect(stopAt(lost, 2_350_001)).toBeNull()
    expect(stopAt(lost, 2_350_000)).toBe("drawdown")
  })

  it("ends the run at every step of the way down, and at none before", () => {
    const random = createRandom(31)
    const pick = (limit: number): number => Math.floor(random.uniform() * limit)
    let stops = 0
    for (let run = 0; run < 200; run++) {
      const maxDrawdown = (1 + pick(40)) * 100_000
      const all = limits({
        maxDrawdown,
        maxDailyLoss: 1_000 * DOLLAR,
        maxTotalLoss: 1_000 * DOLLAR,
      })
      let account = openAccount(1_000 * DOLLAR)
      let best = 0
      let total = 0
      for (let i = 0; i < 30; i++) {
        const cents = 1 + pick(99)
        const contracts = 1 + pick(3)
        const result = pick(100) < cents ? "yes" : "no"
        account = recordResult(
          filled(account, "bid", cents, contracts, { ticker: `TEST-${i}` }),
          `TEST-${i}`,
          result,
          NOW
        )
        total += (result === "yes" ? 100 - cents : -cents) * contracts * 10_000
        best = Math.max(best, total)
        const isDown = best - total >= maxDrawdown
        expect(lossStop(account, all, NOW)).toBe(isDown ? "drawdown" : null)
        if (isDown) stops++
      }
    }
    expect(stops).toBeGreaterThan(500)
  })

  it("ends the run when the limit or the best point is missing or broken", () => {
    for (const value of [undefined, NaN, Infinity, -1, "10000000", {}])
      expect(stopAt(fallen, value)).toBe("drawdown")
    const { maxDrawdown: _, ...without } = DEFAULT_LIMITS
    expect(lossStop(fallen, without as RiskLimits, NOW)).toBe("drawdown")

    const withPeak = (peak: unknown): Account =>
      ({ ...fallen, peak }) as Account
    // A best point below the start, or below where the books stand, is none.
    for (const peak of [
      undefined,
      null,
      NaN,
      "6000000",
      6e6 + 0.5,
      -1,
      3_649_999,
    ])
      expect(lossStop(withPeak(peak), DEFAULT_LIMITS, NOW)).toBe("drawdown")
    expect(lossStop(withPeak(3_650_000), DEFAULT_LIMITS, NOW)).toBeNull()
    const { peak: __, ...old } = fallen
    expect(lossStop(old as Account, DEFAULT_LIMITS, NOW)).toBe("drawdown")
  })

  it("says the total loss first when both are reached", () => {
    const lost = settled(HUNDRED, "TEST-2", 50, "no")
    const both = limits({ maxTotalLoss: 5 * DOLLAR, maxDrawdown: 5 * DOLLAR })
    expect(lossStop(lost, both, NOW)).toBe("total_loss")
    expect(lossStop(lost, limits({ maxDrawdown: 5 * DOLLAR }), NOW)).toBe(
      "drawdown"
    )
  })

  it("has a limit by default that a new run meets together with the total loss", () => {
    expect(DEFAULT_LIMITS.maxDrawdown).toBe(DEFAULT_LIMITS.maxTotalLoss)
  })
})

describe("a limit that the owner has not set", () => {
  const NONE = Object.fromEntries(
    Object.keys(DEFAULT_LIMITS).map((name) => [name, null])
  ) as unknown as RiskLimits

  it("holds nothing back", () => {
    // Refused at every one of the usual limits.
    const large = { qty: 5_000 * CONTRACT }
    const account = openAccount(10_000 * DOLLAR)
    const context = { account, quoteAgeMs: 60_000 }
    expect(reasonFor(large, { ...context, limits: DEFAULT_LIMITS })).not.toBe(
      null
    )
    expect(reasonFor(large, { ...context, limits: NONE })).toBeNull()
  })

  it("does not lift the others", () => {
    const large = { qty: 11 * CONTRACT }
    const account = openAccount(10_000 * DOLLAR)
    expect(
      reasonFor(large, { account, limits: { ...NONE, maxOrderContracts: 10 } })
    ).toBe("The order is for 11 contracts. The limit is 10.")
  })

  it("lets an order of exactly the most contracts through, when that is a part of one", () => {
    // As floats, 0.29 x 100 and 1.13 x 100 are a hair less than 29 and 113.
    const limited = (qty: number, maxOrderContracts: number) =>
      reasonFor({ qty }, { limits: { ...NONE, maxOrderContracts } })
    expect(limited(29, 0.29)).toBeNull()
    expect(limited(113, 1.13)).toBeNull()
    expect(limited(30, 0.29)).toBe(
      "The order is for 0.30 contracts. The limit is 0.29."
    )
  })

  it("is named with the size of the order, with a comma for thousands and decimals only when it is not whole", () => {
    const sized = (qty: number, maxOrderContracts: number) =>
      reasonFor(
        { qty },
        {
          account: openAccount(100_000 * DOLLAR),
          limits: { ...NONE, maxOrderContracts },
        }
      )
    expect(sized(11_144 * CONTRACT, 5_000)).toBe(
      "The order is for 11,144 contracts. The limit is 5,000."
    )
    expect(sized(1_050, 10)).toBe(
      "The order is for 10.50 contracts. The limit is 10."
    )
  })

  it("never lets an order cost more than there is", () => {
    const account = openAccount(DOLLAR)
    expect(
      reasonFor({ qty: 100 * CONTRACT }, { account, limits: NONE })
    ).toContain("in cash does not cover this order")
  })

  it("ends no run", () => {
    const lost = openAccount(1_000 * DOLLAR, {
      days: { [newYorkDay(NOW)]: -900 * DOLLAR },
      peak: 0,
    })
    expect(lossStop(lost, NONE, NOW)).toBeNull()
    expect(lossStop(lost, { ...NONE, maxDailyLoss: 60 * DOLLAR }, NOW)).toBe(
      "daily_loss"
    )
    expect(lossStop(lost, { ...NONE, maxDrawdown: 60 * DOLLAR }, NOW)).toBe(
      "drawdown"
    )
  })

  it("is not the same as one that is missing", () => {
    const { maxOpenLoss: _gone, ...rest } = NONE
    expect(reasonFor({}, { limits: rest as RiskLimits })).toMatch(
      /missing or not a number/
    )
  })
})
