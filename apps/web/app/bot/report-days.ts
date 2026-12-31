/** Which days the report on the Bot page is about. The choice stands in the address, so that a reload and a link keep it. */
import { isDay, type Period } from "@ktrader/core/records/period"
import { newYorkDay } from "@ktrader/core/time"

import { addressWith } from "./tabs"

export const REPORT_DAYS = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "all", label: "All trades" },
  { value: "own", label: "Choose days" },
] as const
export type ReportDays = (typeof REPORT_DAYS)[number]["value"]

/** What the address says: how the days are chosen, and the two days. Today is the last one of the quick choices. */
export interface ReportPeriod extends Period {
  days: ReportDays
}

const BETWEEN = "_"

/** The day in New York, `days` calendar days before that of `now`. */
export const dayBefore = (now: number, days: number): string => {
  const today = Date.parse(`${newYorkDay(now)}T00:00:00Z`)
  return new Date(today - days * 86_400_000).toISOString().slice(0, 10)
}

/**
 * The period that `days` of the address names: "30", "all", or two days as "2026-12-01_2026-12-30".
 * Anything else is the last seven days, today with them.
 */
export function reportPeriod(asked: string | null, now: number): ReportPeriod {
  if (asked === "all") return { days: "all", from: null, to: null }
  const [from = "", to = ""] = asked?.split(BETWEEN) ?? []
  if (isDay(from) && isDay(to)) return { days: "own", from, to }
  const days = asked === "30" ? "30" : "7"
  return { days, from: dayBefore(now, Number(days) - 1), to: null }
}

/** What stands in the address for these days. Null for the ones that need no word. */
export const askedDays = (
  days: ReportDays,
  { from, to }: { from: string; to: string }
): string | null =>
  days === "own" ? `${from}${BETWEEN}${to}` : days === "7" ? null : days

export const daysAddress = (
  path: string,
  search: string,
  days: string | null
): string => addressWith(path, search, "days", days)
