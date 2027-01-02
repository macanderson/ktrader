/**
 * What a strategy made on one contract in the last 7, 28, and 90 days, each with its
 * margin. The same numbers for a test and for a bot's own purchases, so that the two
 * stand side by side on the Strategies page. `propose.ts` goes by them.
 *
 * A window ends with the New York day of `through` and holds that many calendar days.
 * A window that reaches further back than the days at hand holds the days that there
 * are: `stats.days` says how many of them had a trade.
 */
import type { BacktestStats } from "../backtest"
import { type DayTally, summarizeDays } from "../sim/stats"
import { newYorkDay } from "../time"

export const RECENT_DAYS = [7, 28, 90] as const
export type RecentDays = (typeof RECENT_DAYS)[number]

export interface RecentEdge {
  /** How many calendar days the window holds. */
  days: RecentDays
  stats: BacktestStats
}

const DAY = 86_400_000

/** The date that lies `count` calendar days before "2026-12-30". Dates, because a day in New York can have 23 or 25 hours. */
const daysBefore = (day: string, count: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) - count * DAY)
    .toISOString()
    .slice(0, 10)

/** The windows that end with this New York day. */
const windowsTo = (days: readonly DayTally[], last: string): RecentEdge[] =>
  RECENT_DAYS.map((count) => {
    const before = daysBefore(last, count)
    return {
      days: count,
      stats: summarizeDays(
        days.filter(({ day }) => day > before && day <= last)
      ),
    }
  })

/**
 * @param days The days with a trade, as `tallyDays` makes them.
 * @param through The moment up to which those days are counted.
 */
export const recentEdges = (
  days: readonly DayTally[],
  through: number
): RecentEdge[] => windowsTo(days, newYorkDay(through))

/** The test of a version on a series, as the followed days hold it. */
export interface RecentTest {
  /** Everything that closed after this moment and until `through` has been counted. */
  from: number
  through: number
  days: readonly DayTally[]
}

/** Two tests over the same days. */
export interface RecentPair {
  from: RecentEdge[]
  to: RecentEdge[]
  /** How many calendar days both tests hold. A longer window holds these and no more. */
  held: number
}

/** The last day that both tests hold may lie this many days back: yesterday, and two more for a job that is late. */
export const MOST_DAYS_BACK = 3

/** The last whole day that both tests hold. */
const lastShared = (from: RecentTest, to: RecentTest, now: number): string =>
  daysBefore(newYorkDay(Math.min(from.through, to.through, now)), 1)

/** Whether `recentPair` compares nothing because that day lies further back than `MOST_DAYS_BACK`. */
export const areTooOld = (
  from: RecentTest,
  to: RecentTest,
  now: number
): boolean =>
  lastShared(from, to, now) < daysBefore(newYorkDay(now), MOST_DAYS_BACK)

/**
 * Two tests over the same days, so that what they made in all can be compared: only whole
 * days that both hold. A version that joined later has a shorter test, and without this
 * the one with more days would look better for that alone. The windows end with the last
 * of these days. Null when that day is too old to be one of "the last days" (`areTooOld`), as
 * while a new version is tested on the past, and when they share no whole day.
 */
export function recentPair(
  from: RecentTest,
  to: RecentTest,
  now: number
): RecentPair | null {
  const after = newYorkDay(Math.max(from.from, to.from))
  const last = lastShared(from, to, now)
  if (last <= after || areTooOld(from, to, now)) return null
  const windows = ({ days }: RecentTest) =>
    windowsTo(
      days.filter(({ day }) => day > after),
      last
    )
  return {
    from: windows(from),
    to: windows(to),
    held: Math.round((Date.parse(last) - Date.parse(after)) / DAY),
  }
}

/** The window of that many days. Null for a list that does not hold it. */
export const edgeOf = (
  recent: readonly RecentEdge[],
  days: RecentDays
): BacktestStats | null =>
  recent.find((one) => one.days === days)?.stats ?? null
