/**
 * How far the job `underlying-values` has come with each underlying: which days it has
 * gone through, which may still get values, and where Kalshi's charts end. The values
 * themselves: `underlying-values.ts`.
 */
import { createHash } from "node:crypto"

import { tradingMs } from "@ktrader/core/trading-hours"
import type { DocumentStore } from "@ktrader/db"
import { jsonDocument } from "@ktrader/db"
import {
  isBoolean,
  isId,
  isMoment,
  listOf,
  orMissing,
  orNull,
  recordOf,
  shape,
} from "@ktrader/db/check"
import { calendarProblem } from "@ktrader/kalshi/underlying-charts"
import type { UnderlyingChart } from "@ktrader/kalshi/underlying-charts"

import type { OwnerNews } from "./owner-news"

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** The two kinds of charts. The job goes back in time with each of them for itself. */
export const DRAWS = ["seconds", "minutes"] as const
export type Draws = (typeof DRAWS)[number]

/** How far back the job has come with one kind of chart. */
export interface WayBack {
  /** The oldest day whose charts were asked for. */
  from: string
  /** The oldest trading days in a row for which there was no chart. */
  missed: string[]
  /** They are so many that Kalshi has no older ones. It is taken back when one of them has a chart after all. */
  isOver: boolean
}

/** Days are in UTC, as "2026-12-29". */
export interface KeptUnderlying extends Record<Draws, WayBack> {
  /** The newest day that the job went through. */
  to: string
  /** The days up to it that may still get values, each with the moment from which Kalshi can be asked. 0: not gone through to the end yet. */
  open: Record<string, number>
  /** The events that had no chart when they were asked for, each with the moment from which they are asked for again. */
  again: Record<string, number>
  /** The events for which Kalshi answered with an error, each with the moment from which they are asked for again. Whether they have a chart is not known, so their days stay open. */
  failed: Record<string, number>
  /** The finished days without a value although their market was open. */
  empty: string[]
  /** When the oldest and the newest saved value became known. Null while there is none. */
  firstTs: number | null
  newestTs: number | null
  /** The hours (`hoursNameOf`) that every saved day was compared with. Missing: none was yet. */
  hours?: string
}

/** "jobs/underlying-values.json" */
export interface UnderlyingsKept {
  /** Kalshi asked for fewer requests: nothing is read before this moment. */
  pausedUntil: number
  /** By `UnderlyingChart.id`. */
  kept: Record<string, KeptUnderlying>
}

const isWayBack = shape<WayBack>({
  from: isId,
  missed: listOf(isId),
  isOver: isBoolean,
})
const isKept = shape<UnderlyingsKept>({
  pausedUntil: isMoment,
  kept: recordOf(
    shape<KeptUnderlying>({
      to: isId,
      open: recordOf(isMoment),
      again: recordOf(isMoment),
      failed: recordOf(isMoment),
      empty: listOf(isId),
      seconds: isWayBack,
      minutes: isWayBack,
      firstTs: orNull(isMoment),
      newestTs: orNull(isMoment),
      hours: orMissing(isId),
    })
  ),
})
const keptDocument = jsonDocument<UnderlyingsKept>(
  "jobs/underlying-values.json",
  (saved) => (isKept(saved) ? saved : null)
)

/** Nothing when the document is lost: the job then goes through the days again and finds them saved. */
export const readUnderlyingsKept = async (
  store: DocumentStore
): Promise<UnderlyingsKept> =>
  (await keptDocument.load(store)).value ?? { pausedUntil: 0, kept: {} }

export const saveUnderlyingsKept = (
  store: DocumentStore,
  kept: UnderlyingsKept
): Promise<void> => keptDocument.save(store, kept)

/** Another name for every other timetable. */
export const hoursNameOf = ({
  tradingHours: { week, days },
}: UnderlyingChart): string =>
  createHash("sha256")
    .update(JSON.stringify([week, days]))
    .digest("hex")

/** The kinds of charts that Kalshi draws of an underlying. */
export const drawsOf = ({ seconds }: UnderlyingChart): readonly Draws[] =>
  seconds === null ? ["minutes"] : DRAWS

/** The oldest day that the job went through. */
export const firstDayOf = (row: UnderlyingChart, own: KeptUnderlying): string =>
  drawsOf(row).reduce(
    (first, draws) => (own[draws].from < first ? own[draws].from : first),
    own.to
  )

/**
 * Whether Kalshi has no older values of an underlying than those that were asked for. Not
 * so while a day at the end of the way back is still open: its charts are asked for once
 * more, and when one is there, the job goes on back from it.
 */
export const hasAllOf = (row: UnderlyingChart, own: KeptUnderlying): boolean =>
  drawsOf(row).every(
    (draws) =>
      own[draws].isOver && own[draws].missed.every((day) => !(day in own.open))
  )

/** How much trading time may pass before the newest value of an underlying is too old. */
const LATE_AFTER_MS = 5 * HOUR

/** With so many failed events and no value yet, Kalshi's errors are the reason and not the way that is still to go. One alone can be chance. */
const FAILED_EVENTS_ARE_LATE = 2

/**
 * The underlyings whose newest value is too old while their market is open: only time in
 * which it trades counts. Where charts draw minutes alone, a chart comes when it is whole,
 * so what one of them covers is allowed on top.
 *
 * One without a value is not late while the job still goes back in time with it: the first
 * chart can take a week, and an alarm that lasts so long hides a break of another job
 * (`newsOfHealth` in `apps/bot/deploy/aws/messages.mjs`). It is late once Kalshi has nothing
 * older, or answers for two of its events with an error, because a price whose charts all
 * fail would go back in time for ever. So is one of which no state is saved: the job never had its turn then, and nothing
 * else says so, because a run that finds Kalshi taken by another job counts as a good one.
 */
export function lateUnderlyings(
  { kept }: UnderlyingsKept,
  rows: readonly UnderlyingChart[],
  now: number
): { row: UnderlyingChart; newestTs: number | null }[] {
  return rows.flatMap((row) => {
    const own = kept[row.id]
    const newestTs = own?.newestTs ?? null
    if (own && newestTs === null) {
      const failures = Object.keys(own.failed).length
      if (failures < FAILED_EVENTS_ARE_LATE && !hasAllOf(row, own)) return []
    }
    const covered =
      row.seconds === null
        ? tradingMs(row.tradingHours, now - row.minutes.spanMs, now)
        : 0
    // Far back enough for any of them, and no need to count the years of a stopped job.
    const start = Math.max(newestTs ?? 0, now - 30 * DAY)
    return tradingMs(row.tradingHours, start, now) > LATE_AFTER_MS + covered
      ? [{ row, newestTs }]
      : []
  })
}

/**
 * How long before a calendar ends its news begins. By then there is something to add: the
 * yuan's holidays come out two weeks before the year ends, and COMEX settles the hours of a
 * holiday about two weeks before it.
 */
const CALENDAR_AHEAD_MS = 14 * DAY
/** The dates can come out later than the first news, and the bots' server mails one id once. So each week has its own. */
const CALENDAR_AGAIN_MS = 7 * DAY

/**
 * The underlyings whose holidays are not known for the next two weeks, one piece of news a
 * week for all that end on the same day, until the dates are there. It is no fault of a
 * job, so it is no alarm. Left alone, the first holiday after that day becomes one: the
 * price then counts as late.
 */
export function calendarNews(
  rows: readonly UnderlyingChart[],
  now: number
): OwnerNews[] {
  const until = new Date(now + CALENDAR_AHEAD_MS).toISOString().slice(0, 10)
  const ending = new Map<string, string[]>()
  for (const row of rows) {
    const { through } = row.tradingHours
    const problem = calendarProblem(row, until)
    if (through === null || problem === null) continue
    ending.set(through, [...(ending.get(through) ?? []), problem])
  }
  return [...ending].map(([through, problems]) => {
    const beganTs = Date.parse(through) + DAY - CALENDAR_AHEAD_MS
    const week = Math.floor((now - beganTs) / CALENDAR_AGAIN_MS) + 1
    return {
      id: `underlying-calendar-${through}-${week.toString()}`,
      ts: now,
      title: `the saved prices know no holidays after ${through}`,
      text: problems.join("\n"),
    }
  })
}
