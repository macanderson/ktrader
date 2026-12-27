import { describe, expect, it } from "vitest"

import { normCdf, normInv, normPdf, normSf } from "./normal"

// Reference values computed independently in double precision
// (0.5 * erfc(-x / sqrt(2)) and Python's statistics.NormalDist().inv_cdf).
const CDF: ReadonlyArray<readonly [number, number]> = [
  [-8, 6.220960574271819e-16],
  [-6, 9.865876450377012e-10],
  [-5, 2.866515718791946e-7],
  [-4, 3.1671241833119965e-5],
  [-3, 0.0013498980316300957],
  [-2.5, 0.006209665325776139],
  [-2, 0.02275013194817922],
  [-1.5, 0.06680720126885809],
  [-1, 0.15865525393145707],
  [-0.5, 0.3085375387259869],
  [-0.1, 0.460172162722971],
  [0, 0.5],
  [0.1, 0.539827837277029],
  [0.5, 0.6914624612740131],
  [1, 0.8413447460685429],
  [1.5, 0.9331927987311419],
  [2, 0.9772498680518208],
  [2.5, 0.9937903346742238],
  [3, 0.9986501019683699],
  [4, 0.9999683287581669],
  [5, 0.9999997133484281],
  [6, 0.9999999990134123],
  [7.5, 0.9999999999999681],
  [8.2, 0.9999999999999999],
]

const PDF: ReadonlyArray<readonly [number, number]> = [
  [0, 0.3989422804014327],
  [0.5, 0.3520653267642995],
  [1, 0.24197072451914337],
  [2, 0.05399096651318806],
  [3, 0.0044318484119380075],
  [-1.5, 0.12951759566589174],
]

const INV: ReadonlyArray<readonly [number, number]> = [
  [1e-12, -7.034483825301132],
  [1e-9, -5.9978070150076865],
  [1e-6, -4.753424308822899],
  [0.001, -3.090232306167813],
  [0.01, -2.3263478740408408],
  [0.02425, -1.9729610513118845],
  [0.05, -1.6448536269514726],
  [0.1, -1.2815515655446008],
  [0.25, -0.6744897501960817],
  [0.5, 0],
  [0.75, 0.6744897501960817],
  [0.9, 1.2815515655446008],
  [0.95, 1.6448536269514715],
  [0.975, 1.9599639845400536],
  [0.99, 2.3263478740408408],
  [0.999, 3.090232306167813],
  [0.999999, 4.753424308817089],
]

describe("normCdf", () => {
  it.each(CDF)("normCdf(%f) matches the reference", (x, expected) => {
    // Relative accuracy in the lower tail (a 1e-16 probability is still good
    // to twelve digits), absolute accuracy near one.
    const tolerance = x <= 0 ? expected * 1e-12 : 2e-16
    expect(Math.abs(normCdf(x) - expected)).toBeLessThanOrEqual(tolerance)
  })

  it("is symmetric: cdf(x) + cdf(-x) = 1", () => {
    for (let x = -9; x <= 9; x += 0.37) {
      expect(normCdf(x) + normCdf(-x)).toBeCloseTo(1, 14)
    }
  })

  it("is monotonically non-decreasing", () => {
    let previous = 0
    for (let x = -10; x <= 10; x += 0.01) {
      const value = normCdf(x)
      expect(value).toBeGreaterThanOrEqual(previous)
      previous = value
    }
  })

  it("handles the extremes and NaN", () => {
    expect(normCdf(Number.NEGATIVE_INFINITY)).toBe(0)
    expect(normCdf(Number.POSITIVE_INFINITY)).toBe(1)
    expect(normCdf(-40)).toBe(0)
    expect(normCdf(40)).toBe(1)
    expect(normCdf(Number.NaN)).toBeNaN()
  })
})

describe("normSf", () => {
  it("keeps relative accuracy in the upper tail where 1 - cdf cannot", () => {
    for (const [x, expected] of CDF) {
      if (x >= 0) continue
      // sf(-x) = cdf(x) by symmetry.
      const value = normSf(-x)
      expect(Math.abs(value - expected)).toBeLessThanOrEqual(expected * 1e-12)
    }
    // 10 sigma: about 7.6e-24. The survival function still resolves it;
    // subtracting the cdf from one cannot.
    expect(normSf(10)).toBeGreaterThan(7.6e-24)
    expect(normSf(10)).toBeLessThan(7.7e-24)
    expect(1 - normCdf(10)).toBe(0)
  })

  it("complements the cdf", () => {
    for (let x = -6; x <= 6; x += 0.25) {
      expect(normSf(x) + normCdf(x)).toBeCloseTo(1, 14)
    }
    expect(normSf(Number.NaN)).toBeNaN()
  })
})

describe("normPdf", () => {
  it.each(PDF)("normPdf(%f) matches the reference", (x, expected) => {
    expect(normPdf(x)).toBeCloseTo(expected, 15)
  })
})

describe("normInv", () => {
  it.each(INV)("normInv(%f) matches the reference", (p, expected) => {
    expect(Math.abs(normInv(p) - expected)).toBeLessThanOrEqual(
      1e-9 * Math.max(1, Math.abs(expected))
    )
  })

  it("round-trips through the cdf across the whole range", () => {
    for (let x = -8; x <= 8; x += 0.05) {
      const p = normCdf(x)
      if (p === 0 || p === 1) continue
      // Near p = 1 doubles are too coarse to carry the tail, so compare
      // probabilities there instead of quantiles.
      if (x <= 5) expect(normInv(p)).toBeCloseTo(x, 8)
      else expect(normCdf(normInv(p))).toBeCloseTo(p, 15)
    }
  })

  it("handles the boundaries", () => {
    expect(normInv(0)).toBe(Number.NEGATIVE_INFINITY)
    expect(normInv(1)).toBe(Number.POSITIVE_INFINITY)
    expect(normInv(-0.1)).toBeNaN()
    expect(normInv(1.1)).toBeNaN()
    expect(normInv(Number.NaN)).toBeNaN()
    expect(normInv(0.5)).toBe(0)
  })
})
