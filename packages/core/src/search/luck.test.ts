import { describe, expect, it } from "vitest"

import { createRandom } from "../math/random"
import { barOfTries, effectiveTries, heightOf, luckMeter } from "./luck"
import type { Score } from "./score"

const DAYS = 120

/** A rule that earns nothing on average: 100 contracts a day. */
function worthless(draw: () => number): Score {
  const pnlOf = Float64Array.from({ length: DAYS }, () => 1e6 * draw())
  const qtyOf = new Float64Array(DAYS).fill(10_000)
  return {
    ...{ trades: 100 * DAYS, wins: 50 * DAYS, losses: 50 * DAYS, days: DAYS },
    ...{ qty: 10_000 * DAYS, squares: 1e4 * 100 * DAYS, worstLoss: 5_000 },
    paid: 0,
    pnl: pnlOf.reduce((sum, one) => sum + one, 0),
    pnlOf,
    qtyOf,
  }
}

const measure = (rules: readonly Score[], before: number[] = []): number[] => {
  const meter = luckMeter({ from: 0, to: DAYS }, 5, before)
  for (const rule of rules) meter.add(rule)
  return meter.maxima()
}
const triesOf = (rules: readonly Score[]): number =>
  effectiveTries(heightOf(measure(rules)))

describe("how many tries a round is worth", () => {
  const random = createRandom(11)
  const strangers = Array.from({ length: 200 }, () =>
    worthless(() => random.normal())
  )
  const [first] = strangers

  it("is near their number for rules that have nothing to do with each other", () => {
    expect(triesOf(strangers)).toBeGreaterThan(70)
    expect(triesOf(strangers)).toBeLessThan(600)
  })

  it("is that of one rule for 200 copies of it", () => {
    if (!first) throw new Error("There is no rule.")
    expect(triesOf(strangers.map(() => first))).toBe(triesOf([first]))
    expect(triesOf([first])).toBeLessThan(4)
  })

  it("does not depend on where a round was cut", () => {
    const half = measure(strangers.slice(0, 90))
    expect(measure(strangers.slice(90), half)).toEqual(measure(strangers))
  })

  it("does not fall when a rule is added", () => {
    const some = measure(strangers.slice(0, 50))
    measure(strangers).forEach((one, draw) =>
      expect(one).toBeGreaterThanOrEqual(some[draw] ?? 0)
    )
  })

  it("does not ask what a rule earned, only how it varied", () => {
    if (!first) throw new Error("There is no rule.")
    const more = first.pnlOf.map((one) => one + 3e6)
    const better: Score = { ...first, pnlOf: more, pnl: first.pnl + 3e6 * DAYS }
    expect(heightOf(measure([better]))).toBeCloseTo(
      heightOf(measure([first])),
      1
    )
  })
})

describe("the bar of so many tries", () => {
  it("is the one-sided 5% for a single try, and rises", () => {
    expect(barOfTries(1)).toBeCloseTo(1.645, 3)
    expect(barOfTries(1_000)).toBeCloseTo(3.88, 2)
    expect(barOfTries(100_000)).toBeCloseTo(4.89, 2)
  })

  it("gives back the tries that it was made of", () => {
    expect(effectiveTries(barOfTries(5_000))).toBeCloseTo(5_000, 0)
  })
})
