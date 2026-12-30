/**
 * What the bots' calendar held at every moment of the last weeks, so that a test on past
 * days stays out of the market when the bot did, and never knows of an event before the
 * bot knew of it.
 *
 * It is a part of the document that the news job keeps for itself, beside the calendar
 * that it describes: one write changes both, so the log never lacks a change that the bots
 * saw. A version of the job that does not know the log drops it, and it then begins anew.
 * The history job copies the events of each day to that day (`DatasetShard.events`).
 */
import type { CalendarEvent, KnownEvent } from "@ktrader/core"
import type { DocumentStore } from "@ktrader/db"
import { jsonDocument } from "@ktrader/db"
import { isMoment, listOf, shape } from "@ktrader/db/check"
import type { Check } from "@ktrader/db/check"
import { isKnownEvent } from "@ktrader/db/documents"

/** Written by `runNews` in `jobs/news.ts` alone, which says what else is in it. */
export const NEWS_MEMORY = "jobs/news.json"

const DAY = 86_400_000
/** Longer than anybody reads back who starts over (`startFor` in `bars.ts`). */
const KEPT_MS = 60 * DAY

export interface CalendarLog {
  /** Epoch ms: every event of the calendar from then on is here, and nothing is known of before. */
  since: number
  /** First known first. */
  events: KnownEvent[]
}

export const isCalendarLog: Check<CalendarLog> = shape<CalendarLog>({
  since: isMoment,
  events: listOf(isKnownEvent),
})

/** Whether both are the same event with the same quiet time. An office that moves an event makes it another one. */
const isSame = (
  a: Pick<CalendarEvent, "id" | "quietFrom" | "quietTo">,
  b: Pick<CalendarEvent, "id" | "quietFrom" | "quietTo">
): boolean =>
  a.id === b.id && a.quietFrom === b.quietFrom && a.quietTo === b.quietTo

/** The log after the calendar was read at `now`. `before` is missing for the first time. */
export function logCalendar(
  before: CalendarLog | undefined,
  calendar: readonly CalendarEvent[],
  now: number
): CalendarLog {
  const since = Math.max(before?.since ?? now, now - KEPT_MS)
  const events = (before?.events ?? []).flatMap((event) => {
    if (event.quietTo <= since) return []
    const isOver = event.quietTo <= now || event.knownTo !== undefined
    if (isOver || calendar.some((one) => isSame(one, event))) return event
    // One that left before its quiet time began kept nobody out.
    return event.quietFrom < now ? { ...event, knownTo: now } : []
  })
  for (const { id, quietFrom, quietTo } of calendar) {
    const event = { id, quietFrom, quietTo }
    const isListed = events.some(
      (one) => one.knownTo === undefined && isSame(one, event)
    )
    if (quietTo > now && !isListed) events.push({ ...event, knownFrom: now })
  }
  return { since, events }
}

/**
 * The events whose quiet time touches a stretch of time that is over. Null when the log
 * does not go back that far: then nobody knows.
 */
export const eventsBetween = (
  log: CalendarLog | null,
  from: number,
  to: number
): KnownEvent[] | null =>
  log && log.since <= from
    ? log.events.filter(
        ({ quietFrom, quietTo }) => quietFrom < to && quietTo > from
      )
    : null

const hasLog = shape<{ calendarLog: CalendarLog }>({
  calendarLog: isCalendarLog,
})
const memory = jsonDocument<CalendarLog>(NEWS_MEMORY, (saved) =>
  hasLog(saved) ? saved.calendarLog : null
)

/** Null before the news job has written one. One read. */
export const readCalendarLog = async (
  store: DocumentStore
): Promise<CalendarLog | null> => (await memory.load(store)).value
