/**
 * How the trades of a statement did, in numbers that need no balance: what a typical trade
 * made, how far the profit fell and for how long, and the same counts for each day, week,
 * month, strategy, contract type, coin, side, price paid and hour.
 *
 * `METRICS` defines every one of them in words. The appendix of a statement prints it, and
 * nothing is counted in another way than it says.
 *
 * Map: what is counted, `METRICS`, the groups, the fall, the returns, `performanceOf`.
 */
import { newYork, newYorkDay } from "../time"
import { CENT } from "../units"
import type { Micros, Qty } from "../units"
import type { PulsePeriod } from "./pulse"
import type { CashLine } from "./statement-cash"
import type { StatementTrade } from "./statement-trades"

/** The coin of a market and its kind of contract, in words. */
export interface TradeFacts {
  asset: string
  kind: string
}

/** The trades with a result that share something. */
export interface TradeCount {
  name: string
  trades: number
  wins: number
  losses: number
  contracts: Qty
  paid: Micros
  fees: Micros
  /** After fees. */
  net: Micros
}

/** What trades can be put together by, in the order of a statement. */
export const GROUPINGS = [
  "week",
  "month",
  "bot",
  "strategy",
  "kind",
  "asset",
  "side",
  "price",
  "hour",
] as const
export type Grouping = (typeof GROUPINGS)[number]

/** How far the profit fell from its highest point, and how long that took. */
export interface LongFall {
  /** Above zero. */
  amount: Micros
  /** When the highest point before it was reached. Null when the fall began with the first trade. */
  fromTs: number | null
  lowTs: number
  /** When the profit was back at that point. Null when it was not in this period. */
  backTs: number | null
  /** From the highest point, or the first trade, until it was back or the last trade. */
  lastedMs: number
}

/** The ratios and the growth need this many days from the first trade to the last. Fewer say nothing. */
export const ENOUGH_DAYS = 30

export interface Performance {
  /** Before fees, the fees, and after them. `net` is the profit everywhere in ktrader. */
  gross: Micros
  fees: Micros
  net: Micros
  contracts: Qty
  medianWin: Micros | null
  medianLoss: Micros | null
  /** What a trade and a contract made on average, after fees. A contract's is in price units and no whole number. */
  perTrade: Micros | null
  perContract: number | null
  /** From the first fill to the end of the trade. */
  heldMs: { average: number; median: number } | null
  fall: LongFall | null
  /** Days from the first to the last with a trade, those without one too. */
  spanDays: number
  /** Null when there are too few days, or when no day differs from another. */
  sharpe: number | null
  sortino: number | null
  /**
   * The growth of the account with payments in and out taken out, 0.05 is five percent. Null
   * when it cannot be told: for some trades of an account alone, or without its cash.
   */
  timeWeighted: number | null
  groups: Record<Grouping, TradeCount[]>
}

/** What every number of a statement means. The appendix shows these, in this order. */
export const METRICS: readonly (readonly [name: string, meaning: string])[] = [
  [
    "Trade",
    "One market that a bot traded, with all orders there together. It belongs to the New York day of its last fill.",
  ],
  [
    "Profit after fees",
    "What came back for the contracts, less what they cost, less the fees. It counts trades with a result only. Every profit in a statement is after fees unless its line says otherwise.",
  ],
  ["Profit before fees", "The same with the fees added back."],
  ["Win rate", "The share of trades with a result that made money after fees."],
  [
    "Break-even win rate",
    "The win rate at which wins and losses of this size cancel out: the average loss divided by the average win and the average loss together.",
  ],
  [
    "Profit factor",
    "All wins together, divided by all losses together. Above 1 more was won than lost.",
  ],
  [
    "Average and median win, average and median loss",
    "The median is the one in the middle when they are sorted by size. One very large trade moves the average and not the median.",
  ],
  [
    "Expectancy",
    "What one trade, and one contract, made on average after fees.",
  ],
  [
    "Return on dollars staked",
    "Profit after fees divided by what the contracts cost. The same dollars are counted each time they are staked.",
  ],
  [
    "Largest fall",
    "The most that the profit fell from its highest point so far, counted trade by trade. Its length runs from that point until the profit was back there, or until the last trade.",
  ],
  [
    "Time held",
    "From the first fill until the contracts were sold or the market ended.",
  ],
  [
    "Share of orders filled",
    "The contracts that were bought, divided by the contracts that the bots asked for.",
  ],
  [
    "Sharpe ratio",
    `The average profit of a day divided by the standard deviation of the days, times the square root of 365. Days without a trade count as zero. Shown from ${ENOUGH_DAYS} days on.`,
  ],
  [
    "Sortino ratio",
    `The same, with the days that lost alone in the deviation. Shown from ${ENOUGH_DAYS} days on.`,
  ],
  [
    "Time-weighted return",
    `The growth between each payment in or out and the next, multiplied. So it does not depend on when money was paid in. Contracts that are held count at their cost. Shown from ${ENOUGH_DAYS} days on.`,
  ],
  [
    "Unexplained difference",
    "What is missing when the balance at the start and all lines do not add up to the balance at the end. It is never spread over other lines.",
  ],
]

type Settled = StatementTrade & { pnl: Micros }

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0)

/** The one in the middle, and of two the one between them. Null without any. */
export function medianOf(values: readonly number[]): number | null {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length / 2
  const [low, high] = [
    sorted[Math.ceil(middle) - 1],
    sorted[Math.floor(middle)],
  ]
  return low === undefined || high === undefined ? null : (low + high) / 2
}

const wholeOrNull = (value: number | null): number | null =>
  value === null ? null : Math.round(value)

const noon = (day: string): number => Date.parse(`${day}T17:00:00Z`)
const DAY_MS = 86_400_000

/** The Monday of the week of a day. */
function weekOf(day: string): string {
  const { weekday } = newYork(noon(day))
  const monday = noon(day) - ((weekday + 6) % 7) * DAY_MS
  return new Date(monday).toISOString().slice(0, 10)
}

const SIDE_NAMES = { yes: "Yes", no: "No", both: "Both" } as const

const two = (value: number): string => String(value).padStart(2, "0")

/** "40¢ to 49¢" for 4,567 price units. */
const priceRange = (price: number): string => {
  const from = Math.min(90, Math.floor(price / (10 * CENT)) * 10)
  return `${two(from)}¢ to ${from === 90 ? 100 : two(from + 9)}¢`
}

const hourRange = (ts: number): string => {
  const { hour } = newYork(ts)
  return `${two(hour)}:00 to ${two(hour)}:59`
}

/** What a trade is called in a group. Null leaves it out of that grouping. */
const nameIn: Record<
  Grouping,
  (trade: StatementTrade, facts: TradeFacts) => string | null
> = {
  week: ({ ts }) => weekOf(newYorkDay(ts)),
  month: ({ ts }) => newYorkDay(ts).slice(0, 7),
  bot: ({ bot, by }) => bot ?? (by === "manual" ? "No bot" : "Not known"),
  strategy: ({ strategies, by }) =>
    strategies.length > 1
      ? "Several strategies"
      : (strategies[0] ?? (by === "manual" ? "No strategy" : "Not known")),
  kind: (_, { kind }) => kind,
  asset: (_, { asset }) => asset,
  side: ({ side }) => SIDE_NAMES[side],
  price: ({ price }) => priceRange(price),
  hour: ({ entryTs }) => hourRange(entryTs),
}

/** Groups that have an order of their own. The others come with the most profit first. */
const IN_ORDER: ReadonlySet<Grouping> = new Set([
  "week",
  "month",
  "price",
  "hour",
])

function groupsBy(
  trades: readonly Settled[],
  grouping: Grouping,
  factsOf: (ticker: string) => TradeFacts
): TradeCount[] {
  const groups = new Map<string, TradeCount>()
  for (const trade of trades) {
    const name = nameIn[grouping](trade, factsOf(trade.ticker))
    if (name === null) continue
    const group = groups.get(name) ?? {
      ...{ name, trades: 0, wins: 0, losses: 0, contracts: 0 },
      ...{ paid: 0, fees: 0, net: 0 },
    }
    groups.set(name, group)
    group.trades += 1
    if (trade.pnl > 0) group.wins += 1
    if (trade.pnl < 0) group.losses += 1
    group.contracts += trade.qty
    group.paid += trade.paid
    group.fees += trade.fees
    group.net += trade.pnl
  }
  return [...groups.values()].sort(
    (a, b) =>
      (IN_ORDER.has(grouping) ? 0 : b.net - a.net) || (a.name < b.name ? -1 : 1)
  )
}

/** The largest fall of the profit, with the time until it was made up. `trades` by their last fill. */
function longFallOf(trades: readonly Settled[]): LongFall | null {
  let made = 0
  let top: { made: Micros; ts: number | null } = { made: 0, ts: null }
  let worst: (Omit<LongFall, "lastedMs"> & { top: Micros }) | null = null
  for (const { ts, pnl } of trades) {
    made += pnl
    if (worst !== null && worst.backTs === null && made >= worst.top)
      worst.backTs = ts
    if (made >= top.made) top = { made, ts }
    else if (top.made - made > (worst?.amount ?? 0))
      worst = {
        ...{ amount: top.made - made, fromTs: top.ts, lowTs: ts },
        ...{ backTs: null, top: top.made },
      }
  }
  const [first, last] = [trades[0], trades.at(-1)]
  if (worst === null || !first || !last) return null
  const { amount, fromTs, lowTs, backTs } = worst
  return {
    ...{ amount, fromTs, lowTs, backTs },
    lastedMs: (backTs ?? last.ts) - (fromTs ?? first.ts),
  }
}

/** What each day made from the first trade to the last, zero where there was none. */
function dailyOf(trades: readonly Settled[]): number[] {
  const [first, last] = [trades[0], trades.at(-1)]
  if (!first || !last) return []
  const begin = noon(newYorkDay(first.ts))
  const count = Math.round((noon(newYorkDay(last.ts)) - begin) / DAY_MS) + 1
  const days = new Array<number>(count).fill(0)
  for (const { ts, pnl } of trades) {
    const at = Math.round((noon(newYorkDay(ts)) - begin) / DAY_MS)
    days[at] = (days[at] ?? 0) + pnl
  }
  return days
}

/** The average day over how much the days differ, for a year. `onlyLosses` is the ratio of Sortino. */
function ratioOf(days: readonly number[], onlyLosses: boolean): number | null {
  const mean = sum(days) / days.length
  const spread = Math.sqrt(
    onlyLosses
      ? sum(days.map((one) => Math.min(one, 0) ** 2)) / days.length
      : sum(days.map((one) => (one - mean) ** 2)) / (days.length - 1)
  )
  return spread > 0 ? (mean / spread) * Math.sqrt(365) : null
}

const PAYMENTS: ReadonlySet<CashLine["kind"]> = new Set([
  ...(["deposit", "withdrawal", "credit", "interest"] as const),
  ...(["move", "start", "unexplained"] as const),
])

/** The growth of the account between its payments, multiplied. Null where its cash is not known. */
function timeWeightedOf(
  lines: readonly CashLine[],
  { from, to }: PulsePeriod
): number | null {
  const first = lines.find(({ ts }) => newYorkDay(ts) >= from)
  if (!first || first.balance === null) return null
  const costs = new Map<string, { qty: Qty; cost: Micros }>()
  const held = (): Micros => sum([...costs.values()].map(({ cost }) => cost))
  let growth = 1
  /** What the account was worth after the last payment, or when the period began. */
  let base: Micros | null = null
  for (const line of lines) {
    const day = newYorkDay(line.ts)
    if (day > to) break
    if (day >= from) {
      const before: number = (line.balance ?? 0) - line.cash + held()
      base ??= before
      if (PAYMENTS.has(line.kind) && line.cash !== 0) {
        if (base > 0) growth *= before / base
        base = before + line.cash
      }
    }
    if (line.kind === "settlement") costs.delete(line.ticker)
    if (line.kind !== "trade") continue
    const one = costs.get(line.ticker) ?? { qty: 0, cost: 0 }
    costs.set(
      line.ticker,
      line.action === "buy"
        ? { qty: one.qty + line.qty, cost: one.cost + line.qty * line.price }
        : {
            qty: Math.max(0, one.qty - line.qty),
            cost:
              one.qty <= line.qty
                ? 0
                : Math.round((one.cost * (one.qty - line.qty)) / one.qty),
          }
    )
  }
  const last = lines.findLast(({ ts }) => newYorkDay(ts) <= to)
  if (base !== null && base > 0 && last)
    growth *= ((last.balance ?? 0) + held()) / base
  return growth - 1
}

const ofSeries = (ticker: string): TradeFacts => {
  const series = ticker.replace(/-.*$/, "")
  return { asset: series, kind: series }
}

export function performanceOf(
  trades: readonly StatementTrade[],
  {
    period,
    factsOf = ofSeries,
    lines,
  }: {
    period: PulsePeriod
    factsOf?: (ticker: string) => TradeFacts
    /** Every line of the account. Null when these trades are only a part of it. */
    lines: readonly CashLine[] | null
  }
): Performance {
  const settled = trades
    .filter((trade): trade is Settled => trade.pnl !== null)
    .sort((a, b) => a.ts - b.ts)
  const net = sum(settled.map(({ pnl }) => pnl))
  const fees = sum(settled.map((trade) => trade.fees))
  const contracts = sum(settled.map(({ qty }) => qty))
  const days = dailyOf(settled)
  const isEnough = days.length >= ENOUGH_DAYS
  const held = settled.flatMap(({ entryTs, exitTs }) =>
    exitTs === null ? [] : [exitTs - entryTs]
  )
  return {
    ...{ gross: net + fees, fees, net, contracts },
    medianWin: wholeOrNull(
      medianOf(settled.flatMap(({ pnl }) => (pnl > 0 ? [pnl] : [])))
    ),
    medianLoss: wholeOrNull(
      medianOf(settled.flatMap(({ pnl }) => (pnl < 0 ? [-pnl] : [])))
    ),
    perTrade: settled.length === 0 ? null : Math.round(net / settled.length),
    perContract: contracts === 0 ? null : net / contracts,
    heldMs:
      held.length === 0
        ? null
        : {
            average: Math.round(sum(held) / held.length),
            median: Math.round(medianOf(held) ?? 0),
          },
    fall: longFallOf(settled),
    spanDays: days.length,
    sharpe: isEnough ? ratioOf(days, false) : null,
    sortino: isEnough ? ratioOf(days, true) : null,
    timeWeighted: lines && isEnough ? timeWeightedOf(lines, period) : null,
    groups: Object.fromEntries(
      GROUPINGS.map((grouping) => [
        grouping,
        groupsBy(settled, grouping, factsOf),
      ])
    ) as Record<Grouping, TradeCount[]>,
  }
}
