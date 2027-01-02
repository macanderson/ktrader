/**
 * How far off an average can be.
 *
 * Predictions made on one day are not independent: the same move decides many
 * of them. So a New York day counts as one observation, however many
 * predictions it holds. Rows about one event are settled by one number: each
 * carries its part of the `weight` of that result (`Resolved.weight`).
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

/** One observation of an average: what it counts, and by how much it lies off the average times that. */
export interface Weighed {
  weight: number
  off: number
}

/**
 * How many observations of one weight these are worth. Those of very different weight are worth fewer than there are:
 * (sum of w)² / sum of w² of them (Kish), rounded down. Counted as so many as there are, a margin is too narrow.
 */
export function worthOf(weights: readonly number[]): number {
  let [total, squares] = [0, 0]
  for (const weight of weights) {
    total += weight
    squares += weight ** 2
  }
  return squares === 0 ? 0 : Math.floor(total ** 2 / squares + 1e-9)
}

/** How far the average of these observations can be off with 95% certainty, by what they are worth. Null when nobody can say. */
export function marginOf(observations: readonly Weighed[]): number | null {
  let [total, spread] = [0, 0]
  for (const { weight, off } of observations) {
    total += weight
    spread += off ** 2
  }
  const worth = worthOf(observations.map(({ weight }) => weight))
  return worth < 2
    ? null
    : (errorsFor95(worth) * Math.sqrt((spread * worth) / (worth - 1))) / total
}

export interface DailyAverage {
  average: number
  days: number
  /** Standard error of the average. Infinite with fewer than two days. */
  error: number
}

/** A number of one day. `weight` is what it counts, above 0, and 1 when it is left out. */
export interface DayRow {
  day: string
  value: number
  weight?: number
}

export function averageByDay(rows: readonly DayRow[]): DailyAverage {
  let total = 0
  let sum = 0
  for (const { value, weight = 1 } of rows) {
    total += weight
    sum += weight * value
  }
  const average = sum / total
  const surplus = new Map<string, number>()
  for (const { day, value, weight = 1 } of rows)
    surplus.set(
      day,
      (surplus.get(day) ?? 0) + weight * value - weight * average
    )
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
        : Math.sqrt((spread * days) / (days - 1)) / total,
  }
}

/**
 * Wilson's 95% interval for a share: how often something happens, from rows that
 * are 1 when it did and 0 when it did not. The rows of one day hang together, so
 * they are worth fewer independent ones: at least one per day. Rows that name the
 * same `event` are worth one between them at most.
 */
export function shareInterval(rows: readonly (DayRow & { event?: string })[]): {
  low: number
  high: number
} {
  const { average, days, error } = averageByDay(rows)
  if (days < 2) return { low: 0, high: 1 }
  const worth = (average * (1 - average)) / error ** 2
  // When every row is the same the error is 0 and says nothing: fall back to the days.
  const events = new Set(rows.map((row, at) => row.event ?? at)).size
  const n = Math.min(events, Math.max(days, worth || days))
  const t2n = errorsFor95(days) ** 2 / n
  const middle = (average + t2n / 2) / (1 + t2n)
  const half = Math.sqrt(t2n * (average * (1 - average) + t2n / 4)) / (1 + t2n)
  return {
    low: Math.max(0, middle - half),
    high: Math.min(1, middle + half),
  }
}
