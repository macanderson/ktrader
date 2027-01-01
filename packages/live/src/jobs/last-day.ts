/**
 * Counts of the last 24 hours, kept in a job's document by the hour. Vercel's log holds more
 * and no capability can read it, so what has to be judged over a whole day is counted here.
 */
import { isCount, isMoment, listOf, shape } from "@ktrader/db/check"
import type { Check } from "@ktrader/db/check"

const HOUR = 60 * 60_000
const DAY = 24 * HOUR

/** `hourTs` is when the hour began. An hour without a count is not there. */
export type HourCounts<Counts> = { hourTs: number } & Counts

type Numbers<Counts> = { [Name in keyof Counts]: number }

/** The hour in which a day ago lies counts whole, so the sum is of 24 to 25 hours. */
const isOfDay =
  (now: number) =>
  ({ hourTs }: { hourTs: number }): boolean =>
    hourTs + HOUR > now - DAY

/** Checks saved hours. `none` names the counts. */
export const hoursOf = <Counts extends Numbers<Counts>>(
  none: Counts
): Check<HourCounts<Counts>[]> => {
  const isHour = shape<{ hourTs: number }>({ hourTs: isMoment })
  return listOf(
    (value): value is HourCounts<Counts> =>
      isHour(value) &&
      Object.keys(none).every((name) =>
        isCount((value as Record<string, unknown>)[name])
      )
  )
}

/** With these counts added to the hour of `now`, and without what is older than a day. */
export function addToDay<Counts extends Numbers<Counts>>(
  hours: readonly HourCounts<Counts>[],
  now: number,
  counts: Counts
): HourCounts<Counts>[] {
  const kept = hours.filter(isOfDay(now))
  if (Object.values(counts).every((count) => count === 0)) return kept
  const hourTs = Math.floor(now / HOUR) * HOUR
  const known = kept.filter((hour) => hour.hourTs === hourTs)
  return [
    ...kept.filter((hour) => hour.hourTs !== hourTs),
    { hourTs, ...sumOf(known, counts) },
  ]
}

/** The counts of the last day, from `none`, which has every one of them at zero. */
export const sumOfDay = <Counts extends Numbers<Counts>>(
  hours: readonly HourCounts<Counts>[],
  now: number,
  none: Counts
): Counts => sumOf(hours.filter(isOfDay(now)), none)

const sumOf = <Counts extends Numbers<Counts>>(
  hours: readonly HourCounts<Counts>[],
  start: Counts
): Counts => {
  const sum = { ...start }
  for (const hour of hours)
    for (const name of Object.keys(start) as (keyof Counts)[])
      sum[name] = (sum[name] + hour[name]) as Counts[keyof Counts]
  return sum
}
