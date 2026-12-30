/**
 * How far the job `underlying-values` has come with each underlying: which days it has
 * gone through, which may still get values, and where Kalshi's charts end. The values
 * themselves: `underlying-values.ts`.
 */
import { tradingMs } from "@ktrader/core/trading-hours"
import type { DocumentStore } from "@ktrader/db"
import { jsonDocument } from "@ktrader/db"
import {
  isId,
  isMoment,
  listOf,
  orNull,
  recordOf,
  shape,
} from "@ktrader/db/check"
import type { UnderlyingChart } from "@ktrader/kalshi/underlying-charts"

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** Days are in UTC, as "2026-12-29". */
export interface KeptUnderlying {
  /** The job went through every day from this one to `to`. */
  from: string
  to: string
  /** The days among them that may still get values, each with the moment from which Kalshi can be asked. 0: not gone through to the end yet. */
  open: Record<string, number>
  /** The events that had no chart when they were asked for, each with the moment from which they are asked for a second and last time. */
  again: Record<string, number>
  /** The finished days without a value although their market was open. */
  empty: string[]
  /** The oldest trading days in a row for which there was no chart. */
  missed: Record<"seconds" | "minutes", string[]>
  /** The oldest day whose charts are asked for. Null while Kalshi may have older ones. */
  ends: Record<"seconds" | "minutes", string | null>
  /** When the oldest and the newest saved value became known. Null while there is none. */
  firstTs: number | null
  newestTs: number | null
}

/** "jobs/underlying-values.json" */
export interface UnderlyingsKept {
  /** Kalshi asked for fewer requests: nothing is read before this moment. */
  pausedUntil: number
  /** By `UnderlyingChart.id`. */
  kept: Record<string, KeptUnderlying>
}

const isKept = shape<UnderlyingsKept>({
  pausedUntil: isMoment,
  kept: recordOf(
    shape<KeptUnderlying>({
      from: isId,
      to: isId,
      open: recordOf(isMoment),
      again: recordOf(isMoment),
      empty: listOf(isId),
      missed: shape({ seconds: listOf(isId), minutes: listOf(isId) }),
      ends: shape({ seconds: orNull(isId), minutes: orNull(isId) }),
      firstTs: orNull(isMoment),
      newestTs: orNull(isMoment),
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

/** Whether Kalshi has no older values of an underlying than those that were asked for. */
export const hasAllOf = (
  { seconds }: UnderlyingChart,
  { ends }: KeptUnderlying
): boolean =>
  (seconds === null || ends.seconds !== null) && ends.minutes !== null

/** How much trading time may pass before the newest value of an underlying is too old. */
const LATE_AFTER_MS = 5 * HOUR

/**
 * The underlyings whose newest value is too old while their market is open: only time in
 * which it trades counts. Where charts draw minutes alone, a chart comes when it is whole,
 * so what one of them covers is allowed on top. One that is new and was not gone through
 * yet is not among them.
 */
export function lateUnderlyings(
  { kept }: UnderlyingsKept,
  rows: readonly UnderlyingChart[],
  now: number
): { row: UnderlyingChart; newestTs: number | null }[] {
  return rows.flatMap((row) => {
    const own = kept[row.id]
    if (!own) return []
    const { newestTs, from, open } = own
    if (newestTs === null && Object.values(open).includes(0)) return []
    const covered =
      row.seconds === null
        ? tradingMs(row.tradingHours, now - row.minutes.spanMs, now)
        : 0
    const since = newestTs ?? Date.parse(from)
    // Far back enough for any of them, and no need to count the years of a stopped job.
    const start = Math.max(since, now - 30 * DAY)
    return tradingMs(row.tradingHours, start, now) > LATE_AFTER_MS + covered
      ? [{ row, newestTs }]
      : []
  })
}
