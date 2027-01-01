/**
 * Headlines and the calendar, read on a schedule and kept in one small document,
 * so that the News page and the minute job each get them with a single read.
 *
 * Three kinds of documents:
 * - "news/latest.json": what the page shows, and what a bot goes by.
 * - "jobs/news.json": what the reader remembers between two runs.
 * - "news/days/<date>.json": what the calendar said on each day (`../news-days.ts`).
 */
import type { CalendarEvent, NewsItem, SourceStatus } from "@ktrader/core"
import type { DocumentStore } from "@ktrader/db"
import { jsonDocument, recordMinute } from "@ktrader/db"
import {
  isAmount,
  isId,
  isMoment,
  isText,
  listOf,
  orNull,
  recordOf,
  shape,
} from "@ktrader/db/check"
import { CALENDAR_DAYS } from "@ktrader/feeds/calendar/load"
import type { Calendar } from "@ktrader/feeds/calendar/load"
import type { NewsPoll, NewsState } from "@ktrader/feeds/news/poll"

import {
  isCalendarEvent,
  isImpact,
  isTopic,
  keepHeldReading,
  keepNewsDays,
  newsDayDocument,
} from "../news-days"
import { sentenceOf } from "./learn"
import type { JobReport, JobTools } from "./report"
import { reportOf } from "./report"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** One request to each office, a few times a day. Sooner when one of them did not answer. */
const CALENDAR_KEPT_MS = 6 * HOUR
const PARTIAL_CALENDAR_KEPT_MS = HOUR

/** Exactly what the News page draws. */
export interface NewsPage {
  /** Soonest first. */
  events: CalendarEvent[]
  /** Newest first. */
  items: NewsItem[]
  sources: SourceStatus[]
}

/** "news/latest.json" */
export interface NewsDocument extends NewsPage {
  /** When the job last had something new to write. */
  ts: number
}

type SourceMemory = NonNullable<NewsState[string]>

/** "jobs/news.json" */
interface NewsMemory {
  /** The start of the last run that changed something. */
  ts: number
  poll: NewsState
  /** When the offices were last asked for their dates, and what they said. Null when that could not be filed (`news-days.ts`): they are asked again. */
  calendarTs: number | null
  calendar: Calendar
}

const isItem = shape<NewsItem>({
  id: isId,
  ts: isMoment,
  seenTs: isMoment,
  source: isText,
  title: isText,
  url: isText,
  impact: isImpact,
  topics: listOf(isTopic),
})
const isStatus = shape<SourceStatus>({
  id: isId,
  label: isText,
  okTs: orNull(isMoment),
  error: orNull(isText),
})
const isCalendar = shape<Calendar>({
  events: listOf(isCalendarEvent),
  statuses: listOf(isStatus),
})
const isDocument = shape<NewsDocument>({
  ts: isMoment,
  events: listOf(isCalendarEvent),
  items: listOf(isItem),
  sources: listOf(isStatus),
})
const isMemory = shape<NewsMemory>({
  ts: isMoment,
  poll: recordOf(
    shape<SourceMemory>({
      items: listOf(isItem),
      okTs: orNull(isMoment),
      error: orNull(isText),
      failures: isAmount,
      nextTs: isMoment,
      etag: orNull(isText),
      lastModified: orNull(isText),
    })
  ),
  calendarTs: orNull(isMoment),
  calendar: isCalendar,
})

const latest = jsonDocument<NewsDocument>("news/latest.json", (saved) =>
  isDocument(saved) ? saved : null
)
const memory = jsonDocument<NewsMemory>("jobs/news.json", (saved) =>
  isMemory(saved) ? saved : null
)

/**
 * "news/latest.json" and its etag, in one read. Both null: the job has never written it.
 * A null value with an etag: it is there and cannot be read.
 */
export const loadNewsDocument = (
  store: DocumentStore
): Promise<{ value: NewsDocument | null; etag: string | null }> =>
  latest.load(store)

/** The headlines and dates as the job left them. Null before its first run, and when they cannot be read. One read. */
export const readNewsDocument = async (
  store: DocumentStore
): Promise<NewsDocument | null> => (await loadNewsDocument(store)).value

export interface NewsRequest extends JobTools {
  pollNews: (
    state: NewsState,
    options: { now: number; events: readonly CalendarEvent[] }
  ) => Promise<NewsPoll>
  loadCalendar: (options: { now: number }) => Promise<Calendar>
}

export interface NewsDid {
  /** Headlines seen for the first time. */
  newItems: number
  items: number
  events: number
  /** Whether the offices were asked for their dates in this run. */
  calendarRead: boolean
  /** Sources that did not answer, by id. */
  failing: string[]
  /** False when nothing changed, or another run was first. */
  saved: boolean
  problem: string | null
}

const jsonOf = (value: unknown): string => JSON.stringify(value)

/**
 * Whether no source of headlines can be read: every one that has been asked failed
 * the last time. A source rests after a failure, so this holds in the runs in
 * between as well. The offices' dates do not count: those are kept for hours.
 */
const isCutOff = (statuses: readonly SourceStatus[]): boolean => {
  const asked = statuses.filter(
    ({ okTs, error }) => okTs !== null || error !== null
  )
  return asked.length > 0 && asked.every(({ error }) => error !== null)
}

export async function runNews(
  request: NewsRequest
): Promise<JobReport<NewsDid>> {
  const { store, clock } = request
  const now = clock.now()
  const did: NewsDid = {
    newItems: 0,
    items: 0,
    events: 0,
    calendarRead: false,
    failing: [],
    saved: false,
    problem: null,
  }
  let failed: string | null = null
  const done = (left: string | null = null) =>
    reportOf("news", request, now, { did, left, failed })

  try {
    const { value: before, etag } = await memory.load(store)

    let { calendar, calendarTs } = before ?? {
      calendar: { events: [], statuses: [] },
      calendarTs: null,
    }
    const isWhole = calendar.statuses.every(({ error }) => error === null)
    const kept = isWhole ? CALENDAR_KEPT_MS : PARTIAL_CALENDAR_KEPT_MS
    if (calendarTs === null || now - calendarTs >= kept) {
      const held = calendarTs !== null && {
        ts: calendarTs,
        events: calendar.events,
      }
      calendar = await request.loadCalendar({ now })
      did.calendarRead = true
      try {
        if (held) await keepHeldReading(store, held, now, CALENDAR_DAYS)
        await keepNewsDays(store, now, calendar.events)
        calendarTs = now
      } catch (error) {
        // A bot goes by "news/latest.json", so nothing here may hold that up. Without
        // a moment in the memory the next run asks the offices again, and files nothing wrong.
        calendarTs = null
        did.problem = sentenceOf(error)
        failed = `What the calendar says of today and tomorrow was not kept. ${did.problem}`
      }
    }
    // An event stays until its quiet time is over, as on the page.
    const events = calendar.events.filter(({ quietTo }) => quietTo > now)

    const poll = await request.pollNews(before?.poll ?? {}, { now, events })
    const sources = [...calendar.statuses, ...poll.statuses]
    did.items = poll.items.length
    did.events = events.length
    did.failing = sources.flatMap(({ id, error }) => (error ? [id] : []))
    // The page still gets the dates, and which sources are away.
    if (isCutOff(poll.statuses))
      failed = "No source of headlines could be read."

    const after: NewsMemory = {
      ts: now,
      poll: poll.state,
      calendarTs,
      calendar,
    }
    if (before && jsonOf({ ...after, ts: 0 }) === jsonOf({ ...before, ts: 0 }))
      return done()

    // The journal first: it takes the same headline twice without harm, and a
    // run that stops after this line leaves the next one to find them again.
    const seenBefore = new Set(
      Object.values(before?.poll ?? {}).flatMap((source) =>
        (source?.items ?? []).map(({ id }) => id)
      )
    )
    const fresh = poll.items.filter(({ id }) => !seenBefore.has(id))
    did.newItems = fresh.length
    if (fresh.length > 0) await recordMinute(store, now, { news: fresh })

    // Two runs can get here together. Only the one that writes this first goes on.
    if ((await memory.replace(store, after, etag)) === null) return done()
    await latest.save(store, { ts: now, events, items: poll.items, sources })
    did.saved = true
    return done()
  } catch (error) {
    did.problem = sentenceOf(error)
    failed = `No news was saved. ${did.problem}`
    return done("The news could not be read. The next run tries again.")
  }
}

/**
 * Files what an old copy of "jobs/news.json" says of the UTC day `place`, when the reading in it
 * held at the midnight that began the day. Returns why it cannot be used, or null when the day is
 * known now. `news-days-cli.ts` calls it, with a copy out of a backup.
 */
export async function keepDayFromCopy(
  store: DocumentStore,
  place: number,
  copy: unknown
): Promise<string | null> {
  const midnight = place * 86_400_000
  if (!isMemory(copy)) return "This is no copy of jobs/news.json."
  const { ts, calendarTs, calendar } = copy
  // `ts` proves that the copy was made after midnight, so no newer reading came before it.
  if (calendarTs === null || calendarTs > midnight || ts < midnight)
    return "The copy does not say what the calendar was when the day began."
  const { value } = await newsDayDocument(place).load(store)
  // Without them the copy would stand for the whole day, also for hours with a newer reading.
  if (!value?.readings.length) return "The later readings of the day are gone."
  const reading = { ts: calendarTs, events: calendar.events }
  await keepHeldReading(store, reading, midnight, CALENDAR_DAYS)
  const { value: after } = await newsDayDocument(place).load(store)
  return after?.readings.some((one) => one.ts <= midnight)
    ? null
    : "The copy does not reach that day."
}
