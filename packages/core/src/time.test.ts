import { describe, expect, it } from "vitest"

import { fromNewYork, newYork, newYorkDay, newYorkDayStart } from "./time"

const at = (iso: string): number => Date.parse(iso)

describe("New York time", () => {
  it("knows winter and summer time", () => {
    expect(newYork(at("2026-12-27T20:15:30Z"))).toEqual({
      year: 2026,
      month: 12,
      day: 27,
      hour: 15,
      minute: 15,
      second: 30,
      weekday: 0,
      offset: -300,
    })
    expect(newYork(at("2026-07-04T03:59:59Z"))).toMatchObject({
      month: 7,
      day: 3,
      hour: 23,
      offset: -240,
    })
  })

  it("switches at the right second", () => {
    expect(newYork(at("2027-03-14T06:59:59Z"))).toMatchObject({
      hour: 1,
      offset: -300,
    })
    expect(newYork(at("2027-03-14T07:00:00Z"))).toMatchObject({
      hour: 3,
      offset: -240,
    })
    expect(newYork(at("2026-11-01T05:59:59Z"))).toMatchObject({
      hour: 1,
      offset: -240,
    })
    expect(newYork(at("2026-11-01T06:00:00Z"))).toMatchObject({
      hour: 1,
      offset: -300,
    })
  })

  it("converts back, including the skipped and the repeated hour", () => {
    expect(fromNewYork(2026, 12, 27, 15)).toBe(at("2026-12-27T20:00:00Z"))
    expect(fromNewYork(2027, 3, 14, 2, 30)).toBeNull()
    expect(fromNewYork(2026, 11, 1, 1)).toBe(at("2026-11-01T05:00:00Z"))
    expect(fromNewYork(2026, 11, 1, 1, 0, true)).toBe(
      at("2026-11-01T06:00:00Z")
    )
    expect(fromNewYork(2026, 12, 27, 15, 0, true)).toBeNull()
  })

  it("round-trips every hour of two years", () => {
    for (
      let ts = at("2026-01-01T00:00:00Z");
      ts < at("2028-01-01T00:00:00Z");
      ts += 3_600_000
    ) {
      const { year, month, day, hour, minute } = newYork(ts)
      const back = [
        fromNewYork(year, month, day, hour, minute),
        fromNewYork(year, month, day, hour, minute, true),
      ]
      expect(back).toContain(ts)
    }
  })

  it("turns the day over at midnight in New York", () => {
    expect(newYorkDay(at("2026-12-28T04:59:59Z"))).toBe("2026-12-27")
    expect(newYorkDay(at("2026-12-28T05:00:00Z"))).toBe("2026-12-28")
    expect(newYorkDayStart(at("2026-11-01T20:00:00Z"))).toBe(
      at("2026-11-01T04:00:00Z")
    )
    expect(newYorkDayStart(at("2027-03-14T20:00:00Z"))).toBe(
      at("2027-03-14T05:00:00Z")
    )
  })
})
