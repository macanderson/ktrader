/** What the process with the packages keeps of the prices of underlyings. */
import { describe, expect, it } from "vitest"

import {
  MINUTES_KEPT_MS,
  PackageReadings,
  SECONDS_KEPT_MS,
} from "./package-readings"
import { OPEN } from "./testing/bench"

const MINUTE = 60_000
const at = (ts: number, more: { coin?: string; provenTs?: number } = {}) => {
  const { coin, ...tick } = more
  return {
    type: "index" as const,
    ...(coin !== undefined && { coin }),
    tick: { ts, value: ts - OPEN, source: "official" as const, ...tick },
  }
}

describe("the readings that are kept", () => {
  it("are each there once, in order, for each underlying apart", () => {
    const kept = new PackageReadings()
    const added = [
      at(OPEN + 2_000),
      at(OPEN + 1_000, { coin: "OTHER" }),
      at(OPEN + 2_000),
      // Late, and the same one known to be right for longer.
      at(OPEN + 1_500),
      at(OPEN + 2_000, { provenTs: OPEN + 2_500 }),
      // Not the last of its second any more.
      at(OPEN + 1_400),
    ].map((event) => kept.add(event))
    expect(added).toEqual([true, true, false, false, true, false])
    expect(kept.all().map(({ tick }) => tick.ts - OPEN)).toEqual([1_000, 2_000])
  })

  it("have every second of the last hours, and of the time before the last one of each minute", () => {
    const kept = new PackageReadings()
    const end = OPEN + SECONDS_KEPT_MS + 3 * MINUTE
    // The last second of the second minute never came.
    for (let ts = OPEN + 1_000; ts <= end; ts += 1_000)
      if (ts !== OPEN + 2 * MINUTE) kept.add(at(ts))
    const times = kept.all().map(({ tick }) => tick.ts - OPEN)
    expect(times.slice(0, 2)).toEqual([MINUTE, 2 * MINUTE - 1_000])
    // A minute is thinned out once the next one has begun.
    expect(times.length).toBeGreaterThanOrEqual(SECONDS_KEPT_MS / 1_000)
    expect(times.length).toBeLessThan(SECONDS_KEPT_MS / 1_000 + 3 * 60)
  })

  it("have a gap when the reading of a whole minute is missing, and only then", () => {
    const kept = new PackageReadings()
    const isAfterGap = (ms: number): boolean => {
      const event = at(OPEN + ms)
      const is = kept.isAfterGap(event)
      kept.add(event)
      return is
    }
    // Before the first there is none. Lost seconds within a minute are none.
    expect([1_000, 30_000, MINUTE, 2 * MINUTE - 1_000].map(isAfterGap)).toEqual(
      [false, false, false, false]
    )
    // One lost second, and it was the one of the minute.
    expect(isAfterGap(2 * MINUTE + 1_000)).toBe(true)
    expect(isAfterGap(3 * MINUTE)).toBe(false)
  })

  it("do not grow for ever", () => {
    const kept = new PackageReadings()
    const minutes = MINUTES_KEPT_MS / MINUTE
    for (let i = 0; i < minutes + 500; i++) kept.add(at(OPEN + i * MINUTE))
    expect(kept.all().length).toBeLessThanOrEqual(minutes + 1)
    expect(kept.add(at(OPEN))).toBe(false)
  })
})
