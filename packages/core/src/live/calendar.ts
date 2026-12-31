/** Scheduled events at one moment. */
import type { CalendarDay } from "../backtest"
import type { CalendarEvent, KnownEvent } from "../news"

const isOn = (
  { quietFrom, quietTo }: Pick<CalendarEvent, "quietFrom" | "quietTo">,
  now: number
): boolean => quietFrom <= now && now < quietTo

/** True inside the quiet time around any event. */
export const isQuiet = (
  events: readonly CalendarEvent[],
  now: number
): boolean => events.some((event) => isOn(event, now))

/** What `isQuiet` said at a moment that is past: an event counts only while the calendar had it. */
export const wasQuiet = (
  events: readonly KnownEvent[],
  then: number
): boolean =>
  events.some(
    (event) =>
      isOn(event, then) &&
      event.knownFrom <= then &&
      then < (event.knownTo ?? Infinity)
  )

/** The days that know their events, as a test takes them. The others are left out, and the test says so. */
export const calendarOf = (
  days: readonly {
    from: number
    to: number
    events?: readonly KnownEvent[]
  }[]
): CalendarDay[] =>
  days.flatMap(({ from, to, events }) => (events ? [{ from, to, events }] : []))

/**
 * The event to show: one whose quiet time is on, or else the next one. An event
 * that is still to come goes before one that has just happened. Background
 * events are left out.
 */
export function nextEvent(
  events: readonly CalendarEvent[],
  now: number
): CalendarEvent | null {
  const relevant = events
    .filter(({ impact }) => impact >= 2)
    .sort((a, b) => a.ts - b.ts)
  const ahead = relevant.filter(({ ts }) => ts > now)
  return (
    [...ahead, ...relevant].find((event) => isOn(event, now)) ??
    ahead[0] ??
    null
  )
}
