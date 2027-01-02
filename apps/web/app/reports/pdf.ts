/**
 * The statement as a PDF: who and when, the summary, profit by day and by kind of contract,
 * every trade, every confirmation, and the cash when the statement shows it. It is a report like
 * those of the library: `statementReport` puts what `statementOf` counted into its blocks and
 * counts nothing itself, and `@ktrader/reports` lays them out on paper.
 */
import type { Artifact, ArtifactBlock } from "@ktrader/capabilities/artifact"
import { PULSE_KEYS } from "@ktrader/core/records/pulse"
import type { Statement } from "@ktrader/core/records/statement"
import { paperOf } from "@ktrader/reports/paper/document"
import { pdfOf } from "@ktrader/reports/paper/pdf"
import {
  cents,
  contracts,
  dollars,
  fullDate,
  signedDollars,
  timeOfDay,
} from "@ktrader/ui/lib/format"

import { PULSE_WORDS } from "@/lib/pulse-words"
import { tickerName } from "@/lib/records"

import {
  byWords,
  confirmWords,
  lineWords,
  noonOf,
  outcomeWord,
  periodWords,
  sideWords,
} from "./words"

/** What the records of the account are called in the line below each table. */
const KALSHI = "the records of the account at Kalshi"

interface Column<T> {
  label: string
  isNumber?: boolean
  text(row: T): string
}
const words = <T>(label: string, text: (row: T) => string): Column<T> => ({
  ...{ label, text },
})
const number = <T>(label: string, text: (row: T) => string): Column<T> => ({
  ...{ label, text, isNumber: true },
})

const money = (amount: number | null): string =>
  amount === null ? "None" : dollars(amount)

const signedMoney = (amount: number | null | undefined): string =>
  amount === null || amount === undefined ? "None" : signedDollars(amount)

const moment = (ts: number): string => `${fullDate(ts)} ${timeOfDay(ts)}`

function summaryRows(
  { stats, pulse, fall }: Statement,
  hasBefore: boolean
): [string, string, string?][] {
  const factor = stats.profitFactor
  const compared = PULSE_KEYS.map((key): [string, string, string?] => {
    const { value, change } = pulse.metrics[key]
    const { label, say, change: sayChange } = PULSE_WORDS[key]
    return [
      label,
      value === null ? "None" : say(value),
      !hasBefore || change === null ? undefined : sayChange(change),
    ]
  })
  return [
    ...compared,
    ["Won and lost", `${stats.wins} won, ${stats.losses} lost`],
    ["Still open", String(stats.waiting)],
    ["Paid for contracts", dollars(stats.paid)],
    ["Average win", money(stats.averageWin)],
    ["Average loss", money(stats.averageLoss)],
    [
      "Won for each dollar lost",
      factor === null
        ? "None"
        : factor === "endless"
          ? "Nothing lost"
          : `$${factor.toFixed(2)}`,
    ],
    ["Best trade", signedMoney(stats.best?.pnl)],
    ["Worst trade", signedMoney(stats.worst?.pnl)],
    [
      "Largest fall, trade by trade",
      fall === null ? "Never fell" : dollars(fall.amount),
    ],
  ]
}

/** What the statement leaves out and why, in sentences. */
function scopeLines({
  manual,
  balances,
  tellsManual,
  leftOut,
}: Statement): string[] {
  const hand = !tellsManual
    ? "Kalshi's lists did not say who placed every order, so all trades are counted."
    : manual
      ? "Trades by ktrader's bots and trades placed by hand."
      : `Trades by ktrader's bots. Left out: ${leftOut.trades} ${leftOut.trades === 1 ? "market" : "markets"} traded by hand (${leftOut.confirms} ${leftOut.confirms === 1 ? "confirmation" : "confirmations"}).`
  return [
    hand,
    balances
      ? "With deposits, withdrawals, credits and balances."
      : "Profit only: without deposits, withdrawals and balances.",
  ]
}

/** A block before it has its number. */
type Block = ArtifactBlock extends infer B
  ? B extends unknown
    ? Omit<B, "id">
    : never
  : never

const heading = (text: string): Block => ({ type: "heading", text, level: 1 })
const text = (said: string): Block => ({ type: "text", text: said })

/** The statement in the blocks of a report. */
export function statementReport(
  statement: Statement,
  madeTs: number
): Artifact {
  const { pulse, cash, ledger, balances } = statement
  const period = periodWords(statement.period)
  const origin = { source: KALSHI, readTs: null }
  const figures = (
    rows: readonly (readonly [string, string, string?])[]
  ): Block => ({
    ...{ type: "table", title: null, left: 0, origin },
    columns: [
      { label: "", isNumber: false },
      { label: "Amount", isNumber: true },
      ...(rows.some((row) => row[2] !== undefined)
        ? [{ label: "Against the period before", isNumber: true }]
        : []),
    ],
    rows: rows.map(([name, value, more]) =>
      rows.some((row) => row[2] !== undefined)
        ? [name, value, more ?? ""]
        : [name, value]
    ),
  })
  const table = <T>(
    columns: readonly Column<T>[],
    rows: readonly T[],
    empty: string
  ): Block =>
    rows.length === 0
      ? text(empty)
      : {
          ...{ type: "table", title: null, left: 0, origin },
          columns: columns.map(({ label, isNumber = false }) => ({
            ...{ label, isNumber },
          })),
          rows: rows.map((row) => columns.map((column) => column.text(row))),
        }

  const before = pulse.before
  const blocks: Block[] = [
    text(scopeLines(statement).join(" ")),
    heading("Summary"),
    figures(summaryRows(statement, before !== null)),
    ...(before
      ? [
          text(
            `The period before is ${periodWords(before)}: the same number of days, right before this one.`
          ),
        ]
      : []),
    ...(cash
      ? [
          heading("Cash"),
          figures([
            ["Balance at the start", money(cash.opening)],
            ["Deposits", dollars(cash.deposits)],
            ["Fees taken off deposits", dollars(cash.depositFees)],
            ["Withdrawals", dollars(cash.withdrawals)],
            ["Credits", dollars(cash.credits)],
            ["Trades and markets that paid", signedDollars(cash.trading)],
            ["Fees, in the line above", dollars(cash.fees)],
            ["Balance at the end", money(cash.closing)],
          ]),
          ...(cash.unexplained !== null && Math.abs(cash.unexplained) >= 10_000
            ? [
                text(
                  `Kalshi's lists do not explain ${dollars(Math.abs(cash.unexplained))} of today's cash. It is in every balance here from the first day on.`
                ),
              ]
            : []),
        ]
      : []),
    heading("Profit by day"),
    table(
      [
        words("Day", ({ day }) => fullDate(noonOf(day))),
        number("Trades", (one) => String(one.trades)),
        number("Won", (one) => String(one.wins)),
        number("Lost", (one) => String(one.losses)),
        number("Paid", (one) => dollars(one.paid)),
        number("Fees", (one) => dollars(one.fees)),
        number("Profit", (one) => signedDollars(one.net)),
        number("So far", (one) => signedDollars(one.soFar)),
      ],
      statement.days,
      "No trade with a result in this period."
    ),
    heading("Profit by kind of contract"),
    table(
      [
        words("Series at Kalshi", ({ series }) => series),
        number("Trades", (one) => String(one.trades)),
        number("Won", (one) => String(one.wins)),
        number("Lost", (one) => String(one.losses)),
        number("Paid", (one) => dollars(one.paid)),
        number("Fees", (one) => dollars(one.fees)),
        number("Profit", (one) => signedDollars(one.net)),
      ],
      statement.series,
      "No trade with a result in this period."
    ),
    heading("Trades"),
    text(
      "One line for each market, with all of its orders together. A trade belongs to the day of its last fill."
    ),
    table(
      [
        words("Last fill", ({ ts }) => moment(ts)),
        words("Market", ({ ticker }) => tickerName(ticker)),
        words("Side", sideWords),
        number("Contracts", (one) => contracts(one.qty)),
        number("Price", (one) => cents(one.price, 1)),
        number("Paid", (one) => dollars(one.paid)),
        number("Fees", (one) => dollars(one.fees)),
        words("Ended", outcomeWord),
        number("Profit", ({ pnl }) => (pnl === null ? "" : signedDollars(pnl))),
      ],
      statement.trades,
      "No trade in this period."
    ),
    heading("Trade confirmations"),
    text(
      "One line for each fill, as Kalshi reports it. The amount is what the fill did to the cash, with the fee taken off."
    ),
    table(
      [
        words("Time", ({ ts }) => moment(ts)),
        words("Market", ({ ticker }) => tickerName(ticker)),
        words("Trade", confirmWords),
        number("Price", (one) => cents(one.price, 1)),
        number("Fee", (one) => dollars(one.fee)),
        number("Amount", (one) => signedDollars(one.cash)),
        words("How", ({ maker }) => (maker ? "Maker" : "Taker")),
        words("Placed", ({ by }) => byWords(by)),
        words("Order", ({ orderId }) => orderId.slice(0, 8)),
      ],
      statement.confirms,
      "No fill in this period."
    ),
    ...(ledger
      ? [
          heading("Cash activity"),
          text(
            "Every line that moved cash, trades placed by hand too, with the balance after it."
          ),
          table(
            [
              words("Time", ({ ts }) => moment(ts)),
              words("Entry", (line) => lineWords(line)[0]),
              words("About", (line) => lineWords(line)[1]),
              number("Fee", (line) => dollars(line.fee)),
              number("Amount", (line) => signedDollars(line.cash)),
              number("Balance", ({ balance }) =>
                balance === null ? "" : dollars(balance)
              ),
            ],
            ledger,
            "No line in this period."
          ),
        ]
      : []),
    {
      ...{ type: "note", tone: "plain" },
      text: `Worked out by ktrader from the records of the account at Kalshi. Times are New York time. ${balances ? "" : "Amounts of cash are left out of this statement on purpose. "}Kalshi's own documents are the record for taxes.`,
    },
  ]
  return {
    ...{ title: `ktrader statement, ${period}`, kind: "statement", madeTs },
    ...{ period: null, account: "Account at Kalshi", cover: null },
    blocks: blocks.map((block, at) => ({ ...block, id: `b${at + 1}` })),
  }
}

/** The statement as the bytes of a PDF. `madeTs` is when somebody asked for it. */
export const statementPdf = (
  statement: Statement,
  madeTs: number
): Promise<Uint8Array> => pdfOf(paperOf(statementReport(statement, madeTs)))
