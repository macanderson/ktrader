/**
 * Whether the orders of a bot leave later than before, by whole UTC days: for the middle order of a day and for the
 * slowest tenth of it. The time is the bot's own part, from hearing the index until the order is handed over.
 */
import type { SignalEntry } from "@ktrader/core"
import { averageByDay, errorsFor95 } from "@ktrader/core/learning/margins"
import {
  delayOf,
  middleAndSlow,
  type TimeOf,
} from "@ktrader/core/records/order-delay"

const DAY = 86_400_000
/** A day with fewer orders has no slowest tenth to speak of. */
export const FEWEST_ORDERS = 10
/** Later by less than this is not later. A look of the bot takes longer. */
export const SAME_MS = 10

export interface DelayChange {
  /** The average of the days, in milliseconds. */
  beforeMs: number
  afterMs: number
  laterByMs: number
  /** How far `laterByMs` can be off with 95% certainty. */
  marginMs: number
  /**
   * `later`: surely. `not_later`: surely by no more than `SAME_MS`. Otherwise the days differ too much to say, and more
   * of them are needed.
   */
  verdict: "later" | "not_later" | "unclear"
}

export interface DelayComparison {
  /** Whole days with enough orders, and their orders. */
  before: { days: number; orders: number }
  after: { days: number; orders: number }
  /** Null with fewer than two days on a side. */
  middle: DelayChange | null
  slowestTenth: DelayChange | null
}

interface DayTimes extends TimeOf {
  day: string
}

/** The whole UTC days between two moments. */
function daysOf(
  entries: readonly SignalEntry[],
  from: number,
  to: number
): DayTimes[] {
  const byDay = new Map<number, number[]>()
  for (const { line } of entries) {
    if (line.kind !== "order" || !line.times) continue
    const { heardToOrderMs } = delayOf(line.times)
    const day = Math.floor(line.times.sentTs / DAY) * DAY
    if (heardToOrderMs === null || day < from || day + DAY > to) continue
    byDay.set(day, [...(byDay.get(day) ?? []), heardToOrderMs])
  }
  return [...byDay].flatMap(([day, times]) => {
    const found = middleAndSlow(times)
    return found && found.count >= FEWEST_ORDERS
      ? [{ day: new Date(day).toISOString().slice(0, 10), ...found }]
      : []
  })
}

function change(
  before: readonly DayTimes[],
  after: readonly DayTimes[],
  of: (day: DayTimes) => number
): DelayChange | null {
  if (Math.min(before.length, after.length) < 2) return null
  const [old, now] = [before, after].map((days) =>
    averageByDay(days.map((day) => ({ day: day.day, value: of(day) })))
  )
  if (!old || !now) return null
  const laterByMs = now.average - old.average
  // The side with fewer days says how well anybody knows by how much days differ.
  const marginMs =
    errorsFor95(Math.min(before.length, after.length)) *
    Math.hypot(old.error, now.error)
  return {
    ...{ beforeMs: old.average, afterMs: now.average, laterByMs, marginMs },
    verdict:
      laterByMs - marginMs > 0 && laterByMs > SAME_MS
        ? "later"
        : laterByMs + marginMs <= SAME_MS
          ? "not_later"
          : "unclear",
  }
}

/** The days before `movedTs` against those after it. The day of the change itself belongs to neither. */
export function compareDelays(
  entries: readonly SignalEntry[],
  { fromTs, movedTs, toTs }: { fromTs: number; movedTs: number; toTs: number }
): DelayComparison {
  const before = daysOf(entries, fromTs, movedTs)
  const after = daysOf(entries, movedTs, toTs)
  const size = (days: readonly DayTimes[]) => ({
    days: days.length,
    orders: days.reduce((sum, { count }) => sum + count, 0),
  })
  return {
    ...{ before: size(before), after: size(after) },
    middle: change(before, after, ({ middleMs }) => middleMs),
    slowestTenth: change(before, after, ({ slowMs }) => slowMs),
  }
}
