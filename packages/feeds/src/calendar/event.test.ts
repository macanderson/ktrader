import { describe, expect, it } from "vitest"

import { isQuiet, newYorkTime, toEvent, type Plan } from "./event"

const MINUTE = 60_000
const TS = Date.UTC(2027, 0, 13, 13, 30)

const plan = (extra: Partial<Plan> = {}): Plan => ({
  kind: "cpi",
  ts: TS,
  title: "Consumer prices (CPI)",
  source: "Bureau of Labor Statistics",
  url: null,
  impact: 3,
  topic: "inflation",
  ...extra,
})

describe("the quiet time", () => {
  /** Minutes from the event to the start and the end of its quiet time. */
  const around = (extra: Partial<Plan>) => {
    const { quietFrom, quietTo } = toEvent(plan(extra))
    return [(quietFrom - TS) / MINUTE, (quietTo - TS) / MINUTE]
  }

  it("grows with the impact", () => {
    expect(around({ impact: 1 })).toEqual([0, 5])
    expect(around({ impact: 2 })).toEqual([-5, 15])
    expect(around({ impact: 3 })).toEqual([-15, 30])
  })

  it("lasts through an event that goes on for a while", () => {
    expect(around({ impact: 2, minutes: 120 })).toEqual([-5, 135])
  })

  it("includes its first moment but not its last", () => {
    const events = [toEvent(plan())]
    expect(isQuiet(events, TS - 15 * MINUTE - 1)).toBe(false)
    expect(isQuiet(events, TS - 15 * MINUTE)).toBe(true)
    expect(isQuiet(events, TS)).toBe(true)
    expect(isQuiet(events, TS + 30 * MINUTE - 1)).toBe(true)
    expect(isQuiet(events, TS + 30 * MINUTE)).toBe(false)
  })

  it("is on when any one event is on", () => {
    const events = [toEvent(plan({ ts: TS + 1e9 })), toEvent(plan())]
    expect(isQuiet(events, TS)).toBe(true)
    expect(isQuiet([], TS)).toBe(false)
  })
})

describe("toEvent", () => {
  it("carries everything the page needs and nothing else", () => {
    expect(toEvent(plan({ minutes: 60 }))).toEqual({
      id: "cpi-2027-01-13T13:30",
      ts: TS,
      title: "Consumer prices (CPI)",
      source: "Bureau of Labor Statistics",
      url: null,
      impact: 3,
      topic: "inflation",
      quietFrom: TS - 15 * MINUTE,
      quietTo: TS + 90 * MINUTE,
      exact: true,
    })
  })
})

describe("newYorkTime", () => {
  it.each([
    ["2027-03-13", "2027-03-13T13:30:00.000Z"],
    ["2027-03-14", "2027-03-14T12:30:00.000Z"],
    ["2027-11-06", "2027-11-06T12:30:00.000Z"],
    ["2027-11-07", "2027-11-07T13:30:00.000Z"],
  ])("finds half past eight on %s", (day, instant) => {
    expect(new Date(newYorkTime(day, "08:30")).toISOString()).toBe(instant)
  })

  it("refuses the hour that is skipped in March", () => {
    expect(() => newYorkTime("2027-03-14", "02:30")).toThrow(RangeError)
  })
})
