/**
 * The numbers of a statement as words, the same on the Reports page and in the PDF: what the
 * account had and what moved it, how the trades did, and the groups. It counts nothing.
 * Safe in the browser.
 */
import type { PulsePeriod } from "@ktrader/core/records/pulse"
import type { StatementCash } from "@ktrader/core/records/statement"
import {
  ENOUGH_DAYS,
  type Grouping,
  METRICS,
  type TradeCount,
} from "@ktrader/core/records/statement-performance"
import type { Micros } from "@ktrader/core/units"
import {
  contracts,
  decimal,
  dollars,
  fullDate,
  percent,
  signedDollars,
  signedEachDollars,
  spokenDuration,
} from "@ktrader/ui/lib/format"

import type { ReadyStatement } from "./api"
import { momentOf, noonOf } from "./words"

const DAY_MS = 86_400_000

const none = "None"
const money = (amount: Micros | null): string =>
  amount === null ? none : dollars(amount)
const signed = (amount: Micros | null | undefined): string =>
  amount === null || amount === undefined ? none : signedDollars(amount)
const share = (value: number | null): string =>
  value === null ? none : percent(value, 1)

/** "3 days 4 hours", "12 minutes": how long something took, to the larger two units. */
export function timeWords(ms: number): string {
  const days = Math.floor(ms / DAY_MS)
  if (days === 0) return spokenDuration(Math.round(ms / 60_000) * 60_000 || ms)
  const hours = Math.round((ms % DAY_MS) / 3_600_000)
  return `${days} ${days === 1 ? "day" : "days"}${hours === 0 ? "" : ` ${hours} ${hours === 1 ? "hour" : "hours"}`}`
}

/** A name, its value, and what has to be said about it. */
export type NumberRow = readonly [name: string, value: string, note?: string]

/** The lines of a statement that `METRICS` explains under another name. */
const EXPLAINED_AS: Record<string, string> = {
  "Trades with a result": "Trade",
  "Average win": "Average and median win, average and median loss",
  "Average loss": "Average and median win, average and median loss",
  "Expectancy of a trade": "Expectancy",
  "Expectancy of a contract": "Expectancy",
}
/** What a number of a statement means. Undefined for one whose name says it. */
export const meaningOf = (name: string): string | undefined =>
  METRICS.find(([known]) => known === (EXPLAINED_AS[name] ?? name))?.[1]

/** The balance from the start of the period to its end: the lines add up to the last one. */
export function balanceRows(
  cash: StatementCash,
  { from, to }: PulsePeriod,
  isPaper: boolean
): NumberRow[] {
  const line = (
    name: string,
    amount: Micros,
    isShown = amount !== 0
  ): NumberRow[] => (isShown ? [[name, signedDollars(amount)]] : [])
  const unexplained = cash.unexplained ?? 0
  return [
    [`Balance at the start of ${fullDate(noonOf(from))}`, money(cash.opening)],
    ...line("Play money put in", cash.started, isPaper),
    ...line("Deposits", cash.deposits, !isPaper),
    ...line("Fees taken off deposits", -cash.depositFees),
    ...line("Withdrawals", -cash.withdrawals, !isPaper),
    ...line("Credits and rewards", cash.credits),
    ...line("Interest", cash.interest, !isPaper),
    ...line("Moved from and to other parts of the account", cash.moves),
    ...line(
      "Trades and markets that paid, before fees",
      cash.trading + cash.fees,
      true
    ),
    ...line("Trading fees", -cash.fees, true),
    ...(unexplained === 0
      ? []
      : [["Unexplained difference", signedDollars(unexplained)] as const]),
    [`Balance at the end of ${fullDate(noonOf(to))}`, money(cash.closing)],
  ]
}

const factorWords = (factor: number | "endless" | null): string =>
  factor === null
    ? none
    : factor === "endless"
      ? "Nothing lost"
      : factor.toFixed(2)

/** A number that only many days can say. */
const fromManyDays = (
  name: string,
  value: string | null,
  days: number,
  why: string
): NumberRow =>
  days < ENOUGH_DAYS
    ? [name, "Too few days", `${days} of ${ENOUGH_DAYS} days`]
    : [name, value ?? none, value === null ? why : `From ${days} days`]

/** How the trades did, whatever the account held. */
export function tradingRows({
  statement: { stats, performance },
  orders,
}: Pick<ReadyStatement, "statement" | "orders">): NumberRow[] {
  const { fall, heldMs, spanDays } = performance
  const ratio = (value: number | null) =>
    value === null ? null : decimal(value, 2)
  return [
    ["Profit before fees", signedDollars(performance.gross)],
    ["Fees", dollars(performance.fees)],
    ["Profit after fees", signedDollars(performance.net)],
    ["Trades with a result", String(stats.settled)],
    ["Trades still open", String(stats.waiting)],
    [
      "Won, lost and even",
      `${stats.wins} won, ${stats.losses} lost, ${stats.even} even`,
    ],
    ["Win rate", share(stats.winRate)],
    ["Break-even win rate", share(stats.neededWinRate)],
    ["Profit factor", factorWords(stats.profitFactor)],
    ["Average win", money(stats.averageWin)],
    ["Median win", money(performance.medianWin)],
    ["Average loss", money(stats.averageLoss)],
    ["Median loss", money(performance.medianLoss)],
    ["Largest win", stats.wins > 0 ? signed(stats.best?.pnl) : none],
    ["Largest loss", stats.losses > 0 ? signed(stats.worst?.pnl) : none],
    ["Expectancy of a trade", signed(performance.perTrade)],
    [
      "Expectancy of a contract",
      performance.perContract === null
        ? none
        : signedEachDollars(performance.perContract),
    ],
    ["Contracts traded", contracts(performance.contracts)],
    ["Dollars staked", dollars(stats.paid)],
    [
      "Return on dollars staked",
      stats.returnOnPaid === null ? none : percent(stats.returnOnPaid, 1),
    ],
    [
      "Most wins and losses in a row",
      `${stats.longestWins} won, ${stats.longestLosses} lost`,
    ],
    [
      "Largest fall",
      fall === null ? "Never fell" : dollars(fall.amount),
      fall === null
        ? undefined
        : `${timeWords(fall.lastedMs)}, ${fall.backTs === null ? "not made up yet" : `made up ${momentOf(fall.backTs)}`}`,
    ],
    [
      "Time held",
      heldMs === null ? none : timeWords(heldMs.average),
      heldMs === null ? undefined : `Median ${timeWords(heldMs.median)}`,
    ],
    [
      "Share of orders filled",
      share(orders?.fillRate ?? null),
      orders === null
        ? "No record of the orders"
        : `${orders.sent} orders: ${orders.filled} filled, ${orders.partly} in part, ${orders.unfilled} not at all`,
    ],
    fromManyDays(
      "Time-weighted return",
      performance.timeWeighted === null
        ? null
        : percent(performance.timeWeighted, 1),
      spanDays,
      "Only for the whole account, with every trade in it"
    ),
    fromManyDays(
      "Sharpe ratio",
      ratio(performance.sharpe),
      spanDays,
      "No day differs"
    ),
    fromManyDays(
      "Sortino ratio",
      ratio(performance.sortino),
      spanDays,
      "No day lost"
    ),
  ]
}

const GROUP_WORDS: Record<Grouping, { title: string; head: string }> = {
  week: { title: "By week", head: "Week from" },
  month: { title: "By month", head: "Month" },
  bot: { title: "By bot", head: "Bot" },
  strategy: { title: "By strategy", head: "Strategy" },
  kind: { title: "By type of contract", head: "Type of contract" },
  asset: { title: "By coin or index", head: "Coin or index" },
  side: { title: "By side", head: "Side" },
  price: { title: "By price paid", head: "Price paid" },
  hour: { title: "By hour", head: "First bought, New York" },
}

export interface GroupTable {
  grouping: Grouping
  title: string
  /** What the first column is called. */
  head: string
  rows: (TradeCount & { label: string })[]
}

const labelOf = (grouping: Grouping, name: string): string => {
  if (grouping === "week") return fullDate(noonOf(name))
  if (grouping === "month")
    return new Date(noonOf(`${name}-15`)).toLocaleDateString("en-US", {
      ...{ month: "long", year: "numeric", timeZone: "America/New_York" },
    })
  return name
}

/** The groups in the order of a statement. One that has a single row says nothing that the totals do not, except which bot and strategy it was. */
export const groupTables = ({
  statement: {
    performance: { groups },
  },
}: Pick<ReadyStatement, "statement">): GroupTable[] =>
  (Object.keys(GROUP_WORDS) as Grouping[]).flatMap((grouping) => {
    const rows = groups[grouping]
    const isTold = grouping === "bot" || grouping === "strategy"
    return rows.length === 0 || (rows.length === 1 && !isTold)
      ? []
      : [
          {
            ...{ grouping, ...GROUP_WORDS[grouping] },
            rows: rows.map((row) => ({
              ...row,
              label: labelOf(grouping, row.name),
            })),
          },
        ]
  })
