/**
 * The words of a statement, the same on the Reports page and in the PDF. Safe in the browser.
 */
import { PULSE_KEYS } from "@ktrader/core/records/pulse"
import type { PulseKey, PulsePeriod } from "@ktrader/core/records/pulse"
import type { StatementTrade } from "@ktrader/core/records/statement"
import type {
  CashLine,
  TradeLine,
  TransferLine,
} from "@ktrader/core/records/statement-cash"
import {
  contracts,
  dollars,
  fullDate,
  percent,
  signedDollars,
} from "@ktrader/ui/lib/format"

import { sideOn, tickerName } from "@/lib/records"

/** Noon of a day like "2026-12-30", which is the same day in New York. */
export const noonOf = (day: string): number => Date.parse(`${day}T17:00:00Z`)

/** "Dec 1, 2026 to Dec 31, 2026", and one day by itself. */
export const periodWords = ({ from, to }: PulsePeriod): string =>
  from === to
    ? fullDate(noonOf(from))
    : `${fullDate(noonOf(from))} to ${fullDate(noonOf(to))}`

export const PULSE_LABELS: Record<PulseKey, string> = {
  profit: "Profit after fees",
  return: "Return on what was paid",
  winRate: "Trades that made money",
  trades: "Trades",
  perTrade: "Profit a trade",
  fees: "Fees",
  fall: "Largest fall",
}

export const PULSE_EXPLAINED: Record<PulseKey, string> = {
  profit: "What all trades with a result made together, after Kalshi's fees.",
  return:
    "Profit for each dollar that the contracts cost. Ten percent is ten cents made on a dollar paid.",
  winRate: "The share of trades with a result that ended with a profit.",
  trades:
    "How many markets were traded and have a result. One market is one trade, however many orders went into it.",
  perTrade: "What one trade made on average, after fees.",
  fees: "What Kalshi took for the trades.",
  fall: "The most that the profit fell from a high of its own, from the end of one day to the end of a later one.",
}

const isMoney = (key: PulseKey): boolean =>
  key === "profit" || key === "perTrade" || key === "fees" || key === "fall"

/** A number of the pulse as the page writes it. */
export function pulseValue(key: PulseKey, value: number | null): string | null {
  if (value === null) return null
  if (key === "trades") return String(value)
  if (key === "return" || key === "winRate") return percent(value, 1)
  return key === "profit" || key === "perTrade"
    ? signedDollars(value)
    : dollars(value)
}

/** The difference to the period before: "+$4.12", "+3.1 points", "+12". */
export function pulseChange(
  key: PulseKey,
  change: number | null
): string | null {
  if (change === null) return null
  const sign = change > 0 ? "+" : change < 0 ? "−" : ""
  const size = Math.abs(change)
  if (key === "trades") return `${sign}${size}`
  if (isMoney(key)) return `${sign}${dollars(size)}`
  const points = (size * 100).toFixed(1)
  return `${sign}${points} ${points === "1.0" ? "point" : "points"}`
}

export { PULSE_KEYS }

/** "Bought 10 UP" or "Sold 4 NO". */
export const confirmWords = ({
  action,
  side,
  qty,
  ticker,
}: TradeLine): string =>
  `${action === "buy" ? "Bought" : "Sold"} ${contracts(qty)} ${sideOn(ticker, side)}`

export const BY_WORDS = {
  bot: "Bot",
  manual: "By hand",
  both: "Bot and by hand",
} as const

export const byWords = (by: StatementTrade["by"]): string =>
  by === null ? "Not known" : BY_WORDS[by]

/** How a trade ended, in a word. */
export function outcomeWord({ pnl, result }: StatementTrade): string {
  if (pnl === null) return "Open"
  if (result === null) return "Closed"
  return pnl > 0 ? "Won" : pnl < 0 ? "Lost" : "Even"
}

/** The side that a trade bought: "UP", "NO", or "Both". */
export const sideWords = ({ ticker, side }: StatementTrade): string =>
  side === "both" ? "Both" : sideOn(ticker, side)

const METHODS: Record<string, string> = {
  ach: "Bank transfer (ACH)",
  wire: "Wire",
  crypto: "Crypto",
  debit: "Debit card",
  apm: "Other payment",
  bank_transfer: "Bank transfer",
  cash_voucher: "Cash voucher",
  points: "Points",
}

const STATE_WORDS: Record<TransferLine["state"], string> = {
  done: "",
  waiting: " (waiting)",
  failed: " (did not go through)",
}

const KIND_WORDS: Record<TransferLine["kind"], string> = {
  deposit: "Deposit",
  withdrawal: "Withdrawal",
  credit: "Credit",
}

/** What a line of the cash is, and what about: ["Deposit", "Bank transfer (ACH)"]. */
export function lineWords(line: CashLine): [what: string, detail: string] {
  switch (line.kind) {
    case "trade":
      return [confirmWords(line), tickerName(line.ticker)]
    case "settlement":
      return [
        line.cash === 0 ? "Market ended, nothing paid" : "Market paid",
        tickerName(line.ticker),
      ]
    case "deposit":
    case "withdrawal":
    case "credit":
      return [
        `${KIND_WORDS[line.kind]}${STATE_WORDS[line.state]}`,
        METHODS[line.method] ?? line.method,
      ]
  }
}
