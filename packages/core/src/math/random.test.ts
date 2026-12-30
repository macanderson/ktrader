import { describe, expect, it } from "vitest"

import { createRandom } from "./random"

const draw = (seed: number, count: number): number[] => {
  const random = createRandom(seed)
  return Array.from({ length: count }, () => random.uniform())
}

const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length

describe("createRandom", () => {
  it("gives the same numbers for the same seed", () => {
    expect(draw(7, 100)).toEqual(draw(7, 100))
  })

  it("gives other numbers for another seed", () => {
    const [a, b] = [draw(7, 100), draw(8, 100)]
    expect(a.filter((value, i) => value === b[i])).toHaveLength(0)
  })

  it("stays strictly between 0 and 1 and fills that range evenly", () => {
    const values = draw(1, 20_000)
    expect(Math.min(...values)).toBeGreaterThan(0)
    expect(Math.max(...values)).toBeLessThan(1)
    expect(mean(values)).toBeCloseTo(0.5, 2)
    const tenths = Array.from({ length: 10 }, () => 0)
    for (const value of values) tenths[Math.floor(value * 10)]! += 1
    for (const count of tenths)
      expect(count / values.length).toBeCloseTo(0.1, 1)
  })

  it("draws normal numbers around 0 with a spread of 1", () => {
    const random = createRandom(2)
    const values = Array.from({ length: 20_000 }, () => random.normal())
    const middle = mean(values)
    const spread = Math.sqrt(mean(values.map((value) => (value - middle) ** 2)))
    expect(middle).toBeCloseTo(0, 1)
    expect(spread).toBeCloseTo(1, 1)
  })

  it("counts as many events as expected on average", () => {
    const random = createRandom(3)
    const counts = Array.from({ length: 20_000 }, () => random.poisson(4))
    expect(counts.every(Number.isInteger)).toBe(true)
    expect(mean(counts)).toBeCloseTo(4, 1)
  })
})
