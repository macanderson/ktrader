import { readFileSync } from "node:fs"

import { describe, expect, it } from "vitest"

import { loadCalendar, type CalendarOptions } from "./load"

const NOW = Date.UTC(2026, 11, 28, 15)
const DAY = 24 * 60 * 60_000

const sample = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")

const windows = (...list: [start: string, end: string][]) =>
  JSON.stringify({
    schedule: {
      maintenance_windows: list.map(([start_datetime, end_datetime]) => ({
        start_datetime,
        end_datetime,
      })),
      standard_hours: [],
    },
  })

const calendar = (...entries: [start: string, title: string][]) =>
  [
    "BEGIN:VCALENDAR",
    ...entries.map(
      ([start, title]) =>
        `BEGIN:VEVENT\nDTSTART:${start}\nSUMMARY:${title}\nEND:VEVENT`
    ),
    "END:VCALENDAR",
  ].join("\n")

/** Loads the calendar from answers a test can replace. A number is an HTTP error. */
async function load(
  answers: Record<string, string | number> = {},
  options: Partial<CalendarOptions> = {}
) {
  const all: Record<string, string | number> = {
    "www.bls.gov": sample("bls.ics"),
    "www.bea.gov": sample("bea.ics"),
    "www.federalreserve.gov": sample("fed-meetings.html"),
    "external-api-read.kalshi.com": windows(),
    ...answers,
  }
  const agents: unknown[] = []
  const { events, statuses } = await loadCalendar({
    now: NOW,
    days: 35,
    fetch: (url, init) => {
      agents.push(new Headers(init?.headers).get("user-agent"))
      const answer = all[new URL(url).host] ?? 404
      return Promise.resolve(
        typeof answer === "number"
          ? new Response(null, { status: answer })
          : new Response(answer)
      )
    },
    ...options,
  })
  return {
    events,
    statuses,
    agents,
    errors: Object.fromEntries(statuses.map(({ id, error }) => [id, error])),
    /** The days on which something of this kind happens. */
    days: (kind: string) =>
      events
        .filter(({ id }) => id.startsWith(`${kind}-`))
        .map(({ id }) => id.slice(kind.length + 1)),
  }
}

const OFFICIAL = {
  cpi: ["2027-01-13T13:30"],
  jobs: ["2027-01-08T13:30"],
  ppi: ["2027-01-14T13:30"],
  jolts: ["2027-01-05T15:00"],
  pce: ["2027-01-28T13:30"],
  gdp: ["2027-01-28T13:30"],
  "fed-decision": ["2027-01-27T19:00"],
  "fed-press": ["2027-01-27T19:30"],
  "fed-minutes": ["2026-12-30T19:00"],
}

describe("loadCalendar", () => {
  it("lists every event once, soonest first", async () => {
    const { events, days } = await load()
    expect(Object.keys(OFFICIAL).map((kind) => [kind, days(kind)])).toEqual(
      Object.entries(OFFICIAL)
    )
    const times = events.map(({ ts }) => ts)
    expect(times).toEqual([...times].sort((a, b) => a - b))
    expect(new Set(events.map(({ id }) => id)).size).toBe(events.length)
  })

  it("still knows the dates when every office refuses us", async () => {
    const { days, errors, statuses } = await load({
      "www.bls.gov": 403,
      "www.bea.gov": 500,
      "www.federalreserve.gov": "<html>We moved</html>",
      "external-api-read.kalshi.com": "busy",
    })
    expect(Object.keys(OFFICIAL).map((kind) => [kind, days(kind)])).toEqual(
      Object.entries(OFFICIAL)
    )
    expect(days("kalshi-maintenance")[0]).toBe("2026-12-31T08:00")
    expect(statuses.every(({ okTs }) => okTs === null)).toBe(true)
    expect(errors).toEqual({
      "bls-schedule":
        "Answered with HTTP 403. Using the dates published in December 2026.",
      "bea-schedule":
        "Answered with HTTP 500. Using the dates published in December 2026.",
      "fed-schedule":
        "The page no longer lists meetings the way it did. Using the dates published in December 2026.",
      "kalshi-schedule":
        "The answer has no maintenance dates. Only the weekly maintenance is listed.",
    })
  })

  it("says when a schedule has not been continued", async () => {
    // The BLS sample ends in December, and the next reports are due in January.
    const { errors, statuses } = await load()
    expect(errors).toEqual({
      "bls-schedule":
        "Lists nothing new. Using the dates published in December 2026.",
      "bea-schedule": null,
      "fed-schedule": null,
      "kalshi-schedule": null,
    })
    expect(statuses.every(({ okTs }) => okTs === NOW)).toBe(true)
  })

  it("puts the more important of two simultaneous events first", async () => {
    // The minutes of one meeting come out together with the decision of the next.
    const { events } = await load({}, { now: Date.UTC(2027, 10, 17, 18) })
    const together = events.filter(
      ({ ts }) => ts === Date.UTC(2027, 10, 17, 19)
    )
    expect(together.map(({ title }) => title)).toEqual([
      "Fed interest rate decision",
      "Minutes of the last Fed meeting",
    ])
  })

  it("believes the office when it moves a report", async () => {
    const { days } = await load({
      "www.bls.gov": calendar(["20270121T133000Z", "Consumer Price Index"]),
    })
    expect(days("cpi")).toEqual(["2027-01-21T13:30"])
    expect(days("jobs")).toEqual(OFFICIAL.jobs)
  })

  it("adds maintenance that Kalshi announces", async () => {
    const { events, days } = await load({
      "external-api-read.kalshi.com": windows(
        // Longer than usual on Thursday, and once more on Saturday.
        ["2026-12-31T08:00:00Z", "2026-12-31T12:00:00Z"],
        ["2027-01-02T09:00:00Z", "2027-01-02T09:30:00Z"],
        ["2027-01-03T09:00:00Z", "2027-01-03T09:00:00Z"]
      ),
    })
    expect(days("kalshi-maintenance").slice(0, 3)).toEqual([
      "2026-12-31T08:00",
      "2027-01-02T09:00",
      "2027-01-07T08:00",
    ])
    const [thursday] = events.filter(({ title }) => title.includes("Kalshi"))
    expect(thursday?.quietTo).toBe(Date.UTC(2026, 11, 31, 12, 15))
  })

  it("keeps an event until its quiet time is over", async () => {
    const release = Date.UTC(2027, 0, 13, 13, 30)
    const ids = async (now: number) =>
      (await load({}, { now, days: 1 })).events.map(({ id }) => id)
    expect(await ids(release + 30 * 60_000 - 1)).toContain(
      "cpi-2027-01-13T13:30"
    )
    expect(await ids(release + 30 * 60_000)).not.toContain(
      "cpi-2027-01-13T13:30"
    )
  })

  it("looks two weeks ahead unless told otherwise", async () => {
    const { events } = await load({}, { days: undefined })
    const last = events.at(-1)?.ts ?? 0
    expect(last).toBeLessThan(NOW + 14 * DAY)
    expect(last).toBeGreaterThan(NOW + 13 * DAY)
  })

  it("asks each office once and tells only BLS how to reach its owner", async () => {
    const others = Array<string>(3).fill("feedreader/1.0")
    expect((await load()).agents).toEqual(["feedreader/1.0", ...others])
    const { agents } = await load({}, { contact: "owner@example.com" })
    expect(agents).toEqual(["feedreader/1.0 (owner@example.com)", ...others])
  })
})
