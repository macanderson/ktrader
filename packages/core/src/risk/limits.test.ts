import { describe, expect, it } from "vitest"

import { DEFAULT_LIMITS } from "../bot"
import type { Fill, Order, OrderRequest, RiskLimits } from "../orders"
import { CLOSE, market, orderWith, requestWith, viewWith } from "../sim/testing"
import { CONTRACT, DOLLAR } from "../units"
import { flatPosition, openAccount, recordFill, recordResult } from "./account"
import type { Account } from "./account"
import {
  checkOrder,
  combineLimits,
  lossStop,
  MAX_ORDER_LIFE_MS,
} from "./limits"
import type { OrderContext } from "./limits"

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

describe("an order that is wrong in itself", () => {
  it.each<[string, Partial<OrderRequest>, RegExp]>([
    ["no id", { clientId: "" }, /usable id/],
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
      "maxOrdersPerMinute",
      2,
      3,
      "2 orders went out in the last minute. The limit is 2.",
      {},
      { sentTimes: [NOW - 60_000, NOW - 59_999, NOW] },
    ],
    [
      "maxOpenOrders",
      1,
      2,
      "There are already 1 open orders. The limit is 1.",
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
      for (const value of [undefined, null, NaN, Infinity, -1, "10"]) {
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

  it("does not stop the second of two quotes, because only one of them can lose", () => {
    // The limits may have been lowered since the first one went out.
    const tight = limits({ maxMarketLoss: 0, maxOpenLoss: 0, maxDailyLoss: 0 })
    const orders = [orderWith({ clientId: "other" })]
    const offer = { book: "ask", price: 5_200 } as const
    expect(reasonFor(offer, { orders, limits: tight })).toBeNull()
    expect(reasonFor(offer, { limits: tight })).not.toBeNull()
  })

  it("needs the money to be there", () => {
    const at = (cash: number): string | null =>
      reasonFor({}, { account: openAccount(cash) })
    expect(at(527_500)).toBeNull()
    expect(at(527_499)).toBe(
      "$0.53 in cash does not cover this order and the others that are open."
    )
    // What is held was paid for already.
    const holding = (cash: number): string | null =>
      reasonFor({}, { account: filled(openAccount(cash), "bid", 50, 5) })
    expect(holding(2_500_000 + 527_500)).toBeNull()
    expect(holding(2_500_000 + 527_499)).toMatch(/does not cover/)
  })

  it("does not trade on fees it does not know", () => {
    const flat = market({ fees: { kind: "flat", multiplier: 1 } })
    const double = market({ fees: { kind: "quadratic", multiplier: 2 } })
    for (const spec of [flat, double])
      expect(reasonFor({}, { spec })).toMatch(/fees .* not known/)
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
})

describe("two sets of limits", () => {
  it("become the stricter of each pair", () => {
    for (const name of Object.keys(DEFAULT_LIMITS)) {
      const stricter = name === "minSecondsToClose" ? 1_000 : 1
      const strict = limits({ [name]: stricter })
      expect(combineLimits(DEFAULT_LIMITS, strict)).toEqual(strict)
      expect(combineLimits(strict, DEFAULT_LIMITS)).toEqual(strict)
    }
  })

  it("stay broken when one of them is", () => {
    const broken = limits({ maxOpenLoss: NaN })
    const both = combineLimits(DEFAULT_LIMITS, broken)
    expect(reasonFor({}, { limits: both })).toMatch(/missing or not a number/)
  })
})
