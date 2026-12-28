/** Scheduled events and the quiet time around them. Safe for the browser. */
import { fromNewYork, type CalendarEvent, type Impact } from "@ktrader/core"

const MINUTE = 60_000

/**
 * Minutes to stay out before and after an event. Measured on Bitcoin since 2021: consumer
 * prices, jobs and the Fed bring two to four times the usual movement for a quarter of an
 * hour and one and a half times for another. Producer prices are over after a quarter of
 * an hour, and smaller numbers after five minutes.
 */
const QUIET: Record<Impact, { before: number; after: number }> = {
  1: { before: 0, after: 5 },
  2: { before: 5, after: 15 },
  3: { before: 15, after: 30 },
}

export type EventKind =
  | "cpi"
  | "ppi"
  | "pce"
  | "gdp"
  | "jobs"
  | "jolts"
  | "fed-decision"
  | "fed-press"
  | "fed-minutes"
  | "kalshi-maintenance"
  | "options-expiry"
  | "stocks-open"
  | "stocks-close"

/** An event as its schedule describes it. */
export interface Plan extends Pick<
  CalendarEvent,
  "title" | "source" | "url" | "impact" | "topic"
> {
  kind: EventKind
  ts: number
  /** How long it goes on. The quiet time ends some minutes after that. */
  minutes?: number
}

export function toEvent({ kind, minutes = 0, ...plan }: Plan): CalendarEvent {
  const { before, after } = QUIET[plan.impact]
  return {
    ...plan,
    id: `${kind}-${new Date(plan.ts).toISOString().slice(0, 16)}`,
    quietFrom: plan.ts - before * MINUTE,
    quietTo: plan.ts + (minutes + after) * MINUTE,
    exact: true,
  }
}

/** Every event's id begins with its kind. */
export function isKind({ id }: CalendarEvent, kind: EventKind): boolean {
  return id.startsWith(`${kind}-`)
}

/** Whether a rule that skips news stays out at this moment. */
export function isQuiet(events: readonly CalendarEvent[], ts: number): boolean {
  return events.some(
    ({ quietFrom, quietTo }) => quietFrom <= ts && ts < quietTo
  )
}

/** The instant a New York clock shows this time on this day: ("2027-01-13", "08:30"). */
export function newYorkTime(day: string, clock: string): number {
  const [year = 0, month = 0, date = 0] = day.split("-").map(Number)
  const [hour = 0, minute = 0] = clock.split(":").map(Number)
  const ts = fromNewYork(year, month, date, hour, minute)
  // Only an hour at night in March is ever missing, and nothing is scheduled in it.
  if (ts === null) throw new RangeError(`${day} has no ${clock} in New York`)
  return ts
}
