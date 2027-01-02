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

/** Its head, how it is read, and what stands in it. */
type Column<T> = readonly [
  label: string,
  kind: "words" | "number",
  text: (row: T) => string,
]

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
    rows: readonly T[],
    empty: string,
    columns: readonly Column<T>[]
  ): Block =>
    rows.length === 0
      ? text(empty)
      : {
          ...{ type: "table", title: null, left: 0, origin },
          columns: columns.map(([label, kind]) => ({
            ...{ label, isNumber: kind === "number" },
          })),
          rows: rows.map((row) => columns.map(([, , say]) => say(row))),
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
    table(statement.days, "No trade with a result in this period.", [
      ["Day", "words", ({ day }) => fullDate(noonOf(day))],
      ["Trades", "number", (one) => String(one.trades)],
      ["Won", "number", (one) => String(one.wins)],
      ["Lost", "number", (one) => String(one.losses)],
      ["Paid", "number", (one) => dollars(one.paid)],
      ["Fees", "number", (one) => dollars(one.fees)],
      ["Profit", "number", (one) => signedDollars(one.net)],
      ["So far", "number", (one) => signedDollars(one.soFar)],
    ]),
    heading("Profit by kind of contract"),
    table(statement.series, "No trade with a result in this period.", [
      ["Series at Kalshi", "words", ({ series }) => series],
      ["Trades", "number", (one) => String(one.trades)],
      ["Won", "number", (one) => String(one.wins)],
      ["Lost", "number", (one) => String(one.losses)],
      ["Paid", "number", (one) => dollars(one.paid)],
      ["Fees", "number", (one) => dollars(one.fees)],
      ["Profit", "number", (one) => signedDollars(one.net)],
    ]),
    heading("Trades"),
    text(
      "One line for each market, with all of its orders together. A trade belongs to the day of its last fill."
    ),
    table(statement.trades, "No trade in this period.", [
      ["Last fill", "words", ({ ts }) => moment(ts)],
      ["Market", "words", ({ ticker }) => tickerName(ticker)],
      ["Side", "words", sideWords],
      ["Contracts", "number", (one) => contracts(one.qty)],
      ["Price", "number", (one) => cents(one.price, 1)],
      ["Paid", "number", (one) => dollars(one.paid)],
      ["Fees", "number", (one) => dollars(one.fees)],
      ["Ended", "words", outcomeWord],
      [
        "Profit",
        "number",
        ({ pnl }) => (pnl === null ? "" : signedDollars(pnl)),
      ],
    ]),
    heading("Trade confirmations"),
    text(
      "One line for each fill, as Kalshi reports it. The amount is what the fill did to the cash, with the fee taken off."
    ),
    table(statement.confirms, "No fill in this period.", [
      ["Time", "words", ({ ts }) => moment(ts)],
      ["Market", "words", ({ ticker }) => tickerName(ticker)],
      ["Trade", "words", confirmWords],
      ["Price", "number", (one) => cents(one.price, 1)],
      ["Fee", "number", (one) => dollars(one.fee)],
      ["Amount", "number", (one) => signedDollars(one.cash)],
      ["How", "words", ({ maker }) => (maker ? "Maker" : "Taker")],
      ["Placed", "words", ({ by }) => byWords(by)],
      ["Order", "words", ({ orderId }) => orderId.slice(0, 8)],
    ]),
    ...(ledger
      ? [
          heading("Cash activity"),
          text(
            "Every line that moved cash, trades placed by hand too, with the balance after it."
          ),
          table(ledger, "No line in this period.", [
            ["Time", "words", ({ ts }) => moment(ts)],
            ["Entry", "words", (line) => lineWords(line)[0]],
            ["About", "words", (line) => lineWords(line)[1]],
            ["Fee", "number", (line) => dollars(line.fee)],
            ["Amount", "number", (line) => signedDollars(line.cash)],
            [
              "Balance",
              "number",
              ({ balance }) => (balance === null ? "" : dollars(balance)),
            ],
          ]),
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
