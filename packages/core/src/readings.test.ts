import { describe, expect, it } from "vitest"
import { readingsFromAverage } from "./readings"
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
