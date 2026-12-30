/**
 * When the price behind a contract is made. A coin trades around the clock. A stock
 * index, an exchange rate or a barrel of oil closes for nights, weekends and holidays:
 * then there is no price, no contract that closes, and nothing is broken.
 *
 * Whoever counts time against such a price counts trading time (`tradingMs`), or takes
 * every night for a source that has fallen silent.
 *
 * The clock is New York's, as for everything else here (`time.ts`).
 */
import { fromNewYork, newYork } from "./time"

/** Open from one minute of the day until another, counted from midnight in New York: `[570, 960]` is 9:30 AM to 4 PM. A day has 1,440. */
export type Stretch = readonly [from: number, to: number]

export interface Timetable {
  /** The stretches of each weekday, Sunday first, in order. None for a day that stays closed. */
  week: readonly (readonly Stretch[])[]
  /** Dates that differ from their weekday, as "2026-12-25": none for a holiday, a shorter one for an early close. */
  days: Readonly<Record<string, readonly Stretch[]>>
}

/** `"always"` is around the clock: every function here then counts plain time. */
export type TradingHours = "always" | Timetable

const MINUTE = 60_000
const DAY = 1_440 * MINUTE
const MINUTES_A_DAY = 1_440
/** No market stays closed for longer. A timetable that opens later than this is taken not to open. */
const LONGEST_CLOSED_MS = 15 * DAY
/** How far back `tradingSince` looks at most. */
const LONGEST_LOOK_BACK_MS = 90 * DAY

/** The stretches in which it trades between two moments, oldest first and cut to them. Two that touch, as at midnight, are one. */
export function tradingStretches(
  hours: TradingHours,
  from: number,
  to: number
): [start: number, end: number][] {
  if (hours === "always") return from < to ? [[from, to]] : []
  const { week, days } = hours
  const found: [number, number][] = []
  const first = newYork(from)
  for (let i = 0; ; i++) {
    const date = new Date(Date.UTC(first.year, first.month - 1, first.day + i))
    const [year, month, day] = [
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
    ]
    /** A minute that the clocks skip in spring is the moment they jump to, 3 AM. */
    const at = (minute: number): number =>
      fromNewYork(year, month, day, Math.floor(minute / 60), minute % 60) ??
      fromNewYork(year, month, day, 3) ??
      NaN
    if (!(at(0) < to)) return found
    const open =
      days[date.toISOString().slice(0, 10)] ?? week[date.getUTCDay()] ?? []
    for (const [opens, closes] of open) {
      const [start, end] = [Math.max(from, at(opens)), Math.min(to, at(closes))]
      if (!(start < end)) continue
      const last = found.at(-1)
      if (last?.[1] === start) last[1] = end
      else found.push([start, end])
    }
  }
}

/** How much of the time between two moments is trading time, in ms. 0 when `to` is not later. */
export function tradingMs(
  hours: TradingHours,
  from: number,
  to: number
): number {
  if (hours === "always") return Math.max(0, to - from)
  return tradingStretches(hours, from, to).reduce(
    (sum, [start, end]) => sum + end - start,
    0
  )
}

/** Whether it trades all the way from one moment to a later one. */
export const tradesThrough = (
  hours: TradingHours,
  from: number,
  to: number
): boolean => tradingMs(hours, from, to) === to - from

/** Whether it trades at this moment. The minute it opens counts, and the minute it closes does not. */
export const isTrading = (hours: TradingHours, ts: number): boolean =>
  tradesThrough(hours, ts, ts + 1)

/** Whether the minute that ended at `ts` was trading time. One of a night is not, also when a source repeats its last price through it. */
export const isTradingMinute = (hours: TradingHours, ts: number): boolean =>
  tradesThrough(hours, ts - MINUTE, ts)

/** The first moment from `ts` on at which it trades: `ts` itself while it is open. Null when the timetable has none for two weeks. */
export function nextTradingTs(hours: TradingHours, ts: number): number | null {
  if (hours === "always") return ts
  return tradingStretches(hours, ts, ts + LONGEST_CLOSED_MS)[0]?.[0] ?? null
}

/** The latest moment with at least `ms` of trading time between it and `until`: how far back a history has to go to hold so much. */
export function tradingSince(
  hours: TradingHours,
  until: number,
  ms: number
): number {
  if (hours === "always") return until - ms
  let back = ms
  while (tradingMs(hours, until - back, until) < ms) {
    if (back >= LONGEST_LOOK_BACK_MS) return until - back
    back += DAY
  }
  let missing = ms
  const stretches = tradingStretches(hours, until - back, until)
  for (const [start, end] of stretches.reverse()) {
    if (end - start >= missing) return end - missing
    missing -= end - start
  }
  return until - back
}

/** What is wrong with trading hours, as one sentence. Null when they can be used. Rows are held to it when they load. */
export function tradingHoursProblem(hours: TradingHours): string | null {
  if (hours === "always") return null
  const { week, days } = hours
  if (week.length !== 7)
    return "A week of trading hours has seven days, Sunday first."
  for (const open of [...week, ...Object.values(days)]) {
    let last = -1
    for (const [from, to] of open) {
      const isDay =
        Number.isInteger(from) &&
        Number.isInteger(to) &&
        from >= 0 &&
        from < to &&
        to <= MINUTES_A_DAY
      if (!isDay)
        return `Trading from minute ${from} to minute ${to} is no part of a day.`
      if (from <= last)
        return `Trading from minute ${from} begins before the stretch ahead of it is over.`
      last = to
    }
  }
  for (const day of Object.keys(days)) {
    const ts = Date.parse(`${day}T00:00:00Z`)
    if (Number.isNaN(ts) || new Date(ts).toISOString().slice(0, 10) !== day)
      return `${day} is no date.`
  }
  return week.some((open) => open.length > 0)
    ? null
    : "It never trades. A week needs a day with trading hours."
}
