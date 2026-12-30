import { describe, expect, it } from "vitest"

import type { BacktestStats, BacktestTrade } from "./backtest"
import { normCdf } from "./math/normal"
import { judge, neededT, summarize } from "./sim/stats"
import { OPEN } from "./sim/testing"
import { createRandom } from "./testing/random"
import {
  errorsForTries,
  standardError,
  triesBar,
  verdictAfterTries,
} from "./tries"

const DAY = 86_400_000

/** One contract that made or lost this many cents on that day. */
const trade = (day: number, cents: number): BacktestTrade => ({
  ticker: `TEST-${day}`,
  side: "yes",
  entryTs: OPEN + day * DAY,
  entryPrice: 5_000,
  exitTs: OPEN + day * DAY + 60_000,
  exitPrice: 5_000 + cents * 100,
  exit: "result",
  qty: 100,
  fees: 0,
  pnl: cents * 10_000,
  waited: false,
})

/** Forty days around an average of `cents` a contract. */
function statsAround(cents: number, seed = 1): BacktestStats {
  const random = createRandom(seed)
  return summarize(
    Array.from({ length: 40 }, (_, day) =>
      trade(day, cents + 6 * random.normal())
    )
  )
}

describe("errorsForTries", () => {
  it("gives the usual two for one try, and more with every try after", () => {
    const table: [tries: number, errors: number][] = [
      [1, 1.96],
      [2, 2.24],
      [3, 2.39],
      [5, 2.58],
      [10, 2.81],
      [20, 3.02],
      [50, 3.29],
    ]
    for (const [tries, errors] of table)
      expect(errorsForTries(tries)).toBeCloseTo(errors, 2)
  })

  it("is the point that leaves one in twenty over all tries, both ways", () => {
    for (const tries of [1, 4, 17, 300, 12_345]) {
      const outside = 2 * (1 - normCdf(errorsForTries(tries)))
      expect(outside * tries).toBeCloseTo(0.05, 6)
    }
  })

  it("never comes down as tries are added", () => {
    let before = 0
    for (let tries = 1; tries <= 2_000; tries++) {
      const errors = errorsForTries(tries)
      expect(errors).toBeGreaterThan(before)
      before = errors
    }
  })

  it("refuses a count that is not a whole number from one up", () => {
    for (const tries of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => errorsForTries(tries)).toThrow(/at least one/)
  })
})

describe("standardError", () => {
  it("is the error the t-value was worked out with", () => {
    const stats = statsAround(2)
    expect(stats.t).not.toBe(0)
    expect(standardError(stats)).toBeCloseTo(stats.net / stats.t, 9)
  })

  it("is the same whether the rule made money or lost it", () => {
    const lost = statsAround(-3)
    expect(lost.net).toBeLessThan(0)
    expect(standardError(lost)).toBeGreaterThan(0)
    expect(standardError(lost)).toBeCloseTo(lost.net / lost.t, 9)
  })

  it("is read from the margin when the average is exactly zero", () => {
    const flat = summarize([
      trade(0, 5),
      trade(1, -5),
      trade(2, 5),
      trade(3, -5),
    ])
    expect(flat).toMatchObject({ net: 0, t: 0, days: 4 })
    const error = standardError(flat)
    // Four days of plus and minus five cents: a spread of 5.77 ¢, over the root of four.
    expect(error).toBeCloseTo(Math.sqrt(100 / 3 / 4) * 100, 6)
  })

  it("is not known from one day, or from none", () => {
    expect(standardError(summarize([]))).toBeNull()
    expect(standardError(summarize([trade(0, 5), trade(0, 9)]))).toBeNull()
  })
})

describe("triesBar", () => {
  it("asks for more cents a contract with every try", () => {
    const stats = statsAround(2)
    const error = standardError(stats) ?? Number.NaN
    expect(triesBar(stats, 1).tries).toBe(1)
    expect(triesBar(stats, 1).errors).toBeCloseTo(1.959964, 6)
    expect(triesBar(stats, 1).margin).toBeCloseTo(1.959964 * error, 4)
    let before = 0
    for (let tries = 1; tries <= 60; tries++) {
      const { errors, margin } = triesBar(stats, tries)
      expect(margin).toBeCloseTo(errors * error, 6)
      expect(errors).toBeGreaterThan(before)
      before = errors
    }
  })

  it("asks for what the verdict asks for, where that is more", () => {
    const stats = statsAround(2)
    expect(stats.days).toBe(40)
    // On the first try the shared-out one in twenty is the higher bar.
    expect(triesBar(stats, 1).errors).toBe(errorsForTries(1))
    expect(neededT(1, 40)).toBeLessThan(errorsForTries(1))
    // Ten tries: the luckiest of ten worthless rules looks better than that.
    expect(neededT(10, 40)).toBeGreaterThan(errorsForTries(10))
    expect(triesBar(stats, 10).errors).toBe(neededT(10, 40))
    expect(triesBar(stats, 50).errors).toBe(neededT(50, 40))
    // With few days the same chance takes a larger value, on the first try too.
    const short = summarize(
      [1, 4, 2, 3, 5].map((cents, day) => trade(day, cents))
    )
    expect(triesBar(short, 1).errors).toBe(neededT(1, 5))
    expect(neededT(1, 5)).toBeGreaterThan(errorsForTries(1))
  })

  it("leaves one reason for a result that clears it and could be luck: a half that does not hold", () => {
    const random = createRandom(5)
    let seen = 0
    for (const tries of [1, 3, 10, 40])
      for (let run = 0; run < 300; run++) {
        // The later half trades more often, so the two halves do not weigh the same.
        const mean = 5 * random.uniform()
        const all = Array.from({ length: 40 }, (_, day) =>
          Array.from({ length: day < 20 ? 3 : 9 }, () =>
            trade(day, mean + 20 * random.normal())
          )
        )
        const whole = summarize(all.flat())
        const first = summarize(all.slice(0, 20).flat())
        const second = summarize(all.slice(20).flat())
        const needed = neededT(tries, whole.days)
        const isLuck = judge(whole, first, second, needed) === "could_be_luck"
        if (!isLuck || !triesBar(whole, tries).clears) continue
        seen++
        expect(Math.min(first.t, second.t)).toBeLessThan(needed / Math.SQRT2)
      }
    expect(seen).toBeGreaterThan(50)
  })

  it("lets a result through only while it is that many errors above zero", () => {
    const stats = statsAround(4)
    const passed: boolean[] = []
    for (const tries of [1, 2, 5, 20, 100, 1_000, 100_000, 10_000_000]) {
      const { clears, errors } = triesBar(stats, tries)
      expect(clears).toBe(stats.t >= errors)
      expect(errors).toBeGreaterThanOrEqual(errorsForTries(tries))
      passed.push(clears)
    }
    // The same result counts as the first try, and no longer as one of very many.
    expect(passed.at(0)).toBe(true)
    expect(passed.at(-1)).toBe(false)
  })

  it("never lets a loss through, or a result whose error is not known", () => {
    expect(triesBar(statsAround(-3), 1).clears).toBe(false)
    const oneDay = summarize([trade(0, 40), trade(0, 45)])
    expect(triesBar(oneDay, 1)).toEqual({
      tries: 1,
      errors: neededT(1, 1),
      margin: null,
      clears: false,
    })
  })

  it("refuses a count below one, like the backtest itself", () => {
    expect(() => triesBar(statsAround(2), 0)).toThrow(/at least one/)
  })
})

describe("verdictAfterTries", () => {
  it("takes the promise back from a result that does not clear its tries", () => {
    expect(verdictAfterTries("promising", { clears: false })).toBe(
      "could_be_luck"
    )
    expect(verdictAfterTries("promising", { clears: true })).toBe("promising")
  })

  it("leaves every other verdict as it is", () => {
    for (const verdict of ["loses", "too_few", "could_be_luck"] as const)
      for (const clears of [true, false])
        expect(verdictAfterTries(verdict, { clears })).toBe(verdict)
  })
})
