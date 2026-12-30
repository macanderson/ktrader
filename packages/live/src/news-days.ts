/**
 * What the calendar of scheduled events said on each UTC day, and from when: one
 * document a day, "news/days/2026-12-31.json". A bot goes by "news/latest.json", which
 * holds the newest reading and nothing of the ones before. Without these documents
 * nobody could say of a finished day when a rule that skips news stayed out
 * (`Filters.skipNews`).
 *
 * The news job writes the documents of today and tomorrow whenever it has asked the
 * offices for their dates, which is every six hours at least (`jobs/news.ts`), so a day
 * is there before it begins. The judge of the candidates (`jobs/candidates.ts`) and the
 * record of the strategies (`strategies.ts`) read them, and the history job copies what
 * they say to each day that it saves, for the backtests (`jobs/history.ts`). A day from before they were kept never gets one: what a bot
 * knew on it is gone.
 */
import type {
  CalendarEvent,
  Impact,
  KnownEvent,
  NewsTopic,
} from "@ktrader/core"
import { isQuiet } from "@ktrader/core/live/calendar"
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import {
  isBoolean,
  isId,
  isMoment,
  isText,
  listOf,
  oneOf,
  orNull,
  shape,
} from "@ktrader/db/check"
import type { Check } from "@ktrader/db/check"

const DAY = 86_400_000

export const isImpact: Check<Impact> = (value): value is Impact =>
  value === 1 || value === 2 || value === 3

export const isTopic = oneOf<NewsTopic>({
  rates: true,
  inflation: true,
  jobs: true,
  regulation: true,
  exchange: true,
  network: true,
  options: true,
  politics: true,
  market: true,
})

export const isCalendarEvent = shape<CalendarEvent>({
  id: isId,
  ts: isMoment,
  title: isText,
  source: isText,
  url: orNull(isText),
  impact: isImpact,
  topic: isTopic,
  quietFrom: isMoment,
  quietTo: isMoment,
  exact: isBoolean,
})

/** What the calendar said of one day at one moment. It holds until the next reading of the day. */
export interface NewsReading {
  /** When the offices were asked. */
  ts: number
  /** The events whose quiet time touches the day. One whose quiet time was over by then is not among them. */
  events: CalendarEvent[]
}

export interface NewsDay {
  /** In the order of time. A reading that says the same as the one before it is left out. */
  readings: NewsReading[]
}

const isNewsDay = shape<NewsDay>({
  readings: listOf(
    shape<NewsReading>({ ts: isMoment, events: listOf(isCalendarEvent) })
  ),
})

/** @param place The UTC day, in days since 1970. */
export const newsDayDocument = (place: number): JsonDocument<NewsDay> =>
  jsonDocument(
    `news/days/${new Date(place * DAY).toISOString().slice(0, 10)}.json`,
    (saved) => (isNewsDay(saved) ? saved : null)
  )

/** Writes down what the calendar says at `now` of the UTC day of that moment and of the next one. */
export async function keepNewsDays(
  store: DocumentStore,
  now: number,
  events: readonly CalendarEvent[]
): Promise<void> {
  const today = Math.floor(now / DAY)
  for (const place of [today, today + 1]) {
    const begins = place * DAY
    // The midnight that ends a day is a moment of it, as for a close (`dayOfClose`).
    const due = events.filter(
      ({ quietFrom, quietTo }) => quietFrom <= begins + DAY && quietTo > begins
    )
    await updateDocument(store, newsDayDocument(place), (saved) => {
      const readings = saved?.readings ?? []
      const last = readings.at(-1)
      // Another run was faster, or nothing has changed.
      if (
        last &&
        (last.ts >= now || JSON.stringify(last.events) === JSON.stringify(due))
      )
        return null
      return { readings: [...readings, { ts: now, events: due }] }
    })
  }
}

/** Whether a moment lay in the quiet time around an event, as a bot saw it at that moment. */
export type QuietTimes = (ts: number) => boolean

/**
 * The readings of the UTC day `place`. Null when nobody kept them: without a reading
 * from before the day began, nobody knows what a bot went by in its first hours.
 */
async function readReadings(
  store: DocumentStore,
  place: number
): Promise<NewsReading[] | null> {
  const { value } = await newsDayDocument(place).load(store)
  const readings = value?.readings ?? []
  return readings.some(({ ts }) => ts <= place * DAY) ? readings : null
}

/** The quiet times of the UTC day `place`. Null when nobody kept them. */
export async function readQuietTimes(
  store: DocumentStore,
  place: number
): Promise<QuietTimes | null> {
  const readings = await readReadings(store, place)
  return (
    readings &&
    ((ts) =>
      isQuiet(readings.findLast((one) => one.ts <= ts)?.events ?? [], ts))
  )
}

/**
 * The same as a list of events, for the saved day of a dataset: at every moment of the
 * UTC day `place`, `wasQuiet` of the core says of them what `readQuietTimes` says. Null
 * when nobody kept the day.
 */
export async function readKnownEvents(
  store: DocumentStore,
  place: number
): Promise<KnownEvent[] | null> {
  const readings = await readReadings(store, place)
  if (!readings) return null
  const found: Required<KnownEvent>[] = []
  for (const [i, { ts, events }] of readings.entries()) {
    // The document of a day says nothing of the day after it. That one has its own.
    const until = readings[i + 1]?.ts ?? (place + 1) * DAY
    for (const { id, quietFrom, quietTo } of events) {
      const before = found.find(
        (one) =>
          one.knownTo === ts &&
          one.id === id &&
          one.quietFrom === quietFrom &&
          one.quietTo === quietTo
      )
      if (before) before.knownTo = until
      else found.push({ id, quietFrom, quietTo, knownFrom: ts, knownTo: until })
    }
  }
  return found.map(({ knownTo, ...event }) =>
    knownTo < event.quietTo ? { ...event, knownTo } : event
  )
}
