import { describe, expect, it } from "vitest"
import { leastSquares } from "./least-squares"
import { createRandom } from "./random"

const ones = (rows: number): number[] => Array.from({ length: rows }, () => 1)

describe("leastSquares", () => {
  it("finds the line through points that lie on one", () => {
    const x = [0, 1, 2, 3]
    const found = leastSquares(
      [ones(4), x],
      x.map((value) => 2 - 3 * value)
    )
    expect(found?.[0]).toBeCloseTo(2, 12)
    expect(found?.[1]).toBeCloseTo(-3, 12)
  })

  it("finds the line that misses the points by the least", () => {
    // Worked out by hand: the averages are 1.5 and 3.5, the slope is 7 / 5.
    const found = leastSquares([ones(4), [0, 1, 2, 3]], [1, 3, 5, 5])
    expect(found?.[1]).toBeCloseTo(1.4, 12)
    expect(found?.[0]).toBeCloseTo(1.4, 12)
  })

  it("keeps its digits when the columns are nearly the same", () => {
    const random = createRandom(7)
    const first = Array.from({ length: 2_000 }, () => random.uniform())
    const second = first.map((value) => value + 1e-5 * random.uniform())
    const found = leastSquares(
      [ones(2_000), first, second],
      first.map((value, row) => 0.5 + 2 * value - (second[row] ?? 0))
    )
    expect(found?.[0]).toBeCloseTo(0.5, 9)
    expect(found?.[1]).toBeCloseTo(2, 9)
    expect(found?.[2]).toBeCloseTo(-1, 9)
  })

  it("has no answer when a column says nothing new, or there are too few rows", () => {
    const x = [1, 2, 3, 4]
    expect(leastSquares([x, x.map((value) => 2 * value)], ones(4))).toBeNull()
    expect(leastSquares([ones(4), [0, 0, 0, 0]], x)).toBeNull()
    expect(leastSquares([ones(1), [3]], [2])).toBeNull()
  })

  it("leaves what it was given as it was", () => {
    const columns = [ones(3), [1, 2, 4]]
    const target = [3, 1, 2]
    leastSquares(columns, target)
    expect(columns).toEqual([
      [1, 1, 1],
      [1, 2, 4],
    ])
    expect(target).toEqual([3, 1, 2])
  })
})
