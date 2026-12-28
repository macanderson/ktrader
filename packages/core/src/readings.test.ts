import { describe, expect, it } from "vitest"
import {
  minutesFromReadings,
  readingsFromAverage,
  squaredMoves,
} from "./readings"
import { createRandom } from "./testing/random"

/** Three hours of a price that moves about $4 a second, and its running 60-second average. */
function market(jumpAt?: number) {
  const random = createRandom(7)
  const price: number[] = []
  for (let t = 0, p = 50_000; t < 3 * 3_600 + 59; t++) {
    p += 4 * random.normal() + (t === jumpAt ? 800 : 0)
    price.push(Math.round(p * 100) / 100)
  }
  const averages = price
    .slice(59)
    .map((_, t) => price.slice(t, t + 60).reduce((a, b) => a + b, 0) / 60)
  return { price: price.slice(59), averages }
}

const errors = (found: Float64Array, price: number[]) =>
  price.map((p, t) => Math.abs((found[t] ?? 0) - p))

describe("readingsFromAverage", () => {
  it("recovers the price to within a couple of dollars, where the average is tens of dollars late", () => {
    const { price, averages } = market()
    const found = readingsFromAverage(averages)
    expect(found).toHaveLength(price.length)
    expect(Math.max(...errors(found, price))).toBeLessThan(3)
    const late = price.map((p, t) => Math.abs(p - (averages[t] ?? 0)))
    expect(Math.max(...late)).toBeGreaterThan(50)
  })

  it("gives readings whose average is the input again", () => {
    const { averages } = market()
    const found = readingsFromAverage(averages)
    for (const t of [59, 60, 3_600, 10_000])
      expect(
        found.slice(t - 59, t + 1).reduce((a, b) => a + b, 0) / 60
      ).toBeCloseTo(averages[t] ?? 0, 5)
  })

  it("keeps a sudden jump in its own second", () => {
    const { price, averages } = market(5_000)
    expect(
      Math.max(...errors(readingsFromAverage(averages), price))
    ).toBeLessThan(4)
  })

  it("refuses a stretch that is too short to be sure", () => {
    expect(() => readingsFromAverage(new Array(3_599).fill(1))).toThrow("hour")
  })
})

describe("minutesFromReadings", () => {
  const at = (minute: number, second = 0) =>
    Date.UTC(2026, 11, 28, 14, minute, second)
  const flat = (seconds: number) => new Array<number>(seconds).fill(100)

  it("ends a minute with the reading known on the minute", () => {
    // Known at 14:00:00, 14:00:01 and so on up to 14:02:00.
    const readings = Array.from({ length: 121 }, (_, i) => 100 + i)
    expect(
      minutesFromReadings(at(0), readings).map(({ ts, close }) => [ts, close])
    ).toEqual([
      [at(1), 160],
      [at(2), 220],
    ])
  })

  it("leaves out minutes it saw only a part of", () => {
    // From 14:00:20 to 14:02:59: only the minute from 14:01 to 14:02 is complete.
    const minutes = minutesFromReadings(at(0, 20), flat(160))
    expect(minutes.map(({ ts }) => ts)).toEqual([at(2)])
    expect(minutesFromReadings(at(0), flat(60))).toEqual([])
  })

  it("counts a move there and back, which the price at the end does not show", () => {
    const readings = flat(61)
    readings.fill(101, 20, 50)
    const [minute] = minutesFromReadings(at(0), readings)
    expect(minute?.close).toBe(100)
    expect(minute?.moved).toBeCloseTo(2 * Math.log(1.01) ** 2, 12)
  })
})

describe("squaredMoves", () => {
  it("adds up the squared steps of the log price", () => {
    expect(squaredMoves([100, 100])).toBe(0)
    expect(squaredMoves([100, 200, 100])).toBeCloseTo(2 * Math.log(2) ** 2, 12)
    expect(squaredMoves([])).toBe(0)
  })
})
