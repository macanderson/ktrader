import { describe, expect, it } from "vitest"
import type { IndexTick } from "../market"
import { createRandom } from "../testing/random"
import {
  addReading,
  createWindow,
  forecastAverage,
  settling,
  type SettlementWindow,
} from "./settlement"
import {
  returnVariance,
  settlementVariance,
  type Volatility,
} from "./volatility"

const CLOSE = Date.UTC(2026, 11, 28, 19, 45)
const START = CLOSE - 60_000
const volatility: Volatility = {
  last: { ts: START, close: 50_000 },
  moves: [],
  levels: [2e-7, 2e-7, 2e-7, 2e-7],
}
/** Variance of one second's move in the last minute, as a share of the price squared. */
const ONE_SECOND = returnVariance(volatility, START, CLOSE) / 60

const official = (second: number, value: number): IndexTick => ({
  ts: START + second * 1_000,
  value,
  source: "official",
})
const fill = (ticks: IndexTick[]): SettlementWindow =>
  ticks.reduce(addReading, createWindow(CLOSE))
const forecast = (window: SettlementWindow, state = volatility) => {
  const result = forecastAverage(window, state)
  if (!result) throw new Error("no forecast")
  return result
}

/** A path of 61 index values, second 0 to 60. */
function path(seed: number): number[] {
  const random = createRandom(seed)
  let value = 50_000
  return Array.from({ length: 61 }, () => (value += 4 * random.normal()))
}

/**
 * The textbook answer, for any set of known seconds: treat the index as a random
 * walk with an unknown start and condition the sum of readings 1 to 60 on what is
 * known. Solved as a linear system, sharing nothing with the code under test.
 */
function condition(known: Map<number, number>): {
  mean: number
  variance: number
} {
  const VAGUE = 1e7
  const first = [...known.values()][0] ?? 0
  const at = [...known.keys()]
  const covariance = (a: number, b: number) => VAGUE + Math.min(a, b)
  const withSum = (a: number) => {
    let total = 0
    for (let s = 1; s <= 60; s++) total += covariance(a, s)
    return total
  }
  // Gaussian elimination on [K | cov with the sum | observed - first].
  const rows = at.map((a) => [
    ...at.map((b) => covariance(a, b)),
    withSum(a),
    (known.get(a) ?? 0) - first,
  ])
  const n = at.length
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const factor = (rows[j]?.[i] ?? 0) / (rows[i]?.[i] ?? 1)
      rows[j] = (rows[j] ?? []).map((v, c) => v - factor * (rows[i]?.[c] ?? 0))
    }
  let mean = 0
  let explained = 0
  for (const [i, row] of rows.entries()) {
    const pivot = row[i] ?? 1
    explained += (row[n] ?? 0) ** 2 / pivot
    mean += ((row[n] ?? 0) * (row[n + 1] ?? 0)) / pivot
  }
  let total = 0
  for (let s = 1; s <= 60; s++) total += withSum(s)
  return { mean: first + mean / 60, variance: (total - explained) / 3_600 }
}

describe("before the last minute", () => {
  it("expects the average at today's price, with the volatility model's variance", () => {
    const tick: IndexTick = {
      ts: START - 200_500,
      value: 50_321.5,
      source: "official",
    }
    const result = forecast(fill([tick]))
    expect(result).toMatchObject({
      ts: tick.ts,
      closeTs: CLOSE,
      mean: 50_321.5,
    })
    expect(result.sd).toBeCloseTo(
      50_321.5 * Math.sqrt(settlementVariance(volatility, tick.ts, CLOSE)),
      9
    )
  })

  it("barely changes at the moment the last minute starts", () => {
    const before = forecast(fill([official(0, 50_000)]))
    const after = forecast(fill([official(0.001, 50_000)]))
    expect(after.mean).toBeCloseTo(before.mean, 6)
    expect(after.sd / before.sd).toBeGreaterThan(1)
    expect(after.sd / before.sd).toBeLessThan(1.015)
  })
})

describe("inside the last minute", () => {
  it("averages the 60 readings after its start, the one at the close included", () => {
    const values = path(1)
    const ticks = values.map((value, second) => official(second, value))
    const result = forecast(fill([official(-1, 1), ...ticks]))
    const counted = values.slice(1)
    expect(result.mean).toBeCloseTo(counted.reduce((a, b) => a + b, 0) / 60, 8)
    expect(result.sd).toBe(0)
  })

  it.each([1, 20, 45, 59])(
    "after %i readings mixes what is known with the price now",
    (seconds) => {
      const values = path(2).slice(0, seconds + 1)
      const result = forecast(
        fill(values.map((value, second) => official(second, value)))
      )
      const now = values.at(-1) ?? 0
      const left = 60 - seconds
      const known = values.slice(1).reduce((a, b) => a + b, 0)
      expect(result.mean).toBeCloseTo((known + left * now) / 60, 8)
      // The next reading moves all that are left, the one after it one fewer, ...
      let weights = 0
      for (let k = 1; k <= left; k++) weights += k * k
      expect(result.sd).toBeCloseTo(
        (now * Math.sqrt(ONE_SECOND * weights)) / 60,
        9
      )
    }
  )

  it("agrees with textbook conditioning whichever seconds are missing", () => {
    const random = createRandom(7)
    for (let round = 0; round < 60; round++) {
      const values = path(100 + round)
      const now = 1 + Math.floor(random.uniform() * 60)
      const keep = random.uniform()
      const known = new Map<number, number>()
      for (let second = 0; second <= now; second++)
        if (second === now || random.uniform() < keep)
          known.set(second, values[second] ?? 0)
      const result = forecast(fill([...known].map(([s, v]) => official(s, v))))
      const { mean, variance } = condition(known)
      expect(result.mean).toBeCloseTo(mean, 3)
      const sd = (values[now] ?? 0) * Math.sqrt(ONE_SECOND * variance)
      expect(result.sd).toBeCloseTo(sd, 3)
    }
  })

  it("gets surer with every reading and between readings", () => {
    let window = fill([official(0, 50_000)])
    let previous = Infinity
    for (let second = 0.25; second <= 60; second += 0.25) {
      window = addReading(window, official(second, 50_000))
      const { sd } = forecast(window)
      expect(sd).toBeLessThan(previous)
      previous = sd
    }
    expect(previous).toBe(0)
  })

  it("keeps the newest value of each second and lets a late one only fill a gap", () => {
    const window = fill([
      official(1, 100),
      official(1.2, 200),
      official(2, 300),
      official(1.7, 999),
      official(4, 400),
      official(2.5, 350),
    ])
    expect(window.readings.slice(0, 6)).toEqual([
      null,
      100,
      300,
      350,
      400,
      null,
    ])
    expect(window.latest?.ts).toBe(START + 4_000)
  })

  it("does not change once the minute is over", () => {
    const ticks = path(3).map((value, second) => official(second, value))
    const done = fill(ticks)
    const later = addReading(done, official(75, 99_999))
    expect(forecast(later)).toMatchObject({ mean: forecast(done).mean, sd: 0 })
  })
})

describe("what it does not know", () => {
  it("never claims certainty from our own estimate of the index", () => {
    const ticks = path(4).map((value, second): IndexTick => ({
      ...official(second, value),
      source: "estimate",
    }))
    const { mean, sd } = forecast(fill(ticks))
    expect(sd / mean).toBeCloseTo(0.7e-4, 6)
  })

  // One letter a second from the start of the minute: official, estimate or missing.
  it.each([
    ["it joins at the close", "e".repeat(60) + "o", 59],
    ["it joins with 20 seconds to go", "e".repeat(40) + "o", 39],
    ["it stops for the last 5 seconds", "o".repeat(56) + "e".repeat(5), 5],
    ["it stops halfway, so the rest is ours too", "o".repeat(31) + "e", 30],
    ["it joins after a gap, half of it ours", "eeeee.........o", 8.5],
  ])(
    "doubts an average for the seconds the official index is not there: %s",
    (_, seconds, ours) => {
      const values = path(9)
      const ticks = [...seconds].flatMap((letter, s): IndexTick[] => {
        const source = letter === "e" ? "estimate" : "official"
        return letter === "."
          ? []
          : [{ ...official(s, values[s] ?? 0), source }]
      })
      const known = ticks.map((tick) => ({
        ...tick,
        source: "official" as const,
      }))
      const { sd } = forecast(fill(ticks))
      const error = Math.sqrt(sd ** 2 - forecast(fill(known)).sd ** 2)
      const price = ticks.at(-1)?.value ?? 0
      expect(error / price).toBeCloseTo((0.7e-4 * ours) / 60, 9)
    }
  )

  it("has no answer without a reading or with an outdated volatility", () => {
    expect(forecastAverage(createWindow(CLOSE), volatility)).toBeNull()
    // Up to five minutes may be missing, and the sixth is still going on.
    const window = fill([official(0, 50_000)])
    const from = (ts: number) => ({ ...volatility, last: { ts, close: 1 } })
    expect(forecastAverage(window, from(START - 360_000))).not.toBeNull()
    expect(forecastAverage(window, from(START - 360_001))).toBeNull()
  })

  it("ignores readings that are not prices", () => {
    const window = createWindow(CLOSE)
    for (const value of [0, -1, NaN, Infinity])
      expect(addReading(window, official(5, value))).toBe(window)
  })
})

describe("settling", () => {
  it("says what the rest must average to land on the strike", () => {
    const values = path(5).slice(0, 41)
    const window = fill(values.map((value, s) => official(s, value)))
    const strike = 50_010.25
    const view = settling(window, strike)
    const known = values.slice(1).reduce((a, b) => a + b, 0)
    expect(view?.readings).toBe(40)
    expect(view?.average).toBeCloseTo(known / 40, 8)
    expect((known + 20 * (view?.needed ?? 0)) / 60).toBeCloseTo(strike, 8)
    expect(settling(window, null)?.needed).toBeNull()
  })

  it("is empty before the minute starts and complete at its end", () => {
    expect(settling(createWindow(CLOSE), 1)).toBeNull()
    expect(settling(fill([official(0, 50_000)]), 1)).toBeNull()
    const all = fill(path(6).map((value, s) => official(s, value)))
    expect(settling(all, 50_000)).toMatchObject({ readings: 60, needed: null })
  })

  it("does not call an average known when much of it was missed", () => {
    const joined = (from: number) =>
      settling(
        fill(
          path(8).flatMap((value, s) => (s >= from ? [official(s, value)] : []))
        ),
        50_000
      )
    expect(joined(6)).toMatchObject({ readings: 55 })
    expect(joined(7)).toBeNull()
  })
})
