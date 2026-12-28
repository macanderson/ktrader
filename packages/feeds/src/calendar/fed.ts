/** The meetings at which the Federal Reserve sets interest rates. */
import { SourceError } from "../http"
import { newYorkTime, type Plan } from "./event"

export const FED_URL =
  "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"

/** Days on which a decision is announced, as published in December 2026. Extend once a year. */
const KNOWN_DAYS = [
  "2026-12-09",
  "2027-01-27",
  "2027-03-17",
  "2027-04-28",
  "2027-06-09",
  "2027-07-28",
  "2027-09-15",
  "2027-10-27",
  "2027-11-17",
  "2028-01-26",
]

/** The page says that minutes are released three weeks after the date of the policy decision. */
const THREE_WEEKS = 21 * 24 * 60 * 60_000

/** The page gives only days. The times of day are the same for every meeting. */
function plansFor(decisionDay: string): Plan[] {
  const minutesDay = new Date(Date.parse(decisionDay) + THREE_WEEKS)
    .toISOString()
    .slice(0, 10)
  const fed = {
    source: "Federal Reserve",
    url: FED_URL,
    topic: "rates",
  } as const
  return [
    {
      ...fed,
      kind: "fed-decision",
      title: "Fed interest rate decision",
      ts: newYorkTime(decisionDay, "14:00"),
      impact: 3,
    },
    {
      ...fed,
      kind: "fed-press",
      title: "Fed press conference",
      ts: newYorkTime(decisionDay, "14:30"),
      minutes: 60,
      impact: 3,
    },
    {
      ...fed,
      kind: "fed-minutes",
      title: "Minutes of the last Fed meeting",
      ts: newYorkTime(minutesDay, "14:00"),
      impact: 2,
    },
  ]
}

export const KNOWN_FED_PLANS: readonly Plan[] = KNOWN_DAYS.flatMap(plansFor)

const YEAR = /(\d{4}) FOMC Meetings([\s\S]*?)(?=\d{4} FOMC Meetings|$)/g
const MEETING =
  /fomc-meeting__month[^>]*>\s*<strong>([^<]+)<[\s\S]*?fomc-meeting__date[^>]*>([^<]+)</g
const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ")

/** The page has one block a year, in which a meeting is "March" and "16-17*", or "Apr/May" and "30-1". */
export function readFedMeetings(html: string): Plan[] {
  const days = [...html.matchAll(YEAR)].flatMap(([, year = "", block = ""]) =>
    [...block.matchAll(MEETING)].flatMap(([, months = "", dates = ""]) => {
      // The decision comes on the last day. A vote in writing has only one day, and no fixed time.
      const date = /^\d+-(\d+)\*?$/.exec(dates.trim())?.[1]
      const name = months.trim().split("/").at(-1)?.slice(0, 3).toLowerCase()
      const month = MONTHS.indexOf(name ?? "") + 1
      return date === undefined || month === 0
        ? []
        : [`${year}-${String(month).padStart(2, "0")}-${date.padStart(2, "0")}`]
    })
  )
  if (days.length === 0)
    throw new SourceError("The page no longer lists meetings the way it did.")
  return days.flatMap(plansFor)
}
