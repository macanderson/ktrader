/** From an exchange's price to an order at Kalshi, put together from two halves. */
import { describe, expect, it } from "vitest"

import type { OrderLineTimes } from "../bot"

import { FEWEST, reactionOf } from "./reaction"
import type { HeardFrame } from "./reaction"

const NOON = Date.UTC(2026, 0, 5, 12)

const frame = (waitMs: number, lateMs = 0, clockGapMs = 0): HeardFrame => ({
  ...{ ts: NOON, lateMs, waitMs, clockGapMs },
})
/** An order that left `sent` after its look, and came to Kalshi and back `there` and `back` later. */
const order = (sent: number, there: number, back = there): OrderLineTimes => ({
  lookTs: NOON,
  sentTs: NOON + sent,
  exchangeTs: NOON + sent + there,
  answeredTs: NOON + sent + there + back,
})
const times = <T>(n: number, one: (n: number) => T): T[] =>
  Array.from({ length: n }, (_, at) => one(at))

/** The middle and the slowest tenth of plain numbers, by sorting them. */
const plainly = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  return {
    middleMs: sorted[Math.ceil(sorted.length / 2) - 1]!,
    slowMs: sorted[sorted.length - Math.ceil(sorted.length / 10)]!,
  }
}

describe("the reaction time", () => {
  it("adds every sample to every order, which is not the sum of the middles", () => {
    // Every third is slow, in both halves. Of the sums more than half have a slow part.
    const waits = times(21, (n) => (n % 3 === 0 ? 100 : 0))
    const ways = times(24, (n) => (n % 3 === 0 ? 200 : 10))
    const { whole, parts } = reactionOf(
      waits.map((wait) => frame(wait)),
      ways.map((way) => order(0, way))
    )
    const sums = waits.flatMap((wait) => ways.map((way) => wait + way))
    expect(whole).toMatchObject(plainly(sums))
    expect(whole?.middleMs).toBe(110)
    expect(parts.waitForLook?.middleMs).toBe(0)
    expect(parts.orderToExchange?.middleMs).toBe(10)
  })

  it("counts the time in which the thread was busy before it heard the price", () => {
    const { whole, parts } = reactionOf(
      times(FEWEST, () => frame(3, 40)),
      times(FEWEST, () => order(5, 20))
    )
    expect(whole).toMatchObject({ middleMs: 68, slowMs: 68 })
    expect(parts).toMatchObject({
      threadLate: { count: FEWEST, middleMs: 40 },
      waitForLook: { count: FEWEST, middleMs: 3 },
      lookToOrder: { count: FEWEST, middleMs: 5 },
      orderToExchange: { count: FEWEST, middleMs: 20 },
    })
  })

  it("has limits that hold whichever samples go with whichever orders", () => {
    // Made up, without a pattern that both share.
    const n = 30
    const waits = times(n, (at) => (at * at * 7) % 53)
    const ways = times(n, (at) => (at * 11) % 47)
    const { whole } = reactionOf(
      waits.map((wait) => frame(wait)),
      // No way back, so that nothing but the pairing is open.
      ways.map((way) => order(way, 0))
    )
    if (!whole) throw new Error("There is no number.")
    const [up, down] = [
      (a: number, b: number) => a - b,
      (a: number, b: number) => b - a,
    ]
    const pairings = [
      ...times(n, (by) => ways.map((_, at) => ways[(at + by) % n]!)),
      [...ways].sort(up),
      [...ways].sort(down),
    ]
    const orders = [waits, [...waits].sort(up)]
    for (const ways of pairings)
      for (const waits of orders) {
        const one = plainly(waits.map((wait, at) => wait + ways[at]!))
        for (const key of ["middleMs", "slowMs"] as const) {
          expect(one[key]).toBeGreaterThanOrEqual(whole.atLeast[key])
          expect(one[key]).toBeLessThanOrEqual(whole.atMost[key])
        }
      }
    // They say something: not from the fastest pair to the slowest one, 98 apart.
    expect(whole.atLeast.slowMs).toBeGreaterThan(40)
    expect(whole.atMost.middleMs).toBeLessThan(75)
  })

  it("lets the limits reach from when an order left until it was answered, whatever the clocks say", () => {
    const { whole } = reactionOf(
      times(FEWEST, () => frame(0)),
      times(FEWEST, () => order(10, 5, 30))
    )
    expect(whole).toEqual({
      ...{ middleMs: 15, slowMs: 15 },
      atLeast: { middleMs: 10, slowMs: 10 },
      atMost: { middleMs: 45, slowMs: 45 },
    })
  })

  it("moves a time of Kalshi that cannot be to the nearest that can, and counts it", () => {
    const early = { ...order(10, 0, 30), exchangeTs: NOON - 500 }
    const late = { ...order(10, 0, 30), exchangeTs: NOON + 900 }
    const { parts, misdated, orders } = reactionOf(
      [],
      [early, late, order(10, 7)]
    )
    expect(parts.orderToExchange).toEqual({ count: 3, middleMs: 7, slowMs: 30 })
    expect({ misdated, orders }).toEqual({ misdated: 2, orders: 3 })
  })

  it.each([
    [FEWEST - 1, FEWEST],
    [FEWEST, FEWEST - 1],
    [0, 0],
  ])("has no number from %i samples and %i orders", (frames, orders) => {
    const found = reactionOf(
      times(frames, () => frame(1)),
      times(orders, () => order(1, 1))
    )
    expect(found).toMatchObject({ frames, orders, whole: null })
  })

  it("leaves out orders that do not say enough", () => {
    const { lookTs: _, ...older } = order(5, 5)
    const { exchangeTs: __, ...onPaper } = order(8, 5)
    const { answeredTs: ___, ...unanswered } = order(8, 5)
    // The clock was set back between the look and the order.
    const back = { ...order(0, 5), lookTs: NOON + 50 }
    const found = reactionOf([], [older, onPaper, unanswered, back])
    expect(found.orders).toBe(0)
    expect(found.parts.lookToOrder).toEqual({
      ...{ count: 2, middleMs: 8, slowMs: 8 },
    })
  })

  it("says how far Kalshi's clock was from the server's", () => {
    const frames = [-3, 2, 400].map((gap) => frame(0, 0, gap))
    expect(reactionOf(frames, []).clockGapMs).toBe(2)
    expect(reactionOf([], []).clockGapMs).toBeNull()
  })
})
