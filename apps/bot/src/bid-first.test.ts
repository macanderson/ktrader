/**
 * A turn that bids first, on a clock that only moves when a test says so: what
 * becomes of the rest when the bot could not look or could not send while the bid
 * was over. How the orders travel to an exchange is in `order-styles.test.ts`.
 */
import type { Order, Rule } from "@ktrader/core"
import { DOLLAR, PAPER_LIMITS } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { bench, market, OPEN, ruleWith } from "./testing/bench"
import type { Bench } from "./testing/bench"
import type { Trader, TraderOptions } from "./trader"

const T = market().ticker
/** Buys a contract a minute when the odds beat its price: for 5 seconds at the best bid, then at once for up to 10 cents more. */
const RULE = ruleWith({
  every: 60,
  maxEntries: 13,
  entry: { kind: "edge", minEdge: 1, odds: "model" },
  order: { kind: "take", maxSlippage: 10, bidFirst: 5 },
})

/** Fresh prices of 48 and 50 cents, and a look, every half second. */
async function goOn(desk: Bench, seconds: number): Promise<void> {
  for (let left = seconds * 2; left > 0; left--) {
    desk.quote(T, 48, 50)
    await desk.run(500)
  }
}

/** A bot whose bid of 48 cents for YES has just gone out. */
async function withBid(
  optionsAt: (now: number) => Partial<TraderOptions> = () => ({})
): Promise<{ desk: Bench; trader: Trader; bid: Order }> {
  const desk = bench()
  const trader = desk.trader("a", optionsAt(desk.now))
  desk.list(market())
  desk.setOdds(T, 0.7)
  desk.quote(T, 48, 50)
  await desk.arm(RULE)
  for (let i = 0; i < 120 && ordersOf(trader).length === 0; i++)
    await goOn(desk, 0.5)
  const [bid] = ordersOf(trader)
  if (!bid) throw new Error("No bid went out.")
  expect(bid).toMatchObject({ book: "bid", price: 4_800, postOnly: true })
  return { desk, trader, bid }
}

const ordersOf = (trader: Trader): Order[] =>
  Object.values(trader.state?.ledger ?? {}).map(({ order }) => order)
/** The orders for what the bid left, with their seconds after the bid. */
const restOf = (trader: Trader, bid: Order) =>
  ordersOf(trader)
    .filter(({ postOnly }) => !postOnly)
    .map(({ price, qty, filledQty, createdTs }) => ({
      price,
      qty,
      filledQty,
      after: (createdTs - bid.createdTs) / 1_000,
    }))

describe("what the bid of a turn left", () => {
  it("is bought when the bid is over", async () => {
    const { desk, trader, bid } = await withBid()
    await goOn(desk, 8)
    const [rest, ...more] = restOf(trader, bid)
    expect(rest).toMatchObject({ price: 6_000, qty: 100, filledQty: 100 })
    expect(rest?.after).toBeGreaterThanOrEqual(5)
    expect(rest?.after).toBeLessThanOrEqual(6)
    expect(more).toEqual([])
  })

  it("is not bought by a bot that was started again long after", async () => {
    // Its shift ends while the bid is out.
    const { desk, trader, bid } = await withBid((now) => ({
      shiftEndsTs: now + 2_000,
    }))
    await goOn(desk, 10)
    desk.kill(trader)
    desk.setOdds(T, 0.2)
    // Nobody trades for a while, and the next process takes over in the middle of the turn.
    await goOn(desk, 20)
    const next = desk.trader("b")
    desk.list(market())
    await goOn(desk, 15)
    expect(ordersOf(next)).toMatchObject([{ clientId: bid.clientId }])
    expect(next.state?.rules[T]).toMatchObject({ attempt: null, entries: 0 })
  })

  it("is not bought once the coin's index is back long after", async () => {
    let isAway = false
    const { desk, trader, bid } = await withBid(() => ({
      seriesProblem: () => (isAway ? "The index is away." : null),
    }))
    isAway = true
    desk.setOdds(T, 0.2)
    await goOn(desk, 35)
    isAway = false
    await goOn(desk, 10)
    expect(ordersOf(trader)).toMatchObject([{ clientId: bid.clientId }])
    expect(trader.state?.rules[T]).toMatchObject({ attempt: null, entries: 0 })
  })

  describe("while the exchange says nothing about our orders", () => {
    /** The bid runs out, and for `seconds` around its end nothing new can be sent. */
    const without = async (seconds: number) => {
      const { desk, trader, bid } = await withBid()
      await goOn(desk, 4)
      let problem: string | null = "There is no news about our own orders."
      const [gateway] = desk.gateways
      if (!gateway) throw new Error("No gateway was opened.")
      Object.defineProperty(gateway, "problem", { get: () => problem })
      await goOn(desk, seconds)
      expect(restOf(trader, bid)).toEqual([])
      problem = null
      await goOn(desk, 5)
      return { desk, trader, rest: restOf(trader, bid) }
    }

    it("waits, and is bought as soon as there is news", async () => {
      const { trader, rest } = await without(3)
      expect(rest).toMatchObject([{ price: 6_000, qty: 100, filledQty: 100 }])
      expect(rest[0]?.after).toBeLessThanOrEqual(8)
      expect(trader.state?.rules[T]).toMatchObject({
        attempt: null,
        entries: 1,
      })
    })

    it("is given up when that takes longer than a turn may be late", async () => {
      const { trader, rest } = await without(8)
      expect(rest).toEqual([])
      expect(trader.state?.rules[T]).toMatchObject({
        attempt: null,
        entries: 0,
      })
    })
  })
})

describe("the measure of a turn that bids first", () => {
  /** The owner lets a market lose half a cent at most, so no order leaves. */
  const TIGHT = { ...PAPER_LIMITS, maxMarketLoss: 0.005 * DOLLAR }
  const settled = async (desk: Bench, trader: Trader) => {
    desk.list(market({ status: "settled", result: "yes" }))
    await desk.run(3_000)
    expect(trader.state?.edge.signals).toEqual({})
    return Object.values(trader.state?.edge.tallies ?? {})
  }
  /** YES at 50¢ with a fee of 1.75¢, for odds of 70%. */
  const ONE_CONTRACT = { contracts: 1, expectedMoney: 182_500 }
  /** A bot whose bid the limit has just refused, with the signal noted as unbought. */
  async function refused(start?: number) {
    const desk = bench(start)
    const trader = desk.trader("a")
    desk.list(market())
    desk.setOdds(T, 0.7)
    desk.quote(T, 48, 50)
    await desk.arm(RULE, { limits: TIGHT })
    for (let i = 0; i < 120 && !trader.state?.edge.signals[T]; i++)
      await goOn(desk, 0.5)
    return { desk, trader }
  }

  it("counts one contract at the offer when no order leaves, however often the turn asks", async () => {
    const { desk, trader } = await refused()
    await goOn(desk, 20)
    expect(ordersOf(trader)).toEqual([])
    expect(trader.state?.edge.signals[T]).toHaveLength(1)
    const [edge, ...more] = await settled(desk, trader)
    expect(edge).toMatchObject({ ...ONE_CONTRACT, madeMoney: 482_500 })
    expect(more).toEqual([])
  })

  it("counts the order alone when one leaves after the bid was refused", async () => {
    // The bot reads its owner's settings every five seconds. From this start on it does so between the two tries of the turn.
    const { desk, trader } = await refused(OPEN + 54_600)
    await desk.control({ limits: PAPER_LIMITS })
    await goOn(desk, 12)
    expect(ordersOf(trader)).toMatchObject([
      { postOnly: false, price: 6_000, filledQty: 100 },
    ])
    expect(await settled(desk, trader)).toMatchObject([ONE_CONTRACT])
  })
})

describe("a bid that stands one price step below the offer", () => {
  /** Two contracts a turn, for 5 seconds at one step below the offer, then at once for up to 10 cents more. */
  const BELOW = ruleWith({
    every: 60,
    maxEntries: 13,
    size: { kind: "contracts", contracts: 2 },
    order: {
      kind: "take",
      maxSlippage: 10,
      bidFirst: 5,
      bidAt: "below_offer",
    },
  })
  /** The prices of the turn: a bid of 49 cents stands alone between them. */
  const WIDE = [46, 50] as const

  async function goOnAt(
    desk: Bench,
    seconds: number,
    [low, high]: readonly [number, number] = WIDE
  ): Promise<void> {
    for (let left = seconds * 2; left > 0; left--) {
      desk.quote(T, low, high)
      await desk.run(500)
    }
  }
  /** A paper bot whose bid of 49 cents has just gone out. */
  async function bidding(
    optionsAt: (now: number) => Partial<TraderOptions> = () => ({}),
    { start, rule = BELOW }: { start?: number; rule?: Rule } = {}
  ): Promise<{ desk: Bench; trader: Trader; bid: Order }> {
    const desk = bench(start)
    const trader = desk.trader("a", optionsAt(desk.now))
    desk.list(market())
    desk.setOdds(T, 0.7)
    desk.quote(T, ...WIDE)
    await desk.arm(rule)
    for (let i = 0; i < 120 && ordersOf(trader).length === 0; i++)
      await goOnAt(desk, 0.5)
    const [bid] = ordersOf(trader)
    if (!bid) throw new Error("No bid went out.")
    expect(bid).toMatchObject({ price: 4_900, qty: 200, postOnly: true })
    return { desk, trader, bid }
  }
  /** Somebody sells YES at 49 cents. */
  const sell = (desk: Bench, contracts: number): void =>
    desk.feed({
      type: "prints",
      prints: [
        {
          id: `sale-${desk.now}`,
          ticker: T,
          ts: desk.now,
          price: 4_900,
          qty: contracts * 100,
          taker: "no",
          block: false,
        },
      ],
    })

  it("is first in its line on paper, and what it did not buy is bought at once", async () => {
    const { desk, trader, bid } = await bidding()
    await goOnAt(desk, 2)
    // Nobody else bids 49 cents, so the first contract sold there is the bot's.
    sell(desk, 1)
    await goOnAt(desk, 8)
    expect(ordersOf(trader)).toMatchObject([
      { clientId: bid.clientId, filledQty: 100, avgPrice: 4_900, fees: 0 },
      { price: 6_000, qty: 100, filledQty: 100, avgPrice: 5_000 },
    ])
    expect(restOf(trader, bid)[0]?.after).toBeGreaterThanOrEqual(5)
    expect(trader.state?.rules[T]).toMatchObject({ attempt: null, entries: 1 })
    expect(trader.state?.account.positions[T]).toMatchObject({ qty: 200 })
  })

  it("is what counts in the measure when a limit keeps the rest from leaving", async () => {
    const { desk, trader, bid } = await bidding(undefined, {
      // The bot reads its owner's settings every five seconds. From this start on it does so while the bid is out.
      start: OPEN + 57_000,
      rule: { ...BELOW, entry: { kind: "edge", minEdge: 1, odds: "model" } },
    })
    await desk.control({
      limits: { ...PAPER_LIMITS, maxMarketLoss: 0.005 * DOLLAR },
    })
    await goOnAt(desk, 2)
    sell(desk, 1)
    await goOnAt(desk, 8)
    expect(ordersOf(trader)).toMatchObject([
      { clientId: bid.clientId, filledQty: 100 },
    ])
    expect(trader.state?.edge.signals).toEqual({})
    expect(Object.values(trader.state?.edge.open[T] ?? {})).toMatchObject([
      { ids: [bid.clientId], qty: 100 },
    ])
  })

  it("is over on paper when it bought everything", async () => {
    const { desk, trader } = await bidding()
    await goOnAt(desk, 2)
    sell(desk, 2)
    await goOnAt(desk, 8)
    expect(ordersOf(trader)).toMatchObject([{ filledQty: 200, fees: 0 }])
    expect(trader.state?.rules[T]).toMatchObject({ attempt: null, entries: 1 })
  })

  it("is followed by the rest of its turn in the next process, when that one is there in time", async () => {
    // The first process hands over two seconds after its start, while the bid is out.
    const { desk, trader, bid } = await bidding((now) => ({
      shiftEndsTs: now + 2_000,
    }))
    const next = desk.trader("b")
    desk.list(market())
    await goOnAt(desk, 12)
    expect(trader.isGone).toBe(true)
    const [first, ...rest] = ordersOf(next)
    expect(first).toMatchObject({ clientId: bid.clientId, price: 4_900 })
    expect(rest).toMatchObject([{ price: 6_000, postOnly: false }])
    expect((first?.filledQty ?? 0) + (rest[0]?.filledQty ?? 0)).toBe(200)
    expect(next.state?.rules[T]).toMatchObject({ attempt: null, entries: 1 })
  })
})
