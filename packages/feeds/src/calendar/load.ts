/** Puts the calendar together. For the server: browsers may not read most of the schedules. */
import {
  newYorkDay,
  type CalendarEvent,
  type SourceStatus,
} from "@ktrader/core"

import {
  explain,
  getText,
  SourceError,
  userAgentFor,
  type Fetch,
} from "../http"
import { get, parseJson, time } from "../json"
import { toEvent, type Plan } from "./event"
import { FED_URL, KNOWN_FED_PLANS, readFedMeetings } from "./fed"
import { fixedPlans, MAINTENANCE } from "./fixed"
import { parseCalendar } from "./ics"
import { findReleases, KNOWN_RELEASES } from "./releases"

export interface Calendar {
  /** Soonest first. Includes events whose quiet time is still on. */
  events: CalendarEvent[]
  statuses: SourceStatus[]
}

export interface CalendarOptions {
  now: number
  /** How far to look ahead. */
  days?: number
  /** The owner's email address. Only the offices that ask for one are told (`userAgentFor`). */
  contact?: string
  fetch?: Fetch
}

interface Schedule {
  id: string
  label: string
  url: string
  /** It always has something to come, unless nobody keeps it up to date. */
  isRegular: boolean
  /** What the calendar shows without it. */
  fallback: string
  read: (body: string) => Plan[]
}

/** How many days ahead a reading of the calendar reaches. */
export const CALENDAR_DAYS = 14

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const KNOWN_DATES = "Using the dates published in December 2026."

const SCHEDULES: readonly Schedule[] = [
  {
    id: "bls-schedule",
    label: "BLS release dates",
    url: "https://www.bls.gov/schedule/news_release/bls.ics",
    isRegular: true,
    fallback: KNOWN_DATES,
    read: (body) => findReleases(parseCalendar(body)),
  },
  {
    id: "bea-schedule",
    label: "BEA release dates",
    url: "https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics",
    isRegular: true,
    fallback: KNOWN_DATES,
    read: (body) => findReleases(parseCalendar(body)),
  },
  {
    id: "fed-schedule",
    label: "Fed meeting dates",
    url: FED_URL,
    isRegular: true,
    fallback: KNOWN_DATES,
    read: readFedMeetings,
  },
  {
    id: "kalshi-schedule",
    label: "Kalshi maintenance dates",
    url: "https://external-api-read.kalshi.com/trade-api/v2/exchange/schedule",
    isRegular: false,
    fallback: "Only the weekly maintenance is listed.",
    read: readMaintenance,
  },
]

/** One request to each office, so a few times a day is plenty. Always returns the events it can know. */
export async function loadCalendar({
  now,
  days = CALENDAR_DAYS,
  contact,
  fetch,
}: CalendarOptions): Promise<Calendar> {
  const answers = await Promise.all(
    SCHEDULES.map((schedule) => readSchedule(schedule, now, contact, fetch))
  )
  const live = answers.flatMap(({ plans }) => plans)
  const listed = new Set(live.map(kindAndMonth))
  const known = [...KNOWN_RELEASES, ...KNOWN_FED_PLANS].filter(
    (plan) => !listed.has(kindAndMonth(plan))
  )
  const events = new Map(
    [...fixedPlans(now, days), ...known, ...live]
      .map(toEvent)
      .map((event) => [event.id, event])
  )
  return {
    events: [...events.values()]
      .filter(({ ts, quietTo }) => quietTo > now && ts < now + days * DAY)
      .sort((a, b) => a.ts - b.ts || b.impact - a.impact),
    statuses: answers.map(({ status }) => status),
  }
}

async function readSchedule(
  { id, label, url, isRegular, fallback, read }: Schedule,
  now: number,
  contact: string | undefined,
  fetch: Fetch | undefined
): Promise<{ plans: Plan[]; status: SourceStatus }> {
  try {
    const headers = { "User-Agent": userAgentFor(url, contact) }
    const { body } = await getText(url, { fetch, headers })
    const plans = read(body)
    const isStale = isRegular && !plans.some(({ ts }) => ts > now)
    return {
      plans,
      status: {
        id,
        label,
        okTs: now,
        error: isStale ? `Lists nothing new. ${fallback}` : null,
      },
    }
  } catch (error) {
    return {
      plans: [],
      status: {
        id,
        label,
        okTs: null,
        error: `${explain(error)} ${fallback}`,
      },
    }
  }
}

/** Maintenance besides the weekly one, https://docs.kalshi.com/api-reference/exchange/get-exchange-schedule */
function readMaintenance(body: string): Plan[] {
  const windows = get(get(parseJson(body), "schedule"), "maintenance_windows")
  if (!Array.isArray(windows))
    throw new SourceError("The answer has no maintenance dates.")
  return windows.flatMap((window) => {
    const ts = time(get(window, "start_datetime"))
    const end = time(get(window, "end_datetime"))
    return ts === null || end === null || end <= ts
      ? []
      : [{ ...MAINTENANCE, ts, minutes: (end - ts) / MINUTE }]
  })
}

/** Offices move a release within its month, so a known day gives way to any live one in the same month. */
function kindAndMonth({ kind, ts }: Plan): string {
  return `${kind} ${newYorkDay(ts).slice(0, 7)}`
}
