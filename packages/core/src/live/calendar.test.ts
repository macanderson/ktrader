import { expect, it } from "vitest"
import type { CalendarEvent, KnownEvent } from "../news"
import { calendarOf, isQuiet, nextEvent, wasQuiet } from "./calendar"

const event = (
  id: string,
  ts: number,
  impact: CalendarEvent["impact"],
  [quietFrom, quietTo]: [number, number]
): CalendarEvent => ({
  id,
  ts,
  title: id,
  source: "test",
  url: null,
  impact,
  topic: "rates",
  quietFrom,
  quietTo,
  exact: true,
})

const events = [
  event("fed", 200, 3, [150, 300]),
  event("survey", 100, 1, [100, 110]),
  event("jobs", 250, 2, [240, 260]),
  event("gdp", 900, 2, [890, 910]),
]

it("is quiet from the first moment until just before the last", () => {
  const quiet = [99, 100, 109, 110, 149, 150, 299, 300].map((now) =>
    isQuiet(events, now)
  )
  expect(quiet).toEqual([false, true, true, false, false, true, true, false])
})

it("names the event that keeps things quiet, or else the next one that matters", () => {
  const names = [0, 105, 160, 201, 245, 251, 270, 310, 895, 1_000].map(
    (now) => nextEvent(events, now)?.id ?? null
  )
  expect(names).toEqual([
    // The survey never counts: it is background.
    "fed",
    "fed",
    "fed",
    // The Fed has spoken and it is still quiet. From 240 on the jobs report is ahead.
    "fed",
    "jobs",
    "fed",
    "fed",
    "gdp",
    "gdp",
    null,
  ])
})

it("was quiet at a past moment only by events that the calendar had by then", () => {
  const quietAt = (known: Pick<KnownEvent, "knownFrom" | "knownTo">) =>
    [149, 150, 199, 200, 249, 250, 299, 300].filter((then) =>
      wasQuiet([{ id: "fed", quietFrom: 150, quietTo: 300, ...known }], then)
    )
  // Known long before: the same moments as for a live engine.
  expect(quietAt({ knownFrom: 0 })).toEqual([150, 199, 200, 249, 250, 299])
  // From the moment on at which it became known, and not one before.
  expect(quietAt({ knownFrom: 200 })).toEqual([200, 249, 250, 299])
  expect(quietAt({ knownFrom: 300 })).toEqual([])
  // Until the moment at which it left the calendar.
  expect(quietAt({ knownFrom: 0, knownTo: 250 })).toEqual([150, 199, 200, 249])
})

it("gives a test the days with a list of events, also when nothing was due", () => {
  const event = { id: "fed", quietFrom: 40, quietTo: 60, knownFrom: 0 }
  const days = [
    { from: 0, to: 100, events: [event], markets: 1 },
    { from: 100, to: 200, events: [] },
    { from: 200, to: 300 },
  ]
  expect(calendarOf(days)).toEqual([
    { from: 0, to: 100, events: [event] },
    { from: 100, to: 200, events: [] },
  ])
})
