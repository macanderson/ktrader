import type { CalendarEvent } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import type { DayView } from "./api"
import { calendarOf, ignoredWords, missingIn } from "./calendar"

const event: CalendarEvent = {
  id: "test",
  ts: 50,
  title: "A made-up number",
  source: "Test",
  url: null,
  impact: 3,
  topic: "inflation",
  quietFrom: 40,
  quietTo: 60,
  exact: true,
}
const day = (from: number, events?: CalendarEvent[]): DayView => ({
  name: `day-${from}.bin`,
  day: "2026-10-05",
  from,
  to: from + 100,
  markets: 1,
  bytes: 1,
  locked: false,
  ...(events && { events }),
})

describe("the events of a dataset", () => {
  it("go to the engine with their days, also when nothing was due", () => {
    expect(calendarOf([day(0, [event]), day(100, []), day(200)])).toEqual([
      { from: 0, to: 100, events: [event] },
      { from: 100, to: 200, events: [] },
    ])
  })

  it("are missing as soon as one day has none", () => {
    expect(missingIn([day(0, [event]), day(100, [])])).toEqual([])
    expect(missingIn([day(0, [event]), day(100)])).toEqual(["skipNews"])
  })

  it("are spoken of only when a run went without them", () => {
    expect(ignoredWords(["skipNews"])).toEqual([
      expect.stringContaining("did not stay out around scheduled news"),
    ])
    expect(ignoredWords([])).toEqual([])
    // A result from before says nothing about it.
    expect(ignoredWords(undefined)).toEqual([])
  })
})
