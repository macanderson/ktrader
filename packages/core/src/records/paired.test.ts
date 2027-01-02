import { describe, expect, it } from "vitest"

import { normSf } from "../math/normal"
import { createRandom } from "../math/random"
import { CENT, CONTRACT } from "../units"
import { pairedOf, windowsNeeded } from "./paired"
import type { PacedBot } from "./paired"
import { runOf, SERIES, START, WEEK, WINDOW } from "./testing-runs"
import type { Bought } from "./testing-runs"

const turn = (at: number) => ({
  ticker: `${SERIES}-W${at}-00`,
  turn: START + at * WINDOW + 840_000,
})
const windows = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, n) => turn(from + n))

const bot = (
  id: string,
  bought: readonly Bought[],
  turns = windows(0, 10)
): PacedBot => ({ runs: [runOf(id, bought)], turns })
const paired = (
  fast: readonly Bought[],
  slow: readonly Bought[],
  turns = windows(0, 10)
) => pairedOf(bot("f", fast, turns), bot("s", slow, turns), WEEK)

/** Ten contracts of YES: at 80 cents they make $2 or lose $8. */
const buys = (at: number, more: Partial<Bought> = {}): Bought => ({
  ...{ at, offer: 80, paid: 80, result: "yes" },
  ...more,
})
const DOLLARS = 1_000_000

describe("two paces on the same windows", () => {
  it("compares whole windows, also those in which one or none of them traded", () => {
    const answer = paired(
      [buys(0, { paid: 78 }), buys(1), buys(2, { result: "no" })],
      [buys(0), buys(3)]
    )
    expect(answer).toMatchObject({
      ...{ windows: 10, moments: 10, waiting: 0, both: 1 },
      onlyFast: { windows: 2, net: 2 * DOLLARS - 8 * DOLLARS },
      onlySlow: { windows: 1, net: 2 * DOLLARS },
      fast: { bought: 3, net: -3.8 * DOLLARS, fall: 8 * DOLLARS },
      slow: { bought: 2, net: 4 * DOLLARS, fall: 0, price: 80 * CENT },
    })
    // -$7.80 over ten windows.
    expect(answer.difference?.average).toBe(-0.78 * DOLLARS)
  })

  it("leaves out a window that one of them did not watch, and one that waits for its result", () => {
    const fast = bot("f", [buys(0), buys(1), buys(8)], windows(0, 9))
    const slow = bot("s", [buys(1, { result: undefined })], windows(1, 10))
    expect(pairedOf(fast, slow, WEEK)).toMatchObject({
      ...{ windows: 7, waiting: 1, both: 0 },
      onlyFast: { windows: 1 },
      fast: { bought: 1, net: 2 * DOLLARS },
    })
  })

  it("counts no window that closes after the span, where its trades are not in it either", () => {
    const turns = windows(0, 4)
    const upTo = (toTs: number) =>
      pairedOf(bot("f", [buys(2)], turns), bot("s", [], turns), {
        ...{ fromTs: START, toTs },
      })
    // The third closes at this very moment, and the next span has it.
    expect(upTo(START + 3 * WINDOW)).toMatchObject({
      ...{ windows: 2, moments: 2, waiting: 0, fast: { bought: 0 } },
    })
    // The fourth is still open.
    expect(upTo(START + 3 * WINDOW + 60_000)).toMatchObject({
      ...{ windows: 3, moments: 3, waiting: 0, fast: { bought: 1 } },
    })
  })

  it("says what was asked for and what was got, and the stake and the fees", () => {
    const { fast } = paired(
      [buys(0, { fee: 1 }), buys(1, { paid: null }), buys(2, { paid: 90 })],
      []
    )
    expect(fast).toMatchObject({
      ...{ asked: 3, bought: 2, orders: 3 },
      ...{ contractsAsked: 30 * CONTRACT, contracts: 20 * CONTRACT },
      ...{ price: 85 * CENT, stake: 8.5 * DOLLARS, fees: 0.1 * DOLLARS },
    })
  })

  it("says nothing about a difference while there is none", () => {
    expect(paired([buys(0)], [buys(0)]).difference).toBeNull()
    expect(paired([buys(0)], [], windows(0, 1)).difference).toBeNull()
    expect(paired([], [], [])).toMatchObject({
      ...{ windows: 0, difference: null },
      fast: { price: null, stake: null },
    })
  })

  it("takes windows that close together for one observation", () => {
    const same = [0, 1, 2, 3].map((at) => buys(at, { paid: at < 2 ? 70 : 82 }))
    const apart = paired(
      same,
      [0, 1, 2, 3].map((at) => buys(at))
    )
    // The same trades, but the first two closed in one quarter, and so did the last two.
    const together = windows(0, 10).map(({ ticker }, n) => ({
      ...{ ticker, turn: START + Math.floor(n / 2) * WINDOW },
    }))
    const joined = paired(
      same,
      [0, 1, 2, 3].map((at) => buys(at)),
      together
    )
    expect(joined.moments).toBe(5)
    expect(joined.difference?.average).toBe(apart.difference?.average)
    expect(joined.difference!.margin).toBeGreaterThan(apart.difference!.margin)
  })
})

describe("the number of windows of a test", () => {
  it("is as many as it takes to get over the bar as often as promised", () => {
    const [spread, above] = [10, 0.5]
    const needed = windowsNeeded({ spread, above })
    expect(needed).toBe(2_474)
    // The bar is passed when the average ends 1.645 errors above it.
    const error = spread / Math.sqrt(needed)
    expect(normSf(1.6449 - above / error)).toBeCloseTo(0.8, 3)
    expect(windowsNeeded({ spread, above, power: 0.9 })).toBeGreaterThan(needed)
    expect(windowsNeeded({ spread, above: 1 })).toBeCloseTo(needed / 4, -1)
  })

  it("does not answer a question without a difference", () => {
    expect(() => windowsNeeded({ spread: 1, above: 0 })).toThrow()
    expect(() => windowsNeeded({ spread: 0, above: 1 })).toThrow()
  })

  it("keeps luck as rare as it says when the pace is worth nothing", () => {
    const random = createRandom(7)
    const turns = windows(0, 60)
    let ahead = 0
    for (let n = 0; n < 200; n++) {
      const fast = turns.map((_, at) =>
        buys(at, {
          paid: 50,
          offer: 50,
          result: random.uniform() < 0.5 ? "yes" : "no",
        })
      )
      const slow = turns.map((_, at) =>
        buys(at, {
          paid: 50,
          offer: 50,
          result: random.uniform() < 0.5 ? "yes" : "no",
        })
      )
      const { difference } = paired(fast, slow, turns)
      if (difference!.atLeast > 0) ahead++
      expect(difference!.atLeast > 0).toBe(difference!.luck < 0.05)
    }
    expect(ahead).toBeGreaterThan(2)
    expect(ahead).toBeLessThan(20)
  })
})
