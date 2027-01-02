/**
 * The statement in the blocks of a report, for the PDF and for the library: `statementOf` counted
 * it, `numbers.ts` has the words of its numbers, and `@ktrader/reports` lays it out. In this order:
 * the numbers that matter, the balance, how the trades did, profit over time and by group, what
 * is open, payments one by one, every trade, every fill, every line of the cash, and what each
 * number means.
 */
import type { Artifact, ArtifactBlock } from "@ktrader/capabilities/artifact"
import type { Chart, ChartPane } from "@ktrader/capabilities/chart"
import { METRICS } from "@ktrader/core/records/statement-performance"
import { DOLLAR } from "@ktrader/core/units"
import {
  cents,
  contracts,
  dollars,
  fullDate,
  percent,
  signedDollars,
  timeOfDay,
} from "@ktrader/ui/lib/format"

import { sideOn, tickerName } from "@/lib/records"

import type { ReadyStatement } from "./api"
import {
  balanceRows,
  type GroupTable,
  groupTables,
  type NumberRow,
  tradingRows,
} from "./numbers"
import {
  accountWords,
  confirmWords,
  isTransfer,
  lineWords,
  makerWords,
  momentOf,
  noonOf,
  outcomeWord,
  PAPER_MARK,
  periodWords,
  sideWords,
  sourceWords,
  STATEMENT_NAME,
  stateWords,
  transferWords,
} from "./words"

/** Its head, how it is read, and what stands in it. */
type Column<T> = readonly [
  label: string,
  kind: "words" | "number",
  text: (row: T) => string,
]

/** The column that counts on from line to line. */
const BALANCE = "Balance"

/** A block before it has its number. */
type Block = ArtifactBlock extends infer B
  ? B extends unknown
    ? Omit<B, "id">
    : never
  : never

const heading = (text: string, level: 1 | 2 = 1): Block => ({
  ...{ type: "heading", text, level },
})
const text = (said: string): Block => ({ type: "text", text: said })

const tickerOf = ({ ticker }: { ticker: string }): string => ticker

/** A chart has one point for the end of each day: a line has no pixels for more. */
const endOf = (day: string): number => noonOf(day) + 6 * 3_600_000

/** What the statement leaves out and why, in sentences. */
export function scopeLines({
  statement: { manual, balances, tellsManual, leftOut, unread },
  money,
  chosen,
}: ReadyStatement): string[] {
  if (money === "paper")
    return [
      "Nothing here was traded with money. The fills are simulated on Kalshi's real prices.",
      ...(chosen.length > 1
        ? [
            "Each bot has an account of its own. Many bots on paper make the same trade, so their sum counts it more than once.",
          ]
        : []),
    ]
  const markets = (count: number) =>
    `${count} ${count === 1 ? "market" : "markets"}`
  const hand = !tellsManual
    ? "Kalshi's lists did not say who placed every order, so all trades are counted."
    : manual
      ? "It counts trades by ktrader's bots and trades that no bot made, which are a group of their own."
      : `It counts trades by ktrader's bots.${leftOut.trades === 0 ? "" : ` Left out: ${markets(leftOut.trades)} that no bot traded.`}`
  return [
    hand,
    balances
      ? "The balance holds everything that happened in the account."
      : "It shows profit alone: deposits, withdrawals and balances are left out on purpose.",
    ...unread.map(
      ({ list, problem }) => `Not in this statement: ${list}. ${problem}.`
    ),
  ]
}

export interface ReportOptions {
  madeTs: number
  /** The newest lines of each list. Left out: all. */
  most?: number
}

export function statementReport(
  ready: ReadyStatement,
  { madeTs, most = Infinity }: ReportOptions
): Artifact {
  const { statement, money, tests, readTs } = ready
  const { cash, ledger, balances, performance, stats } = statement
  const isPaper = money === "paper"
  const source = isPaper
    ? "ktrader's record of the bots on paper"
    : "the records of the account at Kalshi"
  const origin = { source, readTs: null }

  const table = <T>(
    rows: readonly T[],
    empty: string,
    columns: readonly Column<T>[],
    /** For rows that are each about one market. */
    marketOf?: (row: T) => string | null
  ): Block => {
    const countsOn = columns.findIndex(([label]) => label === BALANCE)
    const shown = rows.slice(Math.max(0, rows.length - most))
    return rows.length === 0
      ? text(empty)
      : {
          ...{ type: "table", title: null, origin },
          left: Math.max(0, rows.length - most),
          columns: columns.map(([label, kind]) => ({
            ...{ label, isNumber: kind === "number" },
          })),
          rows: shown.map((row) => columns.map(([, , say]) => say(row))),
          ...(marketOf && {
            rowsOf: {
              markets: shown.map(marketOf),
              ...(countsOn !== -1 && { countsOn }),
            },
          }),
        }
  }
  const numbers = (rows: readonly NumberRow[], what: string): Block =>
    table(rows, "", [
      [what, "words", ([name]) => name],
      ["Amount", "number", ([, value]) => value],
      ...(rows.some(([, , note]) => note)
        ? [["", "words", ([, , note]) => note ?? ""] as Column<NumberRow>]
        : []),
    ])
  const chart = (
    title: string,
    pane: ChartPane,
    note: string | null
  ): Block => ({
    type: "chart",
    chart: {
      ...{ title, note, panes: [pane], ts: readTs },
      sources: [`From ${source}.`],
      money: [money],
    } satisfies Chart,
  })
  const ofGroup = ({ title, head, rows }: GroupTable): Block[] => [
    heading(title, 2),
    table(rows, "", [
      [head, "words", ({ label }) => label],
      ["Trades", "number", (one) => String(one.trades)],
      ["Won", "number", (one) => percent(one.wins / one.trades)],
      ["Contracts", "number", (one) => contracts(one.contracts)],
      ["Cost", "number", (one) => dollars(one.paid)],
      ["Fees", "number", (one) => dollars(one.fees)],
      ["Profit", "number", (one) => signedDollars(one.net)],
    ]),
  ]

  const { days } = statement
  const transfers = ledger?.filter(isTransfer) ?? []
  const byDay = new Map(
    (ledger ?? []).flatMap((line) =>
      line.balance === null
        ? []
        : [[fullDate(line.ts), { ts: line.ts, value: line.balance / DOLLAR }]]
    )
  )
  const groups = groupTables(ready)
  const figures = [
    { label: "Profit after fees", value: signedDollars(performance.net) },
    { label: "Trades", value: String(stats.settled) },
    {
      label: "Win rate",
      value: stats.winRate === null ? "None" : percent(stats.winRate, 1),
    },
    {
      label: "Win rate to break even",
      value:
        stats.neededWinRate === null ? "None" : percent(stats.neededWinRate, 1),
    },
    ...(cash
      ? [
          {
            label: "Balance at the end",
            value: cash.closing === null ? "Not known" : dollars(cash.closing),
          },
        ]
      : []),
  ]
  const blocks: Block[] = [
    heading("Summary"),
    text(scopeLines(ready).join(" ")),
    { ...{ type: "figures", title: null, origin }, items: figures },

    ...(cash
      ? [
          heading("Account balance"),
          text(
            `Payments in and out, apart from how the trades did. Profit in this statement is after fees. Here the fees have a line of their own. ${isPaper ? "" : "Trades here are all trades of the account. "}Cash moves when contracts are bought and again when they pay, so the trades here differ from the profit by what was open when the period began and ended.`
          ),
          numbers(
            balanceRows(cash, statement.period, isPaper),
            "Cash of the account"
          ),
          ...(cash.unexplainedBefore
            ? [
                text(
                  `The balance at the start holds ${signedDollars(cash.unexplainedBefore)} from before this period that no list of the account explains.`
                ),
              ]
            : []),
          ...(byDay.size > 1
            ? [
                chart(
                  "Balance at the end of each day",
                  {
                    ...{ unit: "dollars", title: "Cash", levels: [] },
                    series: [
                      {
                        ...{ label: "Balance", hue: "main", style: "steps" },
                        points: [...byDay.values()],
                      },
                    ],
                  },
                  "Payments in and out move this line too. It is no result of the trades."
                ),
              ]
            : []),
        ]
      : []),

    heading("Trading performance"),
    text("How the trades did, whatever the account held and whoever paid in."),
    numbers(tradingRows(ready), "All trades with a result"),
    ...(days.length > 1
      ? [
          chart(
            "Profit so far",
            {
              ...{ unit: "profit", title: "Profit after fees, added up" },
              levels: [],
              series: [
                {
                  ...{ label: "Profit", hue: "main", style: "steps" },
                  points: days.map(({ day, soFar, trades }) => ({
                    ...{ ts: endOf(day), value: soFar / DOLLAR, trades },
                  })),
                },
              ],
            },
            null
          ),
          chart(
            "Profit by day",
            {
              ...{ unit: "profit", title: "Profit after fees" },
              across: {
                ...{ kind: "names", title: "Day", ordered: true },
                names: days.map(({ day }) => fullDate(noonOf(day))),
              },
              levels: [],
              series: [
                {
                  ...{ label: "Profit", hue: "sign", style: "bars" },
                  values: days.map(({ net }) => net / DOLLAR),
                  trades: days.map(({ trades }) => trades),
                },
              ],
            },
            null
          ),
        ]
      : []),
    ...(tests
      ? [
          chart(
            "Live against the tests",
            {
              ...{ unit: "profit", title: "Profit after fees, added up" },
              levels: [],
              series: (["made", "promised"] as const).map((key) => ({
                label: key === "made" ? "Made" : "Promised by the tests",
                hue: key === "made" ? ("line-1" as const) : ("kalshi" as const),
                style: "steps" as const,
                points: tests.days.map((point) => ({
                  ts: endOf(point.day),
                  value: point[key] / DOLLAR,
                })),
              })),
            },
            "For the days and contracts of a strategy that had a test before the day."
          ),
        ]
      : []),

    heading("Profit by day and by group"),
    heading("By day", 2),
    table(days, "No trade with a result in this period.", [
      ["Day", "words", ({ day }) => fullDate(noonOf(day))],
      ["Trades", "number", (one) => String(one.trades)],
      ["Won", "number", (one) => String(one.wins)],
      ["Lost", "number", (one) => String(one.losses)],
      ["Cost", "number", (one) => dollars(one.paid)],
      ["Fees", "number", (one) => dollars(one.fees)],
      ["Profit", "number", (one) => signedDollars(one.net)],
      ["So far", "number", (one) => signedDollars(one.soFar)],
    ]),
    ...groups.flatMap(ofGroup),

    heading("Open at the end of the period"),
    table(
      statement.open,
      "Nothing was open.",
      [
        ["Bought", "words", ({ entryTs }) => momentOf(entryTs)],
        ["Market", "words", ({ ticker }) => tickerName(ticker)],
        ["Side", "words", ({ ticker, side }) => sideOn(ticker, side)],
        ["Contracts", "number", ({ qty }) => contracts(qty)],
        ["Cost", "number", (one) => dollars(one.cost)],
        [
          "Worth then",
          "number",
          ({ value }) => (value === null ? "Not known" : dollars(value)),
        ],
      ],
      tickerOf
    ),

    ...(ledger
      ? [
          heading("Payments in and out"),
          text("Only completed payments are in the balance."),
          table(transfers, "No payment in this period.", [
            ["Time", "words", ({ ts }) => momentOf(ts)],
            ["Payment", "words", (line) => transferWords(line)[0]],
            ["How", "words", (line) => transferWords(line)[1]],
            ["State", "words", stateWords],
            ["Amount", "number", ({ amount }) => dollars(amount)],
            ["Fee", "number", ({ fee }) => dollars(fee)],
            ["In the balance", "number", (line) => signedDollars(line.cash)],
            ["From", "words", (line) => sourceWords(line, isPaper)],
          ]),
        ]
      : []),

    heading("Trades"),
    text(
      "One line for each market, with all orders there together. A trade belongs to the day of its last fill, and its profit is after fees. The file for a spreadsheet has the order ids in full."
    ),
    table(
      statement.trades,
      "No trade in this period.",
      [
        [
          "Bought, ended",
          "words",
          ({ entryTs, exitTs }) =>
            exitTs === null
              ? `${momentOf(entryTs)}, still open`
              : `${momentOf(entryTs)} to ${fullDate(entryTs) === fullDate(exitTs) ? timeOfDay(exitTs) : momentOf(exitTs)}`,
        ],
        ["Market", "words", ({ ticker }) => tickerName(ticker)],
        ["Side", "words", sideWords],
        ["Contracts", "number", (one) => contracts(one.qty)],
        ["In", "number", (one) => cents(one.price, 1)],
        [
          "Out",
          "number",
          ({ exitPrice }) => (exitPrice === null ? "" : cents(exitPrice, 1)),
        ],
        ["Cost", "number", (one) => dollars(one.paid)],
        [
          "Came back",
          "number",
          ({ proceeds }) => (proceeds === null ? "" : dollars(proceeds)),
        ],
        ["Fees", "number", (one) => dollars(one.fees)],
        [
          "Profit",
          "number",
          ({ pnl }) => (pnl === null ? "" : signedDollars(pnl)),
        ],
        ["Result", "words", outcomeWord],
        ["Made by", "words", (trade) => makerWords(trade, ready.bots)],
      ],
      tickerOf
    ),

    heading("Trade confirmations"),
    text(
      `One line for each fill, as ${isPaper ? "ktrader booked" : "Kalshi reports"} it. The amount is what the fill did to the cash, with the fee taken off.`
    ),
    table(
      statement.confirms,
      "No fill in this period.",
      [
        ["Time", "words", ({ ts }) => momentOf(ts)],
        ["Market", "words", ({ ticker }) => tickerName(ticker)],
        ["Trade", "words", confirmWords],
        ["Price", "number", (one) => cents(one.price, 1)],
        ["Fee", "number", (one) => dollars(one.fee)],
        ["Amount", "number", (one) => signedDollars(one.cash)],
        ["How", "words", ({ maker }) => (maker ? "Maker" : "Taker")],
        ["Order", "words", ({ orderId }) => orderId.slice(0, 8)],
      ],
      tickerOf
    ),

    ...(ledger
      ? [
          heading("Cash activity"),
          text("Every line that moved cash, with the balance after it."),
          table(
            ledger,
            "No line in this period.",
            [
              ["Time", "words", ({ ts }) => momentOf(ts)],
              ["Entry", "words", (line) => lineWords(line)[0]],
              ["About", "words", (line) => lineWords(line)[1]],
              ["Fee", "number", (line) => dollars(line.fee)],
              ["Amount", "number", (line) => signedDollars(line.cash)],
              [
                BALANCE,
                "number",
                ({ balance }) => (balance === null ? "" : dollars(balance)),
              ],
            ],
            (line) => (isTransfer(line) ? null : line.ticker)
          ),
        ]
      : []),

    heading("What the numbers mean"),
    table(METRICS, "", [
      ["Number", "words", ([name]) => name],
      ["Meaning", "words", ([, meaning]) => meaning],
    ]),
    {
      ...{ type: "note", tone: "plain" },
      text: isPaper
        ? "Prepared by ktrader from its own record of simulated trades. No money was at risk, and results on paper can differ from results with money. Times are New York time. It is no document of Kalshi and no tax form."
        : `Prepared by ktrader from Kalshi's records of the account. Times are New York time.${balances ? "" : " Amounts of cash are left out on purpose."} It is no document of Kalshi and no tax form. Kalshi's own documents are the record for taxes.`,
    },
  ]
  return {
    ...{ title: `${STATEMENT_NAME}, ${periodWords(statement.period)}` },
    ...{ kind: "statement", madeTs },
    ...{ period: periodWords(statement.period), account: accountWords(ready) },
    cover: true,
    ...(isPaper && { mark: PAPER_MARK }),
    blocks: blocks.map((block, at) => ({ ...block, id: `b${at + 1}` })),
  }
}
