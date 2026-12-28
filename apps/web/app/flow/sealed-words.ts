/** How the Flow page says which weeks its history leaves out. Safe in the browser. */
import { dayOfYear, fullDate, timeOfDay } from "@ktrader/ui/lib/format"

import type { Sealed } from "@/app/flow/history"

/** "Dec 5, 7:00 PM". The seal is set in UTC, and the page speaks New York time. */
const moment = (ts: number): string => `${dayOfYear(ts)}, ${timeOfDay(ts)}`

/**
 * "Left out until Jan 16, 2027, 7:00 PM ET: 15-minute windows that closed after
 * Dec 5, 7:00 PM, and hourly contracts that closed after Dec 16, 7:00 PM. …"
 */
export function sealedWords({ until, windowsFrom, hoursFrom }: Sealed): string {
  const parts = [
    Number.isFinite(windowsFrom)
      ? `15-minute windows that closed after ${moment(windowsFrom)}`
      : null,
    Number.isFinite(hoursFrom)
      ? `hourly contracts that closed after ${moment(hoursFrom)}`
      : null,
  ].filter((part) => part !== null)
  return `Left out until ${fullDate(until)}, ${timeOfDay(until)} ET: ${parts.join(", and ")}. They are set aside for one test of the strategy.`
}
