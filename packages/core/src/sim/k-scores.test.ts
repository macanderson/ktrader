import { describe, expect, it } from "vitest"

import { DOLLAR } from "../units"
import type { DayOutcome } from "./account"
import { PATHS } from "./account"
import { KSCORE_DAYS, kScoresOf } from "./k-scores"

/** Days that each make the account this many times what it was. */
const days = (...times: number[]): DayOutcome[] =>
  times.map(
    (t): DayOutcome =>
      (worth) =>
        worth * t
  )
const alike = (times: number, count = 30): DayOutcome[] =>
  days(...Array.from({ length: count }, () => times))

describe("the K scores of a test", () => {
  it("scores a test whose days all win the same", () => {
    // 1.03 to the 90th is 14.3 times the start, and 50 * log10(14.3) is 57.8.
    const end = Math.round(100 * DOLLAR * 1.03 ** KSCORE_DAYS)
    const scores = kScoresOf(100 * DOLLAR, alike(1.03), 1)
    expect(scores).toMatchObject({
      profit: 58,
      safety: 100,
      days: 90,
      paths: PATHS,
      start: 100 * DOLLAR,
      profitable: 1,
      dead: 0,
      fall: 0,
    })
    for (const sum of [scores.low, scores.middle, scores.high])
      expect(Math.abs(sum - end)).toBeLessThanOrEqual(1)
  })

  it("gives one for both when every day loses", () => {
    // 0.9 to the 90th is less than a ten thousandth: every replay dies, and falls almost all the way.
    const scores = kScoresOf(100 * DOLLAR, alike(0.9), 1)
    expect(scores).toMatchObject({
      profit: 1,
      safety: 1,
      profitable: 0,
      dead: 1,
    })
    expect(scores.fall).toBeCloseTo(1 - 0.9 ** KSCORE_DAYS, 6)
  })

  it("counts 99 of every 100 dollars gone as dead, and not 98", () => {
    const after = (left: number): DayOutcome[] => [
      (worth) => (worth === 100 * DOLLAR ? left * DOLLAR : worth),
    ]
    expect(kScoresOf(100 * DOLLAR, after(1), 1).dead).toBe(1)
    expect(kScoresOf(100 * DOLLAR, after(2), 1).dead).toBe(0)
  })

  it("counts a replay as dead that drew the one day that kills the account", () => {
    const scores = kScoresOf(100 * DOLLAR, [...alike(1.05, 29), ...days(0)], 1)
    expect(scores.dead).toBeGreaterThan(0)
    expect(scores.dead).toBeLessThan(1)
    // An account that is empty stays empty, and every other replay only won.
    expect(scores.dead + scores.profitable).toBe(1)
    expect(scores.low).toBe(0)
  })

  it("scores the same test alike from a start of one dollar", () => {
    expect(kScoresOf(DOLLAR, alike(1.03), 1)).toMatchObject({
      profit: 58,
      safety: 100,
      start: DOLLAR,
      profitable: 1,
    })
  })

  it("tops out at a hundred times the start", () => {
    // 1.1 to the 90th is more than five thousand.
    expect(kScoresOf(DOLLAR, alike(1.1), 1).profit).toBe(100)
  })

  const mixed = Array.from({ length: 20 }, (_, i) => (i % 3 ? 1.12 : 0.85))

  it("gives the same scores for the same seed", () => {
    expect(kScoresOf(DOLLAR, days(...mixed), 7)).toEqual(
      kScoresOf(DOLLAR, days(...mixed), 7)
    )
    expect(kScoresOf(DOLLAR, days(...mixed), 8).middle).not.toBe(
      kScoresOf(DOLLAR, days(...mixed), 7).middle
    )
  })

  it("holds a short test less safe than a long one with the same days", () => {
    const long = Array.from({ length: 10 }, () => mixed).flat()
    expect(kScoresOf(DOLLAR, days(...mixed), 1).safety).toBeLessThan(
      kScoresOf(DOLLAR, days(...long), 1).safety
    )
  })
})
