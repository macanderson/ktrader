import { expect, it } from "vitest"
import type { CalendarEvent } from "../news"
import { isQuiet, nextEvent } from "./calendar"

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
