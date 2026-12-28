import { describe, expect, it } from "vitest"

import { averageByDay, errorsFor95, tradingDay } from "./margins"

describe("errorsFor95", () => {
  it("matches the table of Student's t", () => {
    const table: [days: number, t: number][] = [
      [2, 12.706],
      [3, 4.303],
      [4, 3.182],
      [11, 2.228],
      [12, 2.201],
      [16, 2.131],
      [31, 2.042],
      [101, 1.984],
      [10_001, 1.96],
    ]
    for (const [days, t] of table) expect(errorsFor95(days)).toBeCloseTo(t, 3)
  })

  it("is infinite when there is nothing to compare a day with", () => {
    expect(errorsFor95(1)).toBe(Number.POSITIVE_INFINITY)
  })
})

describe("averageByDay", () => {
  const rows = (perDay: number, values: number[]) =>
    values.flatMap((value, day) =>
      Array.from({ length: perDay }, () => ({ day: `day ${day}`, value }))
    )

  it("is the ordinary standard error with one value a day", () => {
    // Average 3, deviations -2, 0 and 2: variance 4, divided by 3 days.
    const { average, days, error } = averageByDay(rows(1, [1, 3, 5]))
    expect({ average, days }).toEqual({ average: 3, days: 3 })
    expect(error).toBeCloseTo(Math.sqrt(4 / 3), 12)
  })

  it("does not become surer when the same day is counted forty times", () => {
    const once = averageByDay(rows(1, [1, 3, 5]))
    const often = averageByDay(rows(40, [1, 3, 5]))
    expect(often.average).toBeCloseTo(once.average, 12)
    expect(often.error).toBeCloseTo(once.error, 12)
  })

  it("knows nothing after a single day", () => {
    expect(averageByDay(rows(40, [1])).error).toBe(Number.POSITIVE_INFINITY)
  })
})

describe("tradingDay", () => {
  it("counts a window that closes at midnight in New York with the day before", () => {
    const midnight = Date.UTC(2026, 11, 29, 5)
    expect(tradingDay(midnight)).toBe("2026-12-28")
    expect(tradingDay(midnight + 1)).toBe("2026-12-29")
  })
})
