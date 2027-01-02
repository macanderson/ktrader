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
import { contracts, fullDate, timeOfDay } from "@ktrader/ui/lib/format"

import { sideOn, tickerName } from "@/lib/records"

import type { ReadyStatement, StatementBot } from "./api"

/** Noon of a day like "2026-12-30", which is the same day in New York. */
export const noonOf = (day: string): number => Date.parse(`${day}T17:00:00Z`)

/** "Dec 30, 2026 4:41 PM". */
export const momentOf = (ts: number): string =>
  `${fullDate(ts)} ${timeOfDay(ts)}`

/** The name of every statement. */
export const STATEMENT_NAME = "ktrader account statement"

/** On every page of a statement of play money, and above it on the screen. */
export const PAPER_MARK = "Paper account, simulated trades"

/** Whose statement it is: the whole account, or some bots. No account number is ever in it. */
export function accountWords({
  money,
  chosen,
}: Pick<ReadyStatement, "money" | "chosen">): string {
  const names = chosen.map(({ name }) => name).join(", ")
  if (money === "paper") return `Paper account of ${names}`
  return names === "" ? "Account at Kalshi" : `${names}, at Kalshi`
}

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

/** Who made a trade: its strategies and its bot, or that no bot did. */
export const makerWords = (
  { strategies, bot, by }: StatementTrade,
  bots: readonly StatementBot[]
): string =>
  [
    ...strategies,
    bots.find(({ id }) => id === bot)?.name ??
      (by === "manual" ? "No bot" : byWords(by)),
  ].join(", ")

/** Every line of the cash that is no trade and no market that paid. */
export const isTransfer = (line: CashLine): line is TransferLine =>
  line.kind !== "trade" && line.kind !== "settlement"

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
  returned: " (returned by the bank)",
}

/** Where a line comes from. */
export const sourceWords = (
  { source }: Pick<TransferLine, "source">,
  isPaper: boolean
): string =>
  source === "entered"
    ? "Entered by hand"
    : source === "worked_out"
      ? "Worked out"
      : isPaper
        ? "ktrader"
        : "Kalshi"

/** What became of a payment, in a word. */
export const stateWords = ({ state }: Pick<TransferLine, "state">): string =>
  ({
    done: "Completed",
    waiting: "Pending",
    failed: "Failed",
    returned: "Returned",
  })[state]

/** The same as `lineWords`, without the state: for a list that has it beside. */
export const transferWords = ({
  kind,
  method,
}: Pick<TransferLine, "kind" | "method">): [what: string, how: string] => [
  KIND_WORDS[kind],
  kind === "unexplained"
    ? "In no list of the account"
    : (METHODS[method] ?? method),
]

const KIND_WORDS: Record<TransferLine["kind"], string> = {
  deposit: "Deposit",
  withdrawal: "Withdrawal",
  credit: "Credit",
  interest: "Interest",
  move: "Moved between parts of the account",
  start: "Play money",
  unexplained: "Unexplained difference",
}

/** What a line of the cash is, and what about: ["Deposit", "Bank transfer (ACH)"]. */
export function lineWords(line: CashLine): [what: string, detail: string] {
  if (isTransfer(line)) {
    const [what, how] = transferWords(line)
    return [`${what}${STATE_WORDS[line.state]}`, how]
  }
  const name = tickerName(line.ticker)
  if (line.kind === "trade") return [confirmWords(line), name]
  return [line.cash === 0 ? "Market ended, nothing paid" : "Market paid", name]
}
