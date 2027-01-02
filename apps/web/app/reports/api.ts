/**
 * What the Reports page and `/api/reports/statement` say to each other. Safe in the browser.
 *
 * The address carries the choice: `from` and `to` are days of New York like "2026-12-30",
 * `manual=1` counts the trades placed by hand, `balances=1` shows the cash. Without the
 * last two it is the owner's default (`STATEMENT_DEFAULT`). `money=paper` is the statement of
 * the bots on paper, and `bot` with an id of the list, as often as needed, takes some bots alone.
 */
import { isBotId } from "@ktrader/core/bots/list"
import type { OrderStats } from "@ktrader/core/records/bot-trades"
import { isDay } from "@ktrader/core/records/period"
import type { Statement } from "@ktrader/core/records/statement"
import type { Against } from "@ktrader/core/strategy/track"

/** Real money and play money are never in one statement. */
export type StatementMoney = "real" | "paper"

export interface StatementAsk {
  money: StatementMoney
  /**
   * The bots to count, by their ids. Null with real money is the whole account, and on paper
   * the main paper bot: many bots on paper make the same trade, so nobody adds them by default.
   */
  bots: string[] | null
  /** Null begins with the first line of the account. */
  from: string | null
  /** Null is today. */
  to: string | null
  manual: boolean
  balances: boolean
}

/** A bot that a statement can be about. */
export interface StatementBot {
  id: string
  name: string
}

/** What the trades made day by day, beside what their tests had promised before each day. */
export interface AgainstTests {
  /** The one bot that it is about, by its id, or "real" and "paper" for several together. */
  bot: string
  /** Added up from the first day of the period on. */
  days: ({ day: string } & Against)[]
}

export interface ReadyStatement {
  state: "ready"
  money: StatementMoney
  statement: Statement
  /** Every bot with this money, for the choice. */
  bots: StatementBot[]
  /** Those that the statement is about. Empty for the whole account. */
  chosen: StatementBot[]
  /** What became of the bots' orders in the period. Null without a database. */
  orders: OrderStats | null
  /** Null when no chosen bot has a record of it. */
  tests: AgainstTests | null
  /** What could not be read, in sentences. */
  problems: string[]
  /** Today in New York, as "2026-12-30". */
  today: string
  /** When Kalshi, or the record of the bots on paper, was read. */
  readTs: number
}

export type StatementAnswer =
  | ReadyStatement
  /** `no_key`: this deployment has no read key. `unreachable`: Kalshi did not answer. `no_records`: no database. `wrong_bots`: a chosen bot has the other kind of money. */
  | {
      state: "no_key" | "unreachable" | "no_records" | "wrong_bots"
      problem: string
    }

/** What an address that gives a file answers when there is no statement. */
export const statusOfNone = (
  state: Exclude<StatementAnswer["state"], "ready">
): 400 | 503 => (state === "wrong_bots" ? 400 : 503)

export const STATEMENT_URL = "/api/reports/statement"
export const STATEMENT_PDF_URL = "/api/reports/statement/pdf"
/** The same as a table for a spreadsheet: `list=trades` or `list=cash`. */
export const STATEMENT_CSV_URL = "/api/reports/statement/csv"
/** Puts it into the library of reports. */
export const STATEMENT_SAVE_URL = "/api/reports/statement/save"
/** Lines of the cash that no list of Kalshi has, entered by hand or from a file. */
export const STATEMENT_ENTRIES_URL = "/api/reports/entries"

/** More bots than this at once are no choice. */
const MOST_BOTS = 60

/** The query of both addresses for a choice. */
export function statementQuery(ask: StatementAsk): string {
  const query = new URLSearchParams()
  if (ask.money === "paper") query.set("money", "paper")
  for (const bot of ask.bots ?? []) query.append("bot", bot)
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
  const money = query.get("money") ?? "real"
  if (money !== "real" && money !== "paper")
    return { problem: "money is real or paper." }
  const bots = [...new Set(query.getAll("bot"))]
  const strange = bots.find(
    (bot) => bot !== "real" && bot !== "paper" && !isBotId(bot)
  )
  if (strange !== undefined || bots.length > MOST_BOTS)
    return { problem: "A bot is named by its id in the list of bots." }
  return {
    ...{ money, bots: bots.length === 0 ? null : bots },
    ...{ from, to },
    manual: query.get("manual") === "1",
    balances: query.get("balances") === "1",
  }
}
