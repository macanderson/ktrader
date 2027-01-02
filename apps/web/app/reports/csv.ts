/**
 * The lists of a statement for a spreadsheet: every trade, and every line that moved cash. Plain
 * numbers in dollars without a sign for the currency, and each moment twice: New York and UTC.
 */
import type { CashLine } from "@ktrader/core/records/statement-cash"
import { CONTRACT, DOLLAR, PRICE_ONE } from "@ktrader/core/units"

import { sideOn, tickerName } from "@/lib/records"

import type { ReadyStatement } from "./api"
import {
  byWords,
  lineWords,
  outcomeWord,
  PAPER_MARK,
  sourceWords,
  stateWords,
} from "./words"

type Cell = string | number | null

/** A text that begins like a formula would run in a spreadsheet, so it gets a mark in front. */
const cellOf = (cell: Cell): string => {
  if (cell === null) return ""
  if (typeof cell === "number") return String(cell)
  const safe = /^[=+\-@\t\r]/.test(cell) ? `'${cell}` : cell
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}
const file = (rows: readonly (readonly Cell[])[]): string =>
  `${rows.map((row) => row.map(cellOf).join(",")).join("\r\n")}\r\n`

const newYork = new Intl.DateTimeFormat("sv-SE", {
  ...{ timeZone: "America/New_York", dateStyle: "short", timeStyle: "medium" },
})
const times = (ts: number | null): [Cell, Cell] =>
  ts === null ? [null, null] : [newYork.format(ts), new Date(ts).toISOString()]
const inDollars = (amount: number | null): Cell =>
  amount === null ? null : amount / DOLLAR
const priced = (price: number | null): Cell =>
  price === null ? null : price / PRICE_ONE

const accountOf = ({ money }: ReadyStatement): string =>
  money === "paper" ? PAPER_MARK : "Real money"

export const tradesCsv = (ready: ReadyStatement): string =>
  file([
    [
      ...["Account", "First bought (New York)", "First bought (UTC)"],
      ...["Ended (New York)", "Ended (UTC)", "Market", "Ticker", "Side"],
      ...["Contracts", "Average price in ($)", "Average price out ($)"],
      ...["Cost ($)", "Came back ($)", "Fees ($)", "Profit after fees ($)"],
      ...["Result", "Strategy", "Bot", "Placed by", "Orders"],
    ],
    ...ready.statement.trades.map((trade) => [
      accountOf(ready),
      ...times(trade.entryTs),
      ...times(trade.exitTs),
      ...[tickerName(trade.ticker), trade.ticker],
      trade.side === "both" ? "Both" : sideOn(trade.ticker, trade.side),
      trade.qty / CONTRACT,
      ...[priced(trade.price), priced(trade.exitPrice)],
      ...[inDollars(trade.paid), inDollars(trade.proceeds)],
      ...[inDollars(trade.fees), inDollars(trade.pnl)],
      outcomeWord(trade),
      trade.strategies.join("; "),
      ready.bots.find(({ id }) => id === trade.bot)?.name ?? trade.bot,
      byWords(trade.by),
      trade.orders.join("; "),
    ]),
  ])

const isPayment = (
  line: CashLine
): line is Exclude<CashLine, { kind: "trade" | "settlement" }> =>
  line.kind !== "trade" && line.kind !== "settlement"

/** Null for a statement without balances: it shows no amount of cash anywhere. */
export const cashCsv = (ready: ReadyStatement): string | null =>
  ready.statement.ledger &&
  file([
    [
      ...["Account", "Time (New York)", "Time (UTC)", "Entry", "About"],
      ...["State", "Amount ($)", "Fee ($)", "Change of the balance ($)"],
      ...["Balance after it ($)", "Source", "Id"],
    ],
    ...ready.statement.ledger.map((line) => [
      accountOf(ready),
      ...times(line.ts),
      ...lineWords(line),
      isPayment(line) ? stateWords(line) : "Completed",
      inDollars(isPayment(line) ? line.amount : Math.abs(line.cash)),
      ...[inDollars(line.fee), inDollars(line.cash), inDollars(line.balance)],
      isPayment(line)
        ? sourceWords(line, ready.money === "paper")
        : ready.money === "paper"
          ? "ktrader"
          : "Kalshi",
      line.kind === "trade" ? line.orderId : line.id,
    ]),
  ])
