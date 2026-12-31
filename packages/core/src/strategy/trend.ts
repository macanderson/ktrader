/**
 * Whether a strategy gets better or worse: what one contract made in each of the last
 * weeks, and its last weeks against the weeks before them. For the chart of a strategy.
 *
 * Both sides are averages that can be off, so a trend is only called one when the two lie
 * further apart than both margins together allow. A chart of weeks always moves up and down.
 */
import { type DayTally, summarizeDays } from "../sim/stats"
import { newYorkDay } from "../time"
import { type Average, COMPARE_DAYS, COMPARE_TRADES } from "./compare"

/** The weeks of a chart: the last `NEW_WEEKS`, and those before them that they are held against. */
export const TREND_WEEKS = 12
export const NEW_WEEKS = 4

export interface TrendWeek {
  /** The New York day that it ends with, as "2026-12-30". */
  last: string
  trades: number
  /** What one contract made on average, after fees, in whole price units. 0 without a trade. */
  net: number
}

export type TrendKind =
  | "improving"
  | "fading"
  /** What moved is less than chance can move it. */
  | "steady"
  /** One of the two sides has too few trades or days (`COMPARE_TRADES`, `COMPARE_DAYS`). */
  | "too_early"

export interface Trend {
  kind: TrendKind
  /** The last `NEW_WEEKS`, and the weeks before them. */
  recent: Average
  before: Average
  /** `recent` minus `before`, in price units, and how far that can be off with 95% certainty. */
  difference: number
  margin: number
}

const DAY = 86_400_000

/** Counts dates and not hours, because a day in New York can have 23 or 25 of them. */
const dayNumber = (day: string): number =>
  Math.round(Date.parse(`${day}T00:00:00Z`) / DAY)

const dayNamed = (count: number): string =>
  new Date(count * DAY).toISOString().slice(0, 10)

/** For each week the days in it, the oldest week first. The last one ends with the New York day of `now`. */
function byWeek(days: readonly DayTally[], now: number): DayTally[][] {
  const last = dayNumber(newYorkDay(now))
  const weeks: DayTally[][] = Array.from({ length: TREND_WEEKS }, () => [])
  for (const day of days) {
    const age = last - dayNumber(day.day)
    if (age >= 0) weeks[TREND_WEEKS - 1 - Math.floor(age / 7)]?.push(day)
  }
  return weeks
}

/** @param days The days with a trade, the first one first, as `tallyDays` makes them. */
export const trendWeeks = (
  days: readonly DayTally[],
  now: number
): TrendWeek[] =>
  byWeek(days, now).map((week, at) => {
    const { trades, net } = summarizeDays(week)
    const last = dayNumber(newYorkDay(now)) - (TREND_WEEKS - 1 - at) * 7
    return { last: dayNamed(last), trades, net: Math.round(net) }
  })

const averageOf = (weeks: readonly DayTally[][]): Average => {
  const { trades, days, net, margin } = summarizeDays(weeks.flat())
  return { trades, days, net, margin }
}

export function trendOf(days: readonly DayTally[], now: number): Trend {
  const weeks = byWeek(days, now)
  const recent = averageOf(weeks.slice(-NEW_WEEKS))
  const before = averageOf(weeks.slice(0, -NEW_WEEKS))
  const difference = recent.net - before.net
  // The errors of two separate averages add up as squares.
  const margin = Math.hypot(recent.margin, before.margin)
  const isShort = [recent, before].some(
    (side) => side.trades < COMPARE_TRADES || side.days < COMPARE_DAYS
  )
  return {
    kind: isShort
      ? "too_early"
      : Math.abs(difference) <= margin
        ? "steady"
        : difference > 0
          ? "improving"
          : "fading",
    ...{ recent, before, difference, margin },
  }
}
