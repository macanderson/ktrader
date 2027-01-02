/**
 * The statement as a PDF, laid out like a broker's: who and when, the summary, profit by
 * day and by kind of contract, every trade, every confirmation, and the cash when the
 * statement shows it. It draws what `statementOf` counted and counts nothing itself.
 *
 * `pdf-lib` with the fonts that every reader has, so nothing is loaded. Those fonts know
 * Western letters alone: `safe` swaps the few other signs that the formats use.
 *
 * Map: the sheet and its colours, `Sheet` (text, pairs, tables, page breaks), the
 * sections, `statementPdf`.
 */
import { PULSE_KEYS } from "@ktrader/core/records/pulse"
import type { Statement } from "@ktrader/core/records/statement"
import {
  cents,
  contracts,
  dollars,
  fullDate,
  signedDollars,
  timeOfDay,
} from "@ktrader/ui/lib/format"
import { PDFDocument, rgb, StandardFonts } from "pdf-lib"
import type { PDFFont, PDFPage } from "pdf-lib"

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

import { PULSE_WORDS } from "@/lib/pulse-words"

/** US Letter, in points. */
const WIDTH = 612
const HEIGHT = 792
const MARGIN = 44
const INNER = WIDTH - 2 * MARGIN
const FOOT = 40

const INK = rgb(0.09, 0.1, 0.12)
const SOFT = rgb(0.38, 0.41, 0.45)
const RULE = rgb(0.84, 0.86, 0.88)
const BAND = rgb(0.955, 0.96, 0.967)

/** The signs of the formats that the fonts lack, and the nearest that they have. */
const SWAPS: Readonly<Record<string, string>> = {
  "\u2212": "-",
  "\u202f": " ",
  "\u00a0": " ",
  "\u2009": " ",
  "\u2013": "-",
  "\u2014": "-",
  "\u2192": "to",
}

export const safe = (text: string): string =>
  text.replace(/[^\x20-\x7e\u00a1-\u00ff]/g, (sign) => SWAPS[sign] ?? "?")

interface Column<T> {
  title: string
  /** A share of the width. All of a table add up to 1. */
  width: number
  align?: "right"
  text(row: T): string
}

class Sheet {
  private page!: PDFPage
  private y = 0

  constructor(
    private readonly pdf: PDFDocument,
    private readonly regular: PDFFont,
    private readonly bold: PDFFont
  ) {
    this.turn()
  }

  private turn(): void {
    this.page = this.pdf.addPage([WIDTH, HEIGHT])
    this.y = HEIGHT - MARGIN
  }

  /** Begins a new page when less than this is left. */
  private need(height: number): void {
    if (this.y - height < FOOT + 12) this.turn()
  }

  space(height: number): void {
    this.y -= height
  }

  private write(
    text: string,
    x: number,
    { size = 9, bold = false, color = INK, right = false } = {}
  ): void {
    const font = bold ? this.bold : this.regular
    const words = safe(text)
    const at = right ? x - font.widthOfTextAtSize(words, size) : x
    this.page.drawText(words, { x: at, y: this.y, size, font, color })
  }

  private rule(color = RULE): void {
    this.page.drawLine({
      start: { x: MARGIN, y: this.y },
      end: { x: WIDTH - MARGIN, y: this.y },
      thickness: 0.6,
      color,
    })
  }

  title(left: string, right: string, lines: readonly string[]): void {
    this.y -= 14
    this.write(left, MARGIN, { size: 20, bold: true })
    this.write(right, WIDTH - MARGIN, { size: 13, bold: true, right: true })
    this.y -= 12
    this.rule(INK)
    for (const line of lines) {
      this.y -= 14
      this.write(line, MARGIN, { size: 9.5, color: SOFT })
    }
    this.y -= 8
  }

  heading(text: string): void {
    this.need(70)
    this.y -= 22
    this.write(text, MARGIN, { size: 11.5, bold: true })
    this.y -= 6
    this.rule()
  }

  note(text: string): void {
    const size = 8
    let line = ""
    const lines: string[] = []
    for (const word of safe(text).split(" ")) {
      const longer = line === "" ? word : `${line} ${word}`
      if (this.regular.widthOfTextAtSize(longer, size) > INNER) {
        lines.push(line)
        line = word
      } else line = longer
    }
    for (const one of [...lines, line]) {
      this.need(11)
      this.y -= 11
      this.write(one, MARGIN, { size, color: SOFT })
    }
  }

  /** Names and values in two columns, the way the top of a statement lists an account. */
  pairs(rows: readonly (readonly [string, string, string?])[]): void {
    const half = Math.ceil(rows.length / 2)
    const column = INNER / 2
    this.need(half * 15 + 6)
    const top = this.y
    rows.forEach(([name, value, more], at) => {
      const left = MARGIN + (at < half ? 0 : column + 12)
      const right = left + column - 12
      this.y = top - 15 * ((at < half ? at : at - half) + 1)
      this.write(name, left, { color: SOFT })
      this.write(value, right, { bold: true, right: true })
      if (more) {
        const width = this.bold.widthOfTextAtSize(safe(value), 9)
        this.write(more, right - width - 6, {
          size: 7.5,
          color: SOFT,
          right: true,
        })
      }
    })
    this.y = top - 15 * half - 4
  }

  table<T>(
    columns: readonly Column<T>[],
    rows: readonly T[],
    empty: string
  ): void {
    const size = 7.5
    const line = 12.5
    const edges = columns.reduce<number[]>(
      (all, { width }) => [...all, (all.at(-1) ?? MARGIN) + width * INNER],
      []
    )
    const head = (): void => {
      this.need(line * 3)
      this.y -= 13
      this.page.drawRectangle({
        ...{ x: MARGIN, y: this.y - 3.5, width: INNER, height: line },
        color: BAND,
      })
      columns.forEach(({ title, align }, at) => {
        const right = (edges[at] ?? 0) - 4
        const left = (edges[at - 1] ?? MARGIN) + 4
        this.write(title, align ? right : left, {
          ...{ size, bold: true, color: SOFT },
          right: Boolean(align),
        })
      })
    }
    head()
    if (rows.length === 0) {
      this.y -= line
      this.write(empty, MARGIN + 4, { size, color: SOFT })
      return
    }
    for (const row of rows) {
      if (this.y - line < FOOT + 12) {
        this.turn()
        head()
      }
      this.y -= line
      columns.forEach((column, at) => {
        const right = (edges[at] ?? 0) - 4
        const left = (edges[at - 1] ?? MARGIN) + 4
        const room = right - left
        let text = safe(column.text(row))
        while (
          text.length > 1 &&
          this.regular.widthOfTextAtSize(text, size) > room
        )
          text = `${text.slice(0, -2).trimEnd()}.`
        this.write(text, column.align ? right : left, {
          ...{ size, right: Boolean(column.align) },
        })
      })
    }
  }

  /** The line at the foot of every page, once all of them are there. */
  foot(left: string): void {
    const pages = this.pdf.getPages()
    pages.forEach((page, at) => {
      this.page = page
      this.y = FOOT
      this.rule()
      this.y = FOOT - 12
      this.write(left, MARGIN, { size: 7.5, color: SOFT })
      this.write(`Page ${at + 1} of ${pages.length}`, WIDTH - MARGIN, {
        ...{ size: 7.5, color: SOFT, right: true },
      })
    })
  }
}

const money = (amount: number | null): string =>
  amount === null ? "None" : dollars(amount)

const signedMoney = (amount: number | null | undefined): string =>
  amount === null || amount === undefined ? "None" : signedDollars(amount)

const moment = (ts: number): string => `${fullDate(ts)} ${timeOfDay(ts)}`

function summaryRows(
  { stats, pulse, fall }: Statement,
  against: string | null
): [string, string, string?][] {
  const factor = stats.profitFactor
  const compared = PULSE_KEYS.map((key): [string, string, string?] => {
    const { value, change } = pulse.metrics[key]
    const { label, say, change: sayChange } = PULSE_WORDS[key]
    return [
      label,
      value === null ? "None" : say(value),
      against === null || change === null
        ? undefined
        : `${sayChange(change)} ${against}`,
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

/** The statement as the bytes of a PDF. `madeTs` is when somebody asked for it. */
export async function statementPdf(
  statement: Statement,
  madeTs: number
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create()
  const period = periodWords(statement.period)
  pdf.setTitle(`ktrader statement, ${safe(period)}`)
  pdf.setCreator("ktrader")
  pdf.setProducer("ktrader")
  pdf.setCreationDate(new Date(madeTs))
  const sheet = new Sheet(
    pdf,
    await pdf.embedFont(StandardFonts.Helvetica),
    await pdf.embedFont(StandardFonts.HelveticaBold)
  )
  const { pulse, cash, ledger, balances } = statement

  sheet.title("ktrader", "Account statement", [
    `Account at Kalshi  ·  ${period}`,
    `Made ${moment(madeTs)} New York time`,
    ...scopeLines(statement),
  ])

  const before = pulse.before
  sheet.heading("Summary")
  sheet.pairs(summaryRows(statement, before && "on the period before"))
  if (before)
    sheet.note(
      `The period before is ${periodWords(before)}: the same number of days, right before this one.`
    )

  if (cash) {
    sheet.heading("Cash")
    sheet.pairs([
      ["Balance at the start", money(cash.opening)],
      ["Deposits", dollars(cash.deposits)],
      ["Fees taken off deposits", dollars(cash.depositFees)],
      ["Withdrawals", dollars(cash.withdrawals)],
      ["Credits", dollars(cash.credits)],
      ["Trades and markets that paid", signedDollars(cash.trading)],
      ["Fees, in the line above", dollars(cash.fees)],
      ["Balance at the end", money(cash.closing)],
    ])
    if (cash.unexplained !== null && Math.abs(cash.unexplained) >= 10_000)
      sheet.note(
        `Kalshi's lists do not explain ${dollars(Math.abs(cash.unexplained))} of today's cash. It is in every balance here from the first day on.`
      )
  }

  sheet.heading("Profit by day")
  sheet.table(
    [
      { title: "Day", width: 0.22, text: ({ day }) => fullDate(noonOf(day)) },
      {
        title: "Trades",
        width: 0.1,
        align: "right",
        text: (d) => String(d.trades),
      },
      { title: "Won", width: 0.1, align: "right", text: (d) => String(d.wins) },
      {
        title: "Lost",
        width: 0.1,
        align: "right",
        text: (d) => String(d.losses),
      },
      {
        title: "Paid",
        width: 0.14,
        align: "right",
        text: (d) => dollars(d.paid),
      },
      {
        title: "Fees",
        width: 0.1,
        align: "right",
        text: (d) => dollars(d.fees),
      },
      {
        title: "Profit",
        width: 0.12,
        align: "right",
        text: (d) => signedDollars(d.net),
      },
      {
        title: "So far",
        width: 0.12,
        align: "right",
        text: (d) => signedDollars(d.soFar),
      },
    ],
    statement.days,
    "No trade with a result in this period."
  )

  sheet.heading("Profit by kind of contract")
  sheet.table(
    [
      { title: "Series at Kalshi", width: 0.3, text: ({ series }) => series },
      {
        title: "Trades",
        width: 0.1,
        align: "right",
        text: (g) => String(g.trades),
      },
      { title: "Won", width: 0.1, align: "right", text: (g) => String(g.wins) },
      {
        title: "Lost",
        width: 0.1,
        align: "right",
        text: (g) => String(g.losses),
      },
      {
        title: "Paid",
        width: 0.14,
        align: "right",
        text: (g) => dollars(g.paid),
      },
      {
        title: "Fees",
        width: 0.12,
        align: "right",
        text: (g) => dollars(g.fees),
      },
      {
        title: "Profit",
        width: 0.14,
        align: "right",
        text: (g) => signedDollars(g.net),
      },
    ],
    statement.series,
    "No trade with a result in this period."
  )

  sheet.heading("Trades")
  sheet.note(
    "One line for each market, with all of its orders together. A trade belongs to the day of its last fill."
  )
  sheet.table(
    [
      { title: "Last fill", width: 0.17, text: ({ ts }) => moment(ts) },
      {
        title: "Market",
        width: 0.25,
        text: ({ ticker }) => tickerName(ticker),
      },
      { title: "Side", width: 0.07, text: sideWords },
      {
        title: "Contracts",
        width: 0.09,
        align: "right",
        text: (t) => contracts(t.qty),
      },
      {
        title: "Price",
        width: 0.07,
        align: "right",
        text: (t) => cents(t.price, 1),
      },
      {
        title: "Paid",
        width: 0.09,
        align: "right",
        text: (t) => dollars(t.paid),
      },
      {
        title: "Fees",
        width: 0.07,
        align: "right",
        text: (t) => dollars(t.fees),
      },
      { title: "Ended", width: 0.08, text: outcomeWord },
      {
        ...{ title: "Profit", width: 0.11, align: "right" },
        text: ({ pnl }) => (pnl === null ? "" : signedDollars(pnl)),
      },
    ],
    statement.trades,
    "No trade in this period."
  )

  sheet.heading("Trade confirmations")
  sheet.note(
    "One line for each fill, as Kalshi reports it. The amount is what the fill did to the cash, with the fee taken off."
  )
  sheet.table(
    [
      { title: "Time", width: 0.16, text: ({ ts }) => moment(ts) },
      {
        title: "Market",
        width: 0.22,
        text: ({ ticker }) => tickerName(ticker),
      },
      { title: "Trade", width: 0.14, text: confirmWords },
      {
        title: "Price",
        width: 0.07,
        align: "right",
        text: (c) => cents(c.price, 1),
      },
      {
        title: "Fee",
        width: 0.07,
        align: "right",
        text: (c) => dollars(c.fee),
      },
      {
        title: "Amount",
        width: 0.1,
        align: "right",
        text: (c) => signedDollars(c.cash),
      },
      {
        title: "How",
        width: 0.07,
        text: ({ maker }) => (maker ? "Maker" : "Taker"),
      },
      { title: "Placed", width: 0.07, text: ({ by }) => byWords(by) },
      {
        title: "Order",
        width: 0.1,
        text: ({ orderId }) => orderId.slice(0, 8),
      },
    ],
    statement.confirms,
    "No fill in this period."
  )

  if (ledger) {
    sheet.heading("Cash activity")
    sheet.note(
      "Every line that moved cash, trades placed by hand too, with the balance after it."
    )
    sheet.table(
      [
        { title: "Time", width: 0.17, text: ({ ts }) => moment(ts) },
        { title: "Entry", width: 0.22, text: (line) => lineWords(line)[0] },
        { title: "About", width: 0.27, text: (line) => lineWords(line)[1] },
        {
          title: "Fee",
          width: 0.08,
          align: "right",
          text: (l) => dollars(l.fee),
        },
        {
          title: "Amount",
          width: 0.12,
          align: "right",
          text: (l) => signedDollars(l.cash),
        },
        {
          ...{ title: "Balance", width: 0.14, align: "right" },
          text: ({ balance }) => (balance === null ? "" : dollars(balance)),
        },
      ],
      ledger,
      "No line in this period."
    )
  }

  sheet.space(18)
  sheet.note(
    `Worked out by ktrader from the records of the account at Kalshi. Times are New York time. ${balances ? "" : "Amounts of cash are left out of this statement on purpose. "}Kalshi's own documents are the record for taxes.`
  )
  sheet.foot(`ktrader  ·  ${period}`)
  return pdf.save()
}
