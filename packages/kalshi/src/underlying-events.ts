/**
 * Which events of Kalshi draw the price of an underlying on one UTC day, and what such a
 * chart says. Pure, and safe in the browser. The table behind it: `underlying-charts.ts`.
 */
import { fromNewYork, newYork } from "@ktrader/core"
import { tradingStretches } from "@ktrader/core/trading-hours"

import type { UnderlyingChart } from "./underlying-charts"
import {
  asRow,
  optional,
  readNumber,
  readRows,
  readText,
  WireError,
} from "./wire"
import type { Row } from "./wire"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const QUARTER = 15 * MINUTE

const MONTHS = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ")
/** How Kalshi names the distance between two values of a chart. */
const EVERY: Readonly<Record<string, number>> = { "1s": SECOND, "1m": MINUTE }

export interface ChartEvent {
  ticker: string
  draws: "seconds" | "minutes"
  /** Its chart covers the time from here to its close. */
  fromTs: number
  closeTs: number
  /** When to ask for its chart. */
  readyTs: number
  /** From then on its chart shows none of its time any more. Infinity where Kalshi keeps it. */
  goneTs: number
}

/** How long after its close a chart is whole. An index is worked out for a few minutes more. */
const WHOLE_AFTER_MS = 6 * MINUTE
/** A chart that shows the hour before the request does not have to be whole. */
const LIVE_BEFORE_MS = 10 * MINUTE

const two = (value: number): string => String(value).padStart(2, "0")

/** Puts the moment an event closes into the form of its series' tickers. */
function tickerOf(form: string, closeTs: number): string {
  const { year, month, day, hour, minute } = newYork(closeTs)
  return form
    .replace("{yy}", two(year % 100))
    .replace("{MON}", MONTHS[month - 1] ?? "")
    .replace("{dd}", two(day))
    .replace("{HH}", two(hour))
    .replace("{mm}", two(minute))
}

type Open = ReturnType<typeof tradingStretches>

const secondsOf = (series: string, closeTs: number) => ({
  ticker: tickerOf(`${series}-{yy}{MON}{dd}{HH}{mm}`, closeTs),
  draws: "seconds" as const,
  fromTs: closeTs - HOUR,
  closeTs,
})

/**
 * The ticker of the event whose chart shows the newest seconds at `now`: the one that
 * closes next. At the moment of a close that is the event which begins then, and its chart
 * also holds the three quarters of an hour before. Null for a row without seconds. Whether
 * the market is open is for the caller to say: Kalshi draws a closed one too.
 */
export const runningEventOf = (
  { seconds }: UnderlyingChart,
  now: number
): string | null =>
  seconds === null
    ? null
    : secondsOf(seconds, (Math.floor(now / QUARTER) + 1) * QUARTER).ticker

/** The last quarter of an hour in each part of the day whose contracts could close, in the parts that have one. */
function lastCloses(day: number, open: Open, part: number): number[] {
  const closes: number[] = []
  for (let from = day; from < day + DAY; from += part) {
    const closeTs = Math.max(
      ...open.map(([start, end]) => {
        const last = Math.floor(Math.min(end, from + part) / QUARTER) * QUARTER
        return last - QUARTER >= Math.max(start, from) ? last : -Infinity
      })
    )
    if (closeTs > -Infinity) closes.push(closeTs)
  }
  return closes
}

/** One event for every hour with trading: its chart then holds all of that hour. */
const keptSeconds = (series: string, day: number, open: Open): ChartEvent[] =>
  lastCloses(day, open, HOUR).map((closeTs) => ({
    ...secondsOf(series, closeTs),
    readyTs: closeTs + WHOLE_AFTER_MS,
    goneTs: Infinity,
  }))

/**
 * The events of charts that show the hour before the request (`isLiveOnly`): one every
 * half hour. Each second is then in two of them, and one run may fail. The last one closes
 * a quarter of an hour after the market. No contract does, but Kalshi draws it like any
 * other, and it brings what came after the run before: the end of trading, on which the
 * contracts settle, and the closing value.
 */
function liveSeconds(series: string, day: number, open: Open): ChartEvent[] {
  const whileOpen = lastCloses(day, open, HOUR / 2).map((closeTs) => ({
    ...secondsOf(series, closeTs),
    readyTs: closeTs - LIVE_BEFORE_MS,
  }))
  const afterwards = open
    // One that goes on at midnight has not closed: the next day has its end.
    .filter(([, end]) => end < day + DAY)
    .map(([, end]) => {
      const closeTs = Math.floor(end / QUARTER) * QUARTER + QUARTER
      return {
        ...secondsOf(series, closeTs),
        readyTs: closeTs + WHOLE_AFTER_MS,
      }
    })
  return [...whileOpen, ...afterwards].map((event) => ({
    ...event,
    goneTs: event.closeTs + HOUR,
  }))
}

/** The events whose charts reach into the day, which can close days after it. */
function minuteEvents(
  { tradingHours, minutes }: UnderlyingChart,
  day: number,
  open: Open
): ChartEvent[] {
  const { year, month, day: date } = newYork(day)
  const midnight = (later: number): number =>
    fromNewYork(year, month, date + later, 0) ?? NaN
  const events = new Map<string, ChartEvent>()
  const latest = Math.ceil(minutes.spanMs / DAY) + 1
  for (let later = 0; later <= latest; later++) {
    const [from, to] = [midnight(later), midnight(later + 1)]
    const ends = tradingStretches(tradingHours, from, to).at(-1)?.[1]
    if (ends === undefined) continue
    if (minutes.isWeekly) {
      // A Saturday has no trading, so what is left of the week ends with its Friday.
      const saturday = midnight(later + 6 - newYork(from).weekday)
      if (tradingStretches(tradingHours, to, saturday).length > 0) continue
    }
    for (const minute of minutes.closes) {
      const closes = minute === 1_440 ? to : wallClock(from, minute)
      const closeTs = Math.min(closes, ends)
      const fromTs = closeTs - minutes.spanMs
      if (!open.some(([start, end]) => start < closeTs && end > fromTs))
        continue
      const ticker = tickerOf(minutes.ticker, closeTs)
      events.set(ticker, {
        ticker,
        draws: "minutes",
        fromTs,
        closeTs,
        readyTs: closeTs + WHOLE_AFTER_MS,
        goneTs: Infinity,
      })
    }
  }
  return [...events.values()]
}

/** A minute of the New York day that begins at `midnight`. */
function wallClock(midnight: number, minute: number): number {
  const { year, month, day } = newYork(midnight)
  return (
    fromNewYork(year, month, day, Math.floor(minute / 60), minute % 60) ?? NaN
  )
}

/**
 * Every event whose chart holds values of the UTC day that begins at `day`, the last to
 * close first. None for a day without trading. A chart of minutes can cover two days or
 * a week, and is then on the list of each.
 */
export function chartEventsOf(row: UnderlyingChart, day: number): ChartEvent[] {
  const open = tradingStretches(row.tradingHours, day, day + DAY)
  if (open.length === 0) return []
  const { seconds, isLiveOnly } = row
  const secondEvents = isLiveOnly ? liveSeconds : keptSeconds
  return [
    ...(seconds === null ? [] : secondEvents(seconds, day, open)),
    ...minuteEvents(row, day, open),
  ].sort((a, b) => b.closeTs - a.closeTs)
}

/** What a chart shows. */
export interface ChartValues {
  /** `UnderlyingChart.id` of what it draws. */
  id: string
  /** How far apart its values are: a second or a minute, in ms. */
  everyMs: number
  /**
   * Oldest first, each under Kalshi's own time: the beginning of the second or minute
   * that it closes. The value of a minute is that of its last second, but not on every day:
   * for some weeks the daily charts of metals drew another price than the 15-minute ones.
   */
  points: { ts: number; value: number }[]
}

/** Reads the answer of `GET /live_data/events/<event>`. Null when there is no chart. Fails on one that is drawn in another way. */
export function readUnderlyingChart(body: Row): ChartValues | null {
  if (!body.live_data) return null
  const details = asRow(asRow(body.live_data, "live_data").details, "details")
  const interval = readText(details, "interval")
  const everyMs = EVERY[interval]
  if (everyMs === undefined)
    throw new WireError(`Kalshi drew a value every "${interval}"`)
  return {
    id: readText(details, "asset"),
    everyMs,
    points: readRows(details, "timeseries").flatMap((row) => {
      const ts = readNumber(row, "t")
      if (ts % everyMs !== 0)
        throw new WireError(`Kalshi drew a value at ${ts.toString()}`)
      const value = optional(readNumber, row, "v")
      return value === null ? [] : [{ ts, value }]
    }),
  }
}
