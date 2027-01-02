import { describe, expect, it } from "vitest"

import type { DayView } from "./api"
import {
  daysReadWords,
  missingCount,
  missingEventsOf,
  missingWords,
} from "./missing"

const day = (date: number, missingEvents?: number): DayView => ({
  name: `${date}.bin`,
  day: `2026-10-${String(date).padStart(2, "0")}`,
  from: 0,
  to: 1,
  markets: 93,
  bytes: 1_000,
  locked: false,
  missingEvents,
})

describe("daysReadWords", () => {
  const empty = (date: number, missingEvents = 96) => ({
    ...{ day: `2026-10-${String(date).padStart(2, "0")}`, to: 1 },
    ...{ missingEvents, locked: false },
  })

  it("says how many days there were and which", () => {
    const read = (days: string[]) => daysReadWords(days, undefined)
    expect(read(["2026-10-05", "2026-10-06", "2026-10-08"])).toBe(
      "It had 3 days of data, Oct 5 to Oct 8, 2026."
    )
    expect(read(["2026-10-05"])).toBe("It had 1 day of data, Oct 5, 2026.")
    expect(read([])).toBeNull()
  })

  it("names the days without any data, however many others lack an event", () => {
    const some = [1, 2, 3, 4, 5, 6].map((date) => day(date, 1))
    const days = some.map((one) => one.day)
    expect(daysReadWords(days, missingEventsOf(some, [empty(7)]))).toBe(
      "It had 6 days of data, Oct 1 to Oct 6, 2026. 1 more day has no data: Oct 7, 2026."
    )
    const many = [7, 8, 9, 10, 11, 12, 13].map((date) => empty(date))
    expect(daysReadWords(days, missingEventsOf(some, many))).toMatch(
      / 7 more days have no data: Oct 7, 2026; .*; Oct 11, 2026; 2 other days\.$/
    )
  })

  it("leaves out a day that has nothing to miss, and days with holes", () => {
    const some = [day(9, 4), day(12, 0)]
    expect(
      daysReadWords(["2026-10-09"], missingEventsOf(some, [empty(10, 0)]))
    ).toBe("It had 1 day of data, Oct 9, 2026.")
  })
})

describe("missingWords", () => {
  it("says nothing about days that are whole, nor about an older run", () => {
    const missing = missingEventsOf([day(5, 0), day(6, 0)], [])
    expect(missingWords(missing)).toEqual([])
    expect(missingCount(missing)).toBeNull()
    expect(missingWords(undefined)).toEqual([])
    expect(missingCount(undefined)).toBeNull()
  })

  it("names the days that lack events, and a day that is missing whole", () => {
    const missing = missingEventsOf(
      [day(5, 3), day(6, 0), day(8, 1)],
      [{ day: "2026-10-07", to: 1, missingEvents: 96, locked: false }]
    )
    expect(missingWords(missing)).toEqual([
      "100 events are missing from these days, because Kalshi gave no result or no prices for them in time: Oct 5, 2026 (3); Oct 7, 2026 (96, the whole day); Oct 8, 2026 (1).",
    ])
    expect(missingCount(missing)).toBe("100 events missing")
  })

  it("says nothing about a day on which the price of the contracts was not made", () => {
    const missing = missingEventsOf(
      [day(9, 0), day(12, 0)],
      [{ day: "2026-10-10", to: 1, missingEvents: 0, locked: false }]
    )
    expect(missingWords(missing)).toEqual([])
    expect(missingCount(missing)).toBeNull()
  })

  it("speaks of one event, and cuts a long list of days", () => {
    expect(missingWords(missingEventsOf([day(5, 1)], []))).toEqual([
      "1 event is missing from these days, because Kalshi gave no result or no prices for it in time: Oct 5, 2026 (1).",
    ])
    const many = [5, 6, 7, 8, 9, 10, 11].map((date) => day(date, 2))
    expect(missingWords(missingEventsOf(many, []))[0]).toMatch(
      /^14 events .* Oct 9, 2026 \(2\); 2 other days\.$/
    )
  })

  it("does not take a day that nobody counted for a whole one", () => {
    expect(missingWords(missingEventsOf([day(5), day(6)], []))).toEqual([
      "2 days were saved before missing events were counted, so they may lack some too.",
    ])
  })
})
