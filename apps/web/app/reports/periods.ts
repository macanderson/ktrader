/**
 * The time frames of the Reports page, as days of New York. Safe in the browser.
 * `custom` is whatever two days the owner types, so it has no period here.
 */
import { daysIn, lastDays } from "@ktrader/core/records/pulse"
import type { PulsePeriod } from "@ktrader/core/records/pulse"

export const SPANS = [
  "today",
  "week",
  "month",
  "thisMonth",
  "lastMonth",
  "year",
  "all",
  "custom",
] as const
export type Span = (typeof SPANS)[number]

export const SPAN_LABELS: Record<Span, string> = {
  today: "Today",
  week: "7 days",
  month: "30 days",
  thisMonth: "This month",
  lastMonth: "Last month",
  year: "This year",
  all: "All time",
  custom: "Custom",
}

const DAY_MS = 86_400_000

const dayBefore = (day: string): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10)

/** The first and the last day of a time frame that ends today. A null `from` begins with the account. */
export function periodOf(
  span: Exclude<Span, "custom">,
  today: string
): { from: string | null; to: string } {
  const month = `${today.slice(0, 7)}-01`
  switch (span) {
    case "today":
      return lastDays(today, 1)
    case "week":
      return lastDays(today, 7)
    case "month":
      return lastDays(today, 30)
    case "thisMonth":
      return { from: month, to: today }
    case "lastMonth": {
      const last = dayBefore(month)
      return { from: `${last.slice(0, 7)}-01`, to: last }
    }
    case "year":
      return { from: `${today.slice(0, 4)}-01-01`, to: today }
    case "all":
      return { from: null, to: today }
  }
}

/** What a period is held against, in words: "the 7 days before", "the day before". */
export const beforeWords = (period: PulsePeriod): string => {
  const count = daysIn(period)
  return count === 1 ? "the day before" : `the ${count} days before`
}
