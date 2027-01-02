/**
 * What the calendar of scheduled events said on each UTC day, and from when: one
 * document a day, "news/days/2026-12-31.json". A bot goes by "news/latest.json", which
 * holds the newest reading and nothing of the ones before. Without these documents
 * nobody could say of a finished day when a rule that skips news stayed out
 * (`Filters.skipNews`).
 *
 * The news job writes the documents of today and tomorrow whenever it has asked the
 * offices for their dates, which is every six hours at least (`jobs/news.ts`), so a day
 * is there before it begins. Before it asks again it also files the reading that held until
 * then (`keepHeldReading`): a day that began since the last one is known by it. The judge of the candidates (`jobs/candidates.ts`) and the
 * record of the strategies (`strategies.ts`) read them, and the history job copies what
 * they say to each saved day, for the backtests (`jobs/history.ts`), also when it is known only
 * later. A day whose first hours nobody can tell stays unknown.
 */
import { createHash } from "node:crypto"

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

/** The midnight that ends a day is a moment of it, as for a close (`dayOfClose`). */
const dueOn = (
  place: number,
  events: readonly CalendarEvent[]
): CalendarEvent[] =>
  events.filter(
    ({ quietFrom, quietTo }) =>
      quietFrom <= (place + 1) * DAY && quietTo > place * DAY
  )

/** Writes down what the calendar says at `now` of the UTC day of that moment and of the next one. */
export async function keepNewsDays(
  store: DocumentStore,
  now: number,
  events: readonly CalendarEvent[]
): Promise<void> {
  const today = Math.floor(now / DAY)
  for (const place of [today, today + 1]) {
    const due = dueOn(place, events)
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

/**
 * Files a reading that still held at `now` under every day that began since it was made and
 * that has no reading from before its midnight. Only for the newest reading there was: a day
 * without any other is then known by this one alone.
 *
 * @param reachDays How many days ahead the reading looks. A day that it does not cover whole stays unknown.
 */
export async function keepHeldReading(
  store: DocumentStore,
  { ts, events }: NewsReading,
  now: number,
  reachDays: number
): Promise<void> {
  // A quiet time can begin on the day before its event, so one day more has to be covered.
  const last = Math.min(
    Math.floor(now / DAY),
    Math.floor(ts / DAY + reachDays) - 2
  )
  for (let place = Math.ceil(ts / DAY); place <= last; place++)
    await updateDocument(store, newsDayDocument(place), (saved, isDamaged) => {
      const readings = saved?.readings ?? []
      // What a damaged document said of later hours is gone, and this reading may not stand for them.
      if (isDamaged || readings.some((one) => one.ts <= place * DAY))
        return null
      return { readings: [{ ts, events: dueOn(place, events) }, ...readings] }
    })
}

export interface NewsDaysListed {
  /** The UTC days that have a document, in days since 1970. Whether it covers the day is not known from this. */
  places: ReadonlySet<number>
  /** Another text whenever one of these documents is another. Empty without any. */
  version: string
}

/** The documents of the UTC days before `before`. */
export async function listNewsDays(
  store: DocumentStore,
  before: number
): Promise<NewsDaysListed> {
  const places = new Set<number>()
  const hash = createHash("sha256")
  let next: string | null = null
  do {
    const page = await store.list("news/days/", next)
    for (const { name, etag } of page.documents) {
      const place = Date.parse(name.slice(10, 20)) / DAY
      if (!(place < before)) continue
      places.add(place)
      hash.update(`${name} ${etag}\n`)
    }
    next = page.next
  } while (next !== null)
  return { places, version: places.size > 0 ? hash.digest("hex") : "" }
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
