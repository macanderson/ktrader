import { describe, expect, it } from "vitest"

import {
  bands,
  barMinutesFor,
  barsOf,
  dailyChanges,
  exponentialAverage,
  longerBars,
  movingAverage,
  relativeStrength,
  volatility,
} from "./series"

const MINUTE = 60_000

describe("bars", () => {
  const points = [3, 5, 1, 4, 9].map((value, at) => ({
    ts: at * MINUTE,
    value,
  }))
  it("holds the first, highest, lowest and last price", () => {
    expect(barsOf(points, 3)).toEqual([
      { ts: 0, open: 3, high: 5, low: 1, close: 1 },
      { ts: 3 * MINUTE, open: 4, high: 9, low: 4, close: 9 },
    ])
  })
  it("comes to the same in one step or two", () => {
    expect(longerBars(barsOf(points, 1), 3)).toEqual(barsOf(points, 3))
  })
  it("leaves a gap where there was no price", () => {
    expect(
      barsOf([points[0]!, { ts: 10 * MINUTE, value: 2 }], 1).map(({ ts }) => ts)
    ).toEqual([0, 10 * MINUTE])
  })
  it("keeps a chart readable", () => {
    expect([10, 240, 360, 1_560, 43_200].map(barMinutesFor)).toEqual([
      1, 1, 2, 10, 240,
    ])
  })
})

describe("lines over the price", () => {
  it("averages the last values", () => {
    expect(movingAverage([1, 2, 3, 4], 2)).toEqual([null, 1.5, 2.5, 3.5])
    expect(exponentialAverage([1, 2, 3, 5], 3)).toEqual([null, null, 2, 3.5])
  })
  it("puts the band as far out as asked", () => {
    const { middle, upper, lower } = bands([2, 4, 4, 4, 5, 5, 7, 9], 8, 2)
    expect([middle.at(-1), upper.at(-1), lower.at(-1)]).toEqual([5, 9, 1])
  })
  it("reads strength from 0 to 100", () => {
    expect(relativeStrength([1, 2, 3, 4], 3)).toEqual([null, null, null, 100])
    expect(relativeStrength([4, 3, 2, 1], 3).at(-1)).toBe(0)
    expect(relativeStrength([1, 1, 1], 2).at(-1)).toBe(50)
    // Up 1, down 1, then up 1: Wilder keeps half of the average before it.
    expect(relativeStrength([1, 2, 1, 2], 2).at(-1)).toBe(75)
  })
  it("gives volatility for a year", () => {
    const values = [100, 101, 100, 101, 100]
    const move = Math.log(1.01)
    expect(volatility(values, 4, 60).at(-1)).toBeCloseTo(
      100 * move * Math.sqrt(8_760)
    )
    expect(volatility(values, 4, 60).slice(0, 4)).toEqual([
      null,
      null,
      null,
      null,
    ])
    expect(volatility([], 4, 60)).toEqual([])
  })
  it("never looks ahead", () => {
    const values = Array.from({ length: 60 }, (_, at) => 100 + Math.sin(at) * 5)
    const changed = [
      ...values.slice(0, 40),
      ...values.slice(40).map((v) => v * 3),
    ]
    for (const line of [
      (v: number[]) => movingAverage(v, 7),
      (v: number[]) => exponentialAverage(v, 7),
      (v: number[]) => bands(v, 7, 2).upper,
      (v: number[]) => relativeStrength(v, 7),
      (v: number[]) => volatility(v, 7, 1),
    ])
      expect(line(changed).slice(0, 40)).toEqual(line(values).slice(0, 40))
  })
})

it("splits a running total into days", () => {
  const day = (ts: number) => Math.floor(ts / 10) * 10
  expect(
    dailyChanges(
      [
        { ts: 1, value: 5 },
        { ts: 9, value: 3 },
        { ts: 12, value: 4 },
        { ts: 35, value: -1 },
      ],
      day
    )
  ).toEqual([
    { ts: 0, value: 3 },
    { ts: 10, value: 1 },
    { ts: 30, value: -5 },
  ])
})
