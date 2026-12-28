import type { CalendarEvent } from "@ktrader/core"

const HOUR = 60 * 60_000

/**
 * Whether an event deserves a warning now: "near" from an hour ahead, "quiet"
 * while no calls are made around it. It goes by the times of this event alone,
 * because the desk is also quiet around small ones that are not worth a warning.
 */
export function eventNotice(
  { ts, quietFrom, quietTo }: CalendarEvent,
  now: number
): "near" | "quiet" | null {
  if (now >= quietTo) return null
  if (now >= quietFrom) return "quiet"
  return ts - now <= HOUR ? "near" : null
}
