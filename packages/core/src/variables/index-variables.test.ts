import { describe, expect, it } from "vitest"

import { ms, seen, valuesOf } from "./testing.by-hand"
import type { MarketEvent } from "./events"
import { createRegistry } from "./registry"
import { checkSettings, INDEX_SPANS_SECONDS, swingStepOf } from "./settings"
import { MORE_SETTINGS } from "./testing"

const registry = createRegistry(MORE_SETTINGS)
const valuesAt = (some: readonly MarketEvent[], at: number) =>
  valuesOf(registry, some, at)

const reading = (at: number, value: number, index = "TESTI"): MarketEvent => ({
  type: "index",
  index,
  ts: ms(at),
  value,
  ...seen(at),
})
/** The index stands at each value for 15 seconds. */
const steps = (...values: number[]): MarketEvent[] =>
  values.flatMap((value, i) =>
    Array.from({ length: i === values.length - 1 ? 1 : 15 }, (_, s) =>
      reading(15 * i + s, value)
    )
  )

describe("the index, counted by hand", () => {
  // Readings at 0, 15, 30, 45 and 60 seconds, seen at second 61.
  const some = steps(100, 110, 99, 99, 108.9)

  it("its level and its age", () => {
    expect(valuesAt(some, 61)).toMatchObject({
      index_level: 108.9,
      index_age: 1,
    })
    expect(valuesAt(some, 64)).toMatchObject({
      index_level: null,
      index_age: 4,
    })
  })

  it("how it moved, swung and ranged over longer spans", () => {
    const at61 = valuesAt(some, 61)
    expect(at61.index_move_60s).toBeCloseTo(0.089, 12)
    expect(at61.index_move_30s).toBeCloseTo(0.1, 12)
    // Up 10%, down 10%, nothing, up 10%.
    expect(at61.index_swing_60s).toBeCloseTo(Math.sqrt(0.03 / 60), 12)
    expect(at61.index_swing_30s).toBeCloseTo(Math.sqrt(0.01 / 30), 12)
    expect(at61.index_trend_60s).toBeCloseTo(0.089 / 0.3, 12)
    expect(at61.index_trend_30s).toBeCloseTo(1, 12)
    expect(at61.index_range_60s).toBeCloseTo(11 / 108.9, 12)
    expect(at61.index_place_in_range_60s).toBeCloseTo(9.9 / 11, 12)
  })

  it("a span ends at the newest reading that is old enough, whatever fraction the age is", () => {
    const rising = Array.from({ length: 121 }, (_, i) => reading(i, 100 + i))
    // At second 101. With 2.005 s the newest is that of second 98, with 4.01 s that of 96.
    for (const [index, newest] of [
      [2.005, 198],
      [3.018, 197],
      [4.01, 196],
    ] as const) {
      const uneven = createRegistry({
        ...MORE_SETTINGS,
        ageSeconds: { ...MORE_SETTINGS.ageSeconds, index },
      })
      const values = valuesOf(uneven, rising, 101)
      for (const span of [30, 60]) {
        expect(values[`index_trend_${span}s`]).toBe(1)
        expect(values[`index_range_${span}s`]).toBeCloseTo(span / newest, 12)
        expect(values[`index_place_in_range_${span}s`]).toBe(1)
      }
      // The largest share is the first of the five moves, and no sixth is there.
      expect(values.index_largest_move_5s).toBeCloseTo(1 / (newest - 5), 12)
    }
  })

  it("its largest move of one second keeps its sign", () => {
    expect(valuesAt(some, 31).index_largest_move_15s).toBeCloseTo(-0.1, 12)
    expect(valuesAt(some, 45).index_largest_move_5s).toBe(0)
  })

  it("a span with too many holes is not known, and one reading may be missing", () => {
    const seconds = Array.from({ length: 121 }, (_, i) => reading(i, 100 + i))
    const without = (...gone: number[]) =>
      seconds.filter((_, i) => !gone.includes(i))
    expect(valuesAt(without(80), 101).index_largest_move_60s).not.toBeNull()
    expect(valuesAt(without(70, 80, 90), 101).index_largest_move_60s).toBeNull()
    // Of four moves each counts.
    expect(valuesAt(without(85), 101).index_swing_60s).toBeNull()
    expect(valuesAt(without(84), 101).index_swing_60s).not.toBeNull()
  })

  it("the move of another index stands beside each, also while this one is silent", () => {
    const other = createRegistry({
      ...MORE_SETTINGS,
      leadingIndexes: ["LEAD_RTI"],
    })
    const lead = Array.from({ length: 1_000 }, (_, i) =>
      reading(i, 100 + Math.floor(i / 900), "LEAD_RTI")
    )
    const at = (second: number) =>
      valuesOf(other, [...lead, reading(1, 50)], second)
    expect(at(901).move_of_lead_rti_5s).toBeCloseTo(0.01, 12)
    expect(at(910).move_of_lead_rti_5s).toBe(0)
  })

  it("the order in which late readings come changes nothing", () => {
    const late = some.map((event, i) =>
      i % 7 === 3 ? { ...event, seenTs: event.seenTs + 850 } : event
    )
    expect(valuesAt(late, 61)).toEqual(valuesAt(some, 61))
  })
})

describe("the spans of the index", () => {
  it("take steps of 15 seconds, and more above four hours", () => {
    expect(INDEX_SPANS_SECONDS.map(swingStepOf)).toEqual([
      15, 15, 15, 15, 15, 30, 90,
    ])
    expect([15, 40, 0, 86_401].map(swingStepOf)).toEqual([
      null,
      null,
      null,
      null,
    ])
  })

  it("are refused when they do not divide, and an index that is named twice is too", () => {
    const check = (more: object) => () =>
      checkSettings({ ...MORE_SETTINGS, ...more })
    expect(check({ indexSpansSeconds: INDEX_SPANS_SECONDS })).not.toThrow()
    expect(check({ indexSpansSeconds: [40] })).toThrow("indexSpansSeconds")
    expect(check({ indexSpansSeconds: [60, 30] })).toThrow("indexSpansSeconds")
    expect(check({ leadingIndexes: ["A_RTI", "a-rti"] })).toThrow(
      "leadingIndexes"
    )
  })

  it("reach back further than anything else does", () => {
    const hour = createRegistry({
      ...MORE_SETTINGS,
      indexSpansSeconds: [3_600],
    })
    const some = Array.from({ length: 3_701 }, (_, i) =>
      reading(i, i <= 100 ? 100 : 200)
    )
    expect(MORE_SETTINGS.barReachSeconds).toBeLessThan(3_600)
    expect(valuesOf(hour, some, 3_701)).toMatchObject({
      index_move_3600s: 1,
      index_trend_3600s: 1,
      index_place_in_range_3600s: 1,
    })
    expect(valuesOf(hour, some, 3_600).index_move_3600s).toBeNull()
  })
})
