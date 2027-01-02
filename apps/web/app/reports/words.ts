/**
 * The words of a statement, the same on the Reports page and in the PDF. Safe in the browser.
 */
import type { PulsePeriod } from "@ktrader/core/records/pulse"
import type { StatementTrade } from "@ktrader/core/records/statement"
import type {
  CashLine,
  TradeLine,
  TransferLine,
} from "@ktrader/core/records/statement-cash"
import { contracts, fullDate } from "@ktrader/ui/lib/format"

import { sideOn, tickerName } from "@/lib/records"

/** Noon of a day like "2026-12-30", which is the same day in New York. */
export const noonOf = (day: string): number => Date.parse(`${day}T17:00:00Z`)

/** "Dec 1, 2026 to Dec 31, 2026", and one day by itself. */
export const periodWords = ({ from, to }: PulsePeriod): string =>
  from === to
    ? fullDate(noonOf(from))
    : `${fullDate(noonOf(from))} to ${fullDate(noonOf(to))}`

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
