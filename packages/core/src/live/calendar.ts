/** Scheduled events at one moment. */
import type { CalendarEvent } from "../news"

const isOn = ({ quietFrom, quietTo }: CalendarEvent, now: number): boolean =>
  quietFrom <= now && now < quietTo

/** True inside the quiet time around any event. */
export const isQuiet = (
  events: readonly CalendarEvent[],
  now: number
): boolean => events.some((event) => isOn(event, now))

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
