/**
 * A turn that bids first, on a clock that only moves when a test says so: what
 * becomes of the rest when the bot could not look or could not send while the bid
 * was over. How the orders travel to an exchange is in `order-styles.test.ts`.
 */
import type { Order } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { bench, market, ruleWith } from "./testing/bench"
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
