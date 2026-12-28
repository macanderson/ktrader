/**
 * How far off an average can be.
 *
 * Predictions made on one day are not independent: the same move decides many
 * of them. So a New York day counts as one observation, however many
 * predictions it holds.
 */
import { studentInv } from "../math/student"
import { newYorkDay } from "../time"

/** The day a contract traded in. One that closes at midnight belongs to the day before. */
export const tradingDay = (closeTs: number): string => newYorkDay(closeTs - 1)

/** Student's t for a 95% interval with one and two degrees of freedom, where `studentInv` has no answer. */
const FEWEST_DAYS = [12.70620474, 4.30265273]

/**
 * How many standard errors to go on each side of an average to be 95% sure.
 * With many days that is the familiar two. A handful of days says little about
 * how much days differ, so it takes more.
 */
export function errorsFor95(days: number): number {
  if (days < 2) return Number.POSITIVE_INFINITY
  const freedom = days - 1
  return (
    FEWEST_DAYS[freedom - 1] ??
    studentInv(0.975, freedom) * Math.sqrt(freedom / (freedom - 2))
  )
}

export interface DailyAverage {
  average: number
  days: number
  /** Standard error of the average. Infinite with fewer than two days. */
  error: number
}

export function averageByDay(
  rows: readonly { day: string; value: number }[]
): DailyAverage {
  const average = rows.reduce((sum, row) => sum + row.value, 0) / rows.length
  const surplus = new Map<string, number>()
  for (const { day, value } of rows)
    surplus.set(day, (surplus.get(day) ?? 0) + value - average)
  const days = surplus.size
  const spread = Array.from(surplus.values()).reduce(
    (sum, daily) => sum + daily ** 2,
    0
  )
  return {
    average,
    days,
    error:
      days < 2
        ? Number.POSITIVE_INFINITY
        : Math.sqrt((spread * days) / (days - 1)) / rows.length,
  }
}
