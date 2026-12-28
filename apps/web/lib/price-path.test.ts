import type { PathPoint } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { bySecond, cone, newPoints } from "./price-path"

const T0 = 1_796_842_800_000
const point = (seconds: number, index = 50_000 + seconds): PathPoint => ({
  ts: T0 + seconds * 1000,
  index,
  model: null,
  market: null,
})

describe("bySecond", () => {
  it("keeps the latest reading of each second and drops anything out of order", () => {
    const points = bySecond([
      point(0),
      point(1, 1),
      point(1.4, 2),
      point(0.5, 3),
      point(2),
    ])
    expect(points).toEqual([point(0), point(1.4, 2), point(2)])
  })
})

describe("newPoints", () => {
  const path = [point(0), point(1), point(2), point(3)]

  it("asks for a full drawing when there is nothing to build on", () => {
    expect(newPoints(null, path)).toBeNull()
    expect(newPoints({ from: T0, to: T0 }, [])).toBeNull()
  })

  it("sends the last shown second again plus what is new", () => {
    expect(newPoints({ from: T0, to: T0 + 2000 }, path)).toEqual(path.slice(2))
    expect(newPoints({ from: T0, to: T0 + 3000 }, path)).toEqual(path.slice(3))
  })

  it("covers a second whose reading was replaced by a later one", () => {
    const replaced = [point(0), point(1), point(2.7, 9)]
    expect(newPoints({ from: T0, to: T0 + 2000 }, replaced)).toEqual([
      point(2.7, 9),
    ])
  })

  it("draws again when the window changed or went back in time", () => {
    expect(newPoints({ from: T0 - 900_000, to: T0 }, path)).toBeNull()
    expect(newPoints({ from: T0, to: T0 + 9000 }, path)).toBeNull()
  })
})

describe("cone", () => {
  it("starts at the price now and ends one deviation around the expected value", () => {
    // A fair value carries the time it was worked out. That is not where the cone ends.
    const fair = { ts: 0, yes: 0.6, z: 0.2, expected: 104, sd: 10 }
    // A quarter of the way the range is already half as wide.
    expect(cone({ ts: 0, index: 100 }, fair, 400, 2)).toEqual([
      { ts: 0, low: 100, high: 100 },
      { ts: 100, low: 96, high: 106 },
      { ts: 400, low: 94, high: 114 },
    ])
  })

  it("is empty once the window is over", () => {
    expect(cone({ ts: 5, index: 1 }, { expected: 1, sd: 1 }, 5)).toEqual([])
  })
})
