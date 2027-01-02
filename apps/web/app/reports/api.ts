/**
 * What the Reports page and `/api/reports/statement` say to each other. Safe in the browser.
 *
 * The address carries the choice: `from` and `to` are days of New York like "2026-12-30",
 * `manual=1` counts the trades placed by hand, `balances=1` shows the cash. Without the
 * last two it is the owner's default (`STATEMENT_DEFAULT`).
 */
import { isDay } from "@ktrader/core/records/period"
import type { Statement } from "@ktrader/core/records/statement"

export interface StatementAsk {
  /** Null begins with the first line of the account. */
  from: string | null
  /** Null is today. */
  to: string | null
  manual: boolean
  balances: boolean
}

export type StatementAnswer =
  | {
      state: "ready"
      statement: Statement
      /** Today in New York, as "2026-12-30". */
      today: string
      /** When Kalshi was read. */
      readTs: number
    }
  /** `no_key`: this deployment has no read key. `unreachable`: Kalshi did not answer. */
  | { state: "no_key" | "unreachable"; problem: string }

export const STATEMENT_URL = "/api/reports/statement"
export const STATEMENT_PDF_URL = "/api/reports/statement/pdf"

/** The query of both addresses for a choice. */
export function statementQuery(ask: StatementAsk): string {
  const query = new URLSearchParams()
  if (ask.from !== null) query.set("from", ask.from)
  if (ask.to !== null) query.set("to", ask.to)
  if (ask.manual) query.set("manual", "1")
  if (ask.balances) query.set("balances", "1")
  const text = query.toString()
  return text === "" ? "" : `?${text}`
}

/** The choice that a query names, or a sentence about what is wrong with it. */
export function askedStatement(
  query: URLSearchParams
): StatementAsk | { problem: string } {
  const [from, to] = [query.get("from"), query.get("to")]
  for (const day of [from, to])
    if (day !== null && !isDay(day))
      return { problem: `There is no day ${day.slice(0, 40)}.` }
  if (from !== null && to !== null && from > to)
    return {
      problem: `The first day, ${from}, is after the last day, ${to}. Swap them.`,
    }
  return {
    ...{ from, to },
    manual: query.get("manual") === "1",
    balances: query.get("balances") === "1",
  }
}
