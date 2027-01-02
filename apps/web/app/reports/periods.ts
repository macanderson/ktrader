/**
 * The time frames of the Reports page, as days of New York. Safe in the browser.
 * `custom` is whatever two days the owner types, so it has no period here.
 */
import { lastDays } from "@ktrader/core/records/pulse"

export const SPANS = [
  "today",
  "yesterday",
  "week",
  "thisWeek",
  "month",
  "thisMonth",
  "lastMonth",
  "quarter",
  "lastQuarter",
  "year",
  "all",
  "custom",
] as const
export type Span = (typeof SPANS)[number]

export const SPAN_LABELS: Record<Span, string> = {
  today: "Today",
  yesterday: "Yesterday",
  week: "7 days",
  thisWeek: "This week",
  month: "30 days",
  thisMonth: "This month",
  lastMonth: "Last month",
  quarter: "This quarter",
  lastQuarter: "Last quarter",
  year: "This year",
  all: "All time",
  custom: "Custom",
}

const DAY_MS = 86_400_000

const dayBefore = (day: string): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10)

/** The first day of the quarter that `day` is in. */
const quarterOf = (day: string): string => {
  const month = Math.floor((Number(day.slice(5, 7)) - 1) / 3) * 3 + 1
  return `${day.slice(0, 4)}-${String(month).padStart(2, "0")}-01`
}

/** The first and the last day of a time frame that ends today, or of one that is over. A week begins on Monday, as in the groups of a statement. A null `from` begins with the account. */
export function periodOf(
  span: Exclude<Span, "custom">,
  today: string
): { from: string | null; to: string } {
  const month = `${today.slice(0, 7)}-01`
  switch (span) {
    case "today":
      return lastDays(today, 1)
    case "yesterday": {
      const day = dayBefore(today)
      return { from: day, to: day }
    }
    case "week":
      return lastDays(today, 7)
    case "thisWeek": {
      const sinceMonday =
        (new Date(Date.parse(`${today}T00:00:00Z`)).getUTCDay() + 6) % 7
      return lastDays(today, sinceMonday + 1)
    }
    case "month":
      return lastDays(today, 30)
    case "thisMonth":
      return { from: month, to: today }
    case "lastMonth": {
      const last = dayBefore(month)
      return { from: `${last.slice(0, 7)}-01`, to: last }
    }
    case "quarter":
      return { from: quarterOf(today), to: today }
    case "lastQuarter": {
      const last = dayBefore(quarterOf(today))
      return { from: quarterOf(last), to: last }
    }
    case "year":
      return { from: `${today.slice(0, 4)}-01-01`, to: today }
    case "all":
      return { from: null, to: today }
  }
}
