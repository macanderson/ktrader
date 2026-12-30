import { describe, expect, it } from "vitest"

import {
  areaPath,
  linePath,
  nearest,
  pad,
  scale,
  stretches,
  thin,
  ticks,
} from "@ktrader/ui/lib/chart"

describe("scale", () => {
  it("maps both ends and the middle, in either direction", () => {
    const x = scale(100, 200)
    expect([x(100), x(150), x(200)]).toEqual([0, 50, 100])
    const y = scale(1, 0)
    expect(y(1)).toBeCloseTo(0)
    expect(y(0.25)).toBeCloseTo(75)
    expect(y(0)).toBeCloseTo(100)
  })

  it("centres everything when the range has no width", () => {
    expect(scale(5, 5)(5)).toBe(50)
  })
})

describe("ticks", () => {
  it.each([
    [0, 100, 4, [0, 50, 100]],
    [-12, 47, 4, [0, 20, 40]],
    [0, 0.35, 4, [0, 0.1, 0.2, 0.3]],
    [50_012, 50_190, 4, [50_050, 50_100, 50_150]],
  ])("picks round values between %d and %d", (min, max, count, expected) => {
    expect(ticks(min, max, count)).toEqual(expected)
  })

  it("stays inside the range and never explodes", () => {
    for (const [min, max] of [
      [-3.7, 2.2],
      [0.001, 0.0017],
      [1e6, 9e6],
    ] as const) {
      const values = ticks(min, max)
      expect(values.length).toBeGreaterThan(0)
      expect(values.length).toBeLessThanOrEqual(6)
      for (const value of values) {
        expect(value).toBeGreaterThanOrEqual(min)
        expect(value).toBeLessThanOrEqual(max)
      }
    }
    expect(ticks(4, 4)).toEqual([4])
  })
})

describe("pad", () => {
  it("adds room on both sides, even around a flat line", () => {
    expect(pad(0, 100, 0.1)).toEqual([-10, 110])
    const [low, high] = pad(50, 50)
    expect(low).toBeLessThan(50)
    expect(high).toBeGreaterThan(50)
    expect(pad(0, 0)).toEqual([-1, 1])
  })
})

describe("paths", () => {
  it("draws a line and closes an area on the baseline", () => {
    const points = [
      [0, 10],
      [50, 20.123],
      [100, 5],
    ] as const
    expect(linePath(points)).toBe("M0 10L50 20.12L100 5")
    expect(areaPath(points, 60)).toBe("M0 10L50 20.12L100 5L100 60L0 60Z")
    expect(areaPath([], 60)).toBe("")
  })
})

describe("thin", () => {
  const items = Array.from({ length: 5000 }, (_, i) => ({
    i,
    value: i === 3210 ? 999 : i === 1234 ? -999 : Math.sin(i / 90),
  }))
  const kept = thin(items, 200, (item) => item.value)

  it("keeps the ends and every extreme, in order", () => {
    expect(kept.length).toBeLessThanOrEqual(200)
    expect(kept[0]).toBe(items[0])
    expect(kept.at(-1)).toBe(items.at(-1))
    expect(kept).toContain(items[3210])
    expect(kept).toContain(items[1234])
    const order = kept.map((item) => item.i)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it("leaves a short list alone", () => {
    const short = items.slice(0, 200)
    expect(thin(short, 200, (item) => item.value)).toBe(short)
  })
})

describe("stretches", () => {
  const at = (...times: number[]) => times.map((ts) => ({ ts }))

  it("cuts a series only where two neighbours are too far apart", () => {
    expect(stretches(at(0, 10, 20, 50, 60), 10)).toEqual([
      at(0, 10, 20),
      at(50, 60),
    ])
    expect(stretches(at(0, 10, 20), 10)).toEqual([at(0, 10, 20)])
    expect(stretches(at(0, 11), 10)).toEqual([at(0), at(11)])
    expect(stretches([], 10)).toEqual([])
  })
})

describe("nearest", () => {
  it("finds the closest position", () => {
    expect(nearest([0, 10, 20], 14)).toBe(1)
    expect(nearest([0, 10, 20], 16)).toBe(2)
    expect(nearest([0, 10, 20], -50)).toBe(0)
    expect(nearest([], 3)).toBe(-1)
  })
})
