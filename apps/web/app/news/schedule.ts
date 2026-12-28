/**
 * Where a scheduled release sits in Kalshi's timetable: how far away it is, and
 * which 15-minute windows and hourly contracts trade through its quiet time.
 * Safe in the browser.
 */
import type { CalendarEvent } from "@ktrader/core"
import { currentWindow, nextEvents } from "@ktrader/kalshi/tickers"
import { hourOfDay, timeRange } from "@ktrader/ui/lib/format"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const QUARTER = 15 * MINUTE

type Timed = Pick<CalendarEvent, "ts" | "quietFrom" | "quietTo">

/** The contracts that trade at some moment of an event's quiet time. */
export interface Touched {
  /** 15-minute windows, soonest first. None during Kalshi's weekly maintenance. */
  windows: { openTs: number; closeTs: number }[]
  /** When the hourly levels and ranges close whose last hour it is, soonest first. */
  hours: number[]
}

/**
 * The windows and hours an event falls into. The moment of the release always
 * counts, also when the quiet time around it is empty.
 */
export function touched({ ts, quietFrom, quietTo }: Timed): Touched {
  const from = Math.min(quietFrom, ts)
  // The quiet time ends before `quietTo`. A release at 9:00 sharp is in the window that opens then.
  const to = Math.max(quietTo, ts + 1)
  const windows: Touched["windows"] = []
  for (let at = from; at < to; at = (Math.floor(at / QUARTER) + 1) * QUARTER) {
    const window = currentWindow(at)
    if (window) windows.push({ openTs: window.openTs, closeTs: window.closeTs })
  }
  const hours: number[] = []
  for (let at = from; at < to;) {
    const [next] = nextEvents("KXBTCD", at, 1)
    // Around the weekly maintenance the next close can be hours away.
    if (!next || next.closeTs - HOUR >= to) break
    hours.push(next.closeTs)
    at = next.closeTs
  }
  return { windows, hours }
}

const listed = (names: readonly string[]): string =>
  names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`

/** "Falls into the 8:30 – 8:45 AM window, and the 9 AM levels and ranges." */
export function touchedWords({ windows, hours }: Touched): string {
  const [first] = windows
  const last = windows.at(-1)
  const inWindows =
    first && last
      ? windows.length === 1
        ? `the ${timeRange(first.openTs, first.closeTs)} window`
        : `${windows.length} windows, ${timeRange(first.openTs, last.closeTs)}`
      : null
  const inHours =
    hours.length > 0
      ? `the ${listed(hours.map(hourOfDay))} levels and ranges`
      : null
  if (inWindows && inHours) return `Falls into ${inWindows}, and ${inHours}.`
  if (inWindows) return `Falls into ${inWindows}. No hourly contract ends then.`
  if (inHours) return `Falls into ${inHours}. No 15-minute window trades then.`
  return "No 15-minute window and no hourly contract trades then."
}

/** The first release that is still to come. `events` are soonest first. Null when there is none. */
export const nextRelease = <Event extends Pick<CalendarEvent, "ts">>(
  events: readonly Event[],
  now: number
): Event | null => events.find(({ ts }) => ts > now) ?? null

/** Whether no new calls are made around this event right now. */
export const isQuietNow = (
  { quietFrom, quietTo }: Pick<CalendarEvent, "quietFrom" | "quietTo">,
  now: number
): boolean => quietFrom <= now && now < quietTo

/** "2 days 5 h" for a wait of a day or more. Null below that: a countdown says it better. */
export function longWait(ms: number): string | null {
  if (ms < DAY) return null
  const days = Math.floor(ms / DAY)
  const hours = Math.floor((ms % DAY) / HOUR)
  const counted = `${days} ${days === 1 ? "day" : "days"}`
  return hours === 0 ? counted : `${counted} ${hours} h`
}
