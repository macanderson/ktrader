import type { CalendarEvent } from "@ktrader/core"
import { memoryStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import {
  type CalendarLog,
  eventsBetween,
  logCalendar,
  NEWS_MEMORY,
  readCalendarLog,
} from "./calendar-log"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = Date.UTC(2027, 0, 11)

/** An event that keeps rules out from 15 minutes before until 30 minutes after. */
const event = (id: string, ts: number): CalendarEvent => ({
  id: `${id}-${new Date(ts).toISOString().slice(0, 16)}`,
  ts,
  title: "A made-up number",
  source: "Test",
  url: null,
  impact: 3,
  topic: "inflation",
  quietFrom: ts - 15 * MINUTE,
  quietTo: ts + 30 * MINUTE,
  exact: true,
})
const known = ({ id, quietFrom, quietTo }: CalendarEvent) => ({
  id,
  quietFrom,
  quietTo,
})

/** The log after the calendar was read at each of these moments. */
const logOf = (
  ...reads: [now: number, calendar: CalendarEvent[]][]
): CalendarLog =>
  reads.reduce<CalendarLog | undefined>(
    (log, [now, calendar]) => logCalendar(log, calendar, now),
    undefined
  ) ?? { since: 0, events: [] }

describe("logCalendar", () => {
  const cpi = event("cpi", NOW + 2 * DAY)
  const jobs = event("jobs", NOW + 3 * DAY)

  it("says of every event since when the calendar had it", () => {
    const log = logOf(
      [NOW, [cpi]],
      [NOW + 6 * HOUR, [cpi]],
      [NOW + 12 * HOUR, [cpi, jobs]],
      // Both are over, and the calendar lists only what is to come.
      [NOW + 4 * DAY, []]
    )
    expect(log).toEqual({
      since: NOW,
      events: [
        { ...known(cpi), knownFrom: NOW },
        { ...known(jobs), knownFrom: NOW + 12 * HOUR },
      ],
    })
  })

  it("goes with an office that moves an event", () => {
    const later = event("cpi", NOW + 5 * DAY)
    // In time: the first date kept nobody out.
    expect(logOf([NOW, [cpi]], [NOW + DAY, [later]]).events).toEqual([
      { ...known(later), knownFrom: NOW + DAY },
    ])
    // In its quiet time: until then it did keep rules out.
    expect(logOf([NOW, [cpi]], [cpi.ts, [later]]).events).toEqual([
      { ...known(cpi), knownFrom: NOW, knownTo: cpi.ts },
      { ...known(later), knownFrom: cpi.ts },
    ])
    // Longer than it was announced: another quiet time.
    const longer = { ...cpi, quietTo: cpi.quietTo + HOUR }
    expect(logOf([NOW, [cpi]], [cpi.ts, [longer]]).events).toEqual([
      { ...known(cpi), knownFrom: NOW, knownTo: cpi.ts },
      { ...known(longer), knownFrom: cpi.ts },
    ])
  })

  it("lists an event once more when it left and came back in its quiet time", () => {
    const [left, back] = [cpi.ts, cpi.ts + 10 * MINUTE]
    expect(logOf([NOW, [cpi]], [left, []], [back, [cpi]]).events).toEqual([
      { ...known(cpi), knownFrom: NOW, knownTo: left },
      { ...known(cpi), knownFrom: back },
    ])
  })

  it("leaves out an event that was over when the calendar was read", () => {
    expect(logOf([cpi.quietTo, [cpi]]).events).toEqual([])
    expect(logOf([cpi.quietTo - 1, [cpi]]).events).toHaveLength(1)
  })

  it("forgets what is older than sixty days, and does not speak for those days any more", () => {
    const now = cpi.quietTo + 60 * DAY
    const before = logOf([NOW, [cpi, jobs]])
    expect(logCalendar(before, [], now - 1)).toMatchObject({
      since: now - 1 - 60 * DAY,
      events: [known(cpi), known(jobs)],
    })
    expect(logCalendar(before, [], now)).toMatchObject({
      since: now - 60 * DAY,
      events: [known(jobs)],
    })
  })
})

describe("eventsBetween", () => {
  const cpi = event("cpi", NOW + DAY)
  const log = logOf([NOW, [cpi]])
  const between = (from: number, to: number) =>
    eventsBetween(log, from, to)?.length ?? null

  it("gives the events whose quiet time touches a stretch", () => {
    expect(between(NOW, cpi.quietFrom)).toBe(0)
    expect(between(NOW, cpi.quietFrom + 1)).toBe(1)
    expect(between(cpi.quietTo - 1, NOW + 2 * DAY)).toBe(1)
    expect(between(cpi.quietTo, NOW + 2 * DAY)).toBe(0)
  })

  it("knows nothing of a stretch that began before the log", () => {
    expect(between(NOW - 1, NOW + 2 * DAY)).toBeNull()
    expect(eventsBetween(null, NOW, NOW + DAY)).toBeNull()
  })
})

describe("readCalendarLog", () => {
  it("reads it out of what the news job keeps, and nothing where there is none", async () => {
    const store = memoryStore()
    expect(await readCalendarLog(store)).toBeNull()
    await store.write(NEWS_MEMORY, JSON.stringify({ ts: NOW }))
    expect(await readCalendarLog(store)).toBeNull()
    const log = logOf([NOW, [event("cpi", NOW + DAY)]])
    const write = (calendarLog: unknown) =>
      store.write(NEWS_MEMORY, JSON.stringify({ ts: NOW, calendarLog }))
    await write(log)
    expect(await readCalendarLog(store)).toEqual(log)
    await write({ ...log, since: null })
    expect(await readCalendarLog(store)).toBeNull()
  })
})
