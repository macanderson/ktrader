/**
 * How many seconds passed between a reading of the index and the order that it caused,
 * day by day, from the signal log. `bot_delays` answers with it, and whoever asks whether a
 * trade was missed because the bot was too slow reads the seconds of its order here.
 *
 * `status.speed` (`speed.ts`) has the same steps for the last 24 hours, in tenths of a
 * second. These are exact, and they stay as long as the log does.
 */
import type { OrderLineTimes, SignalEntry } from "../bot"
import { newYorkDay } from "../time"

/** The milliseconds of one order. Null for a part that nobody could tell. */
export interface OrderDelay {
  /** From the moment that the index reading behind the odds describes until the order was handed over. */
  tickToOrderMs: number | null
  /** The part of it that is the bot's own: from hearing that reading. */
  heardToOrderMs: number | null
  /** From handing it over to the exchange's answer, which says what was filled at once. */
  orderToAnswerMs: number | null
}

export interface DelayOf {
  orders: number
  /** Half of them took no longer than this. */
  middleMs: number
  /** The slowest tenth took at least this long. */
  slowMs: number
}

export interface DelayDay {
  /** In New York, by the moment that the order left. */
  day: string
  /** Orders that left on it and whose times are in the log. */
  timed: number
  tickToOrder: DelayOf | null
  heardToOrder: DelayOf | null
  orderToAnswer: DelayOf | null
}

const between = (from?: number, to?: number): number | null =>
  // The clock can be set back in between. Then nobody knows how long it took.
  from === undefined || to === undefined || to < from ? null : to - from

export const delayOf = ({
  indexTs,
  indexHeardTs,
  sentTs,
  answeredTs,
}: OrderLineTimes): OrderDelay => ({
  tickToOrderMs: between(indexTs, sentTs),
  heardToOrderMs: between(indexHeardTs, sentTs),
  orderToAnswerMs: between(sentTs, answeredTs),
})

function sumUp(times: readonly (number | null)[]): DelayOf | null {
  const sorted = times
    .filter((ms): ms is number => ms !== null)
    .sort((a, b) => a - b)
  const orders = sorted.length
  const middleMs = sorted[Math.ceil(orders / 2) - 1]
  // The first of the slowest tenth, which is one order at least.
  const slowMs = sorted[orders - Math.ceil(orders / 10)]
  return middleMs === undefined || slowMs === undefined
    ? null
    : { orders, middleMs, slowMs }
}

/** The days in which an order with times left, newest first. */
export function delayDays(entries: readonly SignalEntry[]): DelayDay[] {
  const days = new Map<string, OrderDelay[]>()
  for (const { line } of entries) {
    if (line.kind !== "order" || line.times === undefined) continue
    const day = newYorkDay(line.times.sentTs)
    days.set(day, [...(days.get(day) ?? []), delayOf(line.times)])
  }
  return [...days]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([day, delays]) => ({
      day,
      timed: delays.length,
      tickToOrder: sumUp(delays.map((one) => one.tickToOrderMs)),
      heardToOrder: sumUp(delays.map((one) => one.heardToOrderMs)),
      orderToAnswer: sumUp(delays.map((one) => one.orderToAnswerMs)),
    }))
}
