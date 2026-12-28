import { describe, expect, it } from "vitest"
import { normCdf } from "./normal"
import { studentCdf, studentInv, studentPdf } from "./student"

// scipy.stats.t.cdf(z * sqrt(nu / (nu - 2)), nu), confirmed with 40-digit arithmetic.
const REFERENCE: ReadonlyArray<readonly [z: number, nu: number, p: number]> = [
  [-0.25, 2.1, 0.1828485586891163],
  [0.5, 2.1, 0.9285014973674182],
  [4, 3, 0.9969173134305814],
  [-2.33, 4, 0.015035377894071065],
  [-40, 5, 2.5740008394687436e-8],
  [-0.0001, 5, 0.499950992987237],
  [1.96, 5, 0.9737461908822347],
  [-6.5, 8, 3.445711084642816e-5],
  [-1, 8, 0.14076846005537005],
  [1e-9, 8, 0.5000000004465216],
  [1.96, 8, 0.9732731745596745],
  [-6.5, 30, 9.294376232604855e-8],
  [0.5, 30, 0.6957157978534412],
  [-1, 1000, 0.15853411716086196],
  [15, 1000, 1],
]

describe("studentCdf", () => {
  it.each(REFERENCE)("at %f with %f degrees of freedom", (z, nu, p) => {
    expect(Math.abs(studentCdf(z, nu) - p)).toBeLessThan(1e-11)
  })

  it("keeps its relative accuracy in the lower tail, where the odds are tiny", () => {
    for (const [z, nu, p] of REFERENCE.filter((row) => row[0] < 0))
      expect(Math.abs(studentCdf(z, nu) / p - 1)).toBeLessThan(1e-10)
  })

  it("is symmetric, never falls and passes through one half", () => {
    let previous = 0
    for (let z = -12; z <= 12; z += 0.05) {
      const p = studentCdf(z, 5)
      expect(p).toBeGreaterThan(previous)
      expect(p + studentCdf(-z, 5)).toBeCloseTo(1, 13)
      previous = p
    }
    expect(studentCdf(0, 5)).toBe(0.5)
  })

  it("approaches the normal distribution when the tails get thin", () => {
    expect(studentCdf(1.3, 1e6)).toBeCloseTo(normCdf(1.3), 6)
  })

  it("answers at the extremes and refuses what has no answer", () => {
    expect(studentCdf(Infinity, 5)).toBe(1)
    expect(studentCdf(-Infinity, 5)).toBe(0)
    expect(studentCdf(1e200, 5)).toBe(1)
    expect(studentCdf(NaN, 5)).toBeNaN()
    expect(studentCdf(1, 2)).toBeNaN()
    expect(studentCdf(1, NaN)).toBeNaN()
  })
})

describe("studentPdf", () => {
  it.each([3, 5, 8, 100])(
    "is the slope of the distribution (%i degrees of freedom)",
    (nu) => {
      for (const z of [-4, -1.2, 0, 0.3, 2.5]) {
        const step = 1e-5
        const slope =
          (studentCdf(z + step, nu) - studentCdf(z - step, nu)) / (2 * step)
        expect(studentPdf(z, nu)).toBeCloseTo(slope, 8)
      }
    }
  )

  it("has a variance of one", () => {
    let variance = 0
    for (let z = -400; z <= 400; z += 0.01)
      variance += z * z * studentPdf(z, 8) * 0.01
    expect(variance).toBeCloseTo(1, 6)
  })
})

describe("studentInv", () => {
  // scipy.stats.t.ppf(p, nu) * sqrt((nu - 2) / nu)
  it.each([
    [0.03, 5, -1.8757514501837262],
    [0.2, 5, -0.7122755493962669],
    [0.97, 5, 1.8757514501837256],
    [1e-6, 5, -19.187557115193446],
    [0.4, 8, -0.22683032357157057],
    [0.999, 3, 5.8973627146334096],
    // Tails this fat send plain Newton steps off to infinity.
    [0.015522556390977445, 2.1, -1.1447767616032136],
    [0.9995, 2.1, 6.037438005657007],
  ])("at %f with %f degrees of freedom", (p, nu, z) => {
    expect(Math.abs(studentInv(p, nu) / z - 1)).toBeLessThan(1e-10)
  })

  it("undoes the distribution", () => {
    for (const nu of [2.5, 5, 8, 200])
      for (let z = -6; z <= 6; z += 0.37)
        expect(studentInv(studentCdf(z, nu), nu)).toBeCloseTo(z, 7)
  })

  it("answers at the extremes and refuses what has no answer", () => {
    expect(studentInv(0.5, 5)).toBe(0)
    expect(studentInv(0, 5)).toBe(-Infinity)
    expect(studentInv(1, 5)).toBe(Infinity)
    expect(studentInv(1.01, 5)).toBeNaN()
    expect(studentInv(NaN, 5)).toBeNaN()
    expect(studentInv(0.3, 2)).toBeNaN()
  })
})
