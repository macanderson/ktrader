/**
 * The statement of an account at an exchange for a period, as a broker writes one: every
 * trade confirmation, what each market made, the numbers of the period held against the
 * period before, and, when asked for, the cash with deposits, withdrawals and balances.
 *
 * Two choices, and `STATEMENT_DEFAULT` is the owner's (decision of 2 January 2027,
 * `docs/reports.md`): without the trades that were placed by hand, and without balances, so
 * that only profit shows.
 * Without balances no amount of cash is in the answer at all, not only on the page.
 *
 * A trade is one market, and it belongs to the New York day of its last fill, as on every
 * other page (`period.ts`). The cash lines belong to the day on which the money moved, so
 * the cash of a period and its profit differ by what was open at either end.
 *
 * Map: the options, what a statement holds, `statementOf`. The trades are made in
 * `statement-trades.ts`, the cash in `statement-cash.ts`, the numbers and groups in
 * `statement-performance.ts`.
 */
import { newYorkDay, newYorkDayStart } from "../time"
import type { Micros } from "../units"
import { tradeStats } from "./bot-trades"
import type { TradeStats } from "./bot-trades"
import { largestFall, periodDays } from "./period"
import type { Fall, PeriodDay } from "./period"
import { pulseOf } from "./pulse"
import type { Pulse, PulsePeriod } from "./pulse"
import { cashLinesOf, unexplainedLine } from "./statement-cash"
import type {
  AccountLedger,
  CashLine,
  LedgerFill,
  PlacedBy,
  TradeLine,
} from "./statement-cash"
import { performanceOf } from "./statement-performance"
import type { Performance, TradeFacts } from "./statement-performance"
import { openAt, tradesOf } from "./statement-trades"
import type {
  Ended,
  OpenPosition,
  PositionMark,
  StatementTrade,
} from "./statement-trades"

export type { OpenPosition, StatementTrade } from "./statement-trades"

export interface StatementOptions {
  /** Days as "2026-12-30", both inside. Null begins with the first line of the account. */
  from: string | null
  to: string
  /** With the trades that were placed by hand. */
  manual: boolean
  /** With the cash: deposits, withdrawals, credits and the balance after every line. */
  balances: boolean
  /** Only the trades of these bots, by their ids. Left out or null: all. */
  bots?: readonly string[] | null
  /** The coin and the kind of contract of a market, in words, for the groups. */
  factsOf?: (ticker: string) => TradeFacts
  /** The offers at the end of the period, for what was still open then. */
  marks?: Readonly<Record<string, PositionMark>>
  /** Now. What is open is valued at the end of the period or now, whichever is first. */
  now?: number
}

/** The owner's decision of 2 January 2027. */
export const STATEMENT_DEFAULT = { manual: false, balances: false } as const

/** The trades of one kind of contract: the part of the ticker before the first hyphen. */
export interface SeriesGroup {
  series: string
  /** Trades with a result. */
  trades: number
  wins: number
  losses: number
  paid: Micros
  fees: Micros
  /** After fees. */
  net: Micros
}

/** The cash of the period. Sums are above zero. */
export interface StatementCash {
  /** Before the first line of the period and after its last. Null when today's cash is not known. */
  opening: Micros | null
  closing: Micros | null
  /** What was sent, before `depositFees`. */
  deposits: Micros
  /** What the way of paying took off the deposits before they arrived. */
  depositFees: Micros
  withdrawals: Micros
  credits: Micros
  interest: Micros
  /** Cash that came from the other parts of the account, less what went there. */
  moves: Micros
  /** The play money that a paper account began with in the period. */
  started: Micros
  /** What fills and settlements did to the cash together, fees taken off. Below zero when more was paid than came back. */
  trading: Micros
  fees: Micros
  /**
   * What changed in the period and stands in no list: `opening` and the sums above do not
   * make `closing` without it. Null when today's cash is not known.
   */
  unexplained: Micros | null
  /** The same from before the period. It is in `opening`. */
  unexplainedBefore: Micros | null
}

export interface Statement {
  period: PulsePeriod
  manual: boolean
  balances: boolean
  /** False when the exchange's lists could not say who placed some order: then nothing was left out. */
  tellsManual: boolean
  /** What `manual: false` left out of the period. */
  leftOut: { confirms: number; trades: number }
  /** Every fill of the period, the oldest first. */
  confirms: TradeLine[]
  /** Every market whose last fill was in the period, the oldest first. */
  trades: StatementTrade[]
  stats: TradeStats
  days: PeriodDay[]
  fall: Fall | null
  pulse: Pulse
  /** The kind with the most profit first. */
  series: SeriesGroup[]
  /** The numbers of the trades that need no balance, and their groups. */
  performance: Performance
  /** What was still held when the period ended. */
  open: OpenPosition[]
  /** Null without `balances`, and for some of the bots that share one account. */
  cash: StatementCash | null
  /** Every line of the period, the oldest first, those placed by hand too: a balance counts all. Null without `balances`. */
  ledger: CashLine[] | null
  /** The lists that the exchange did not give. What stands in them is missing here. */
  unread: readonly { list: string; problem: string }[]
}

const isCounted = (manual: boolean, by: PlacedBy | null): boolean =>
  manual || by !== "manual"

const seriesOf = (ticker: string): string => ticker.replace(/-.*$/, "")

function seriesGroups(trades: readonly StatementTrade[]): SeriesGroup[] {
  const groups = new Map<string, SeriesGroup>()
  for (const { ticker, pnl, paid, fees } of trades) {
    if (pnl === null) continue
    const series = seriesOf(ticker)
    const group = groups.get(series) ?? {
      ...{ series, trades: 0, wins: 0, losses: 0, paid: 0, fees: 0, net: 0 },
    }
    groups.set(series, group)
    group.trades += 1
    if (pnl > 0) group.wins += 1
    if (pnl < 0) group.losses += 1
    group.paid += paid
    group.fees += fees
    group.net += pnl
  }
  return [...groups.values()].sort(
    (a, b) => b.net - a.net || (a.series < b.series ? -1 : 1)
  )
}

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0)

function cashOf(
  lines: readonly CashLine[],
  period: PulsePeriod,
  cash: Micros | null
): StatementCash {
  const dayOf = ({ ts }: CashLine): string => newYorkDay(ts)
  const inside = lines.filter(
    (line) => dayOf(line) >= period.from && dayOf(line) <= period.to
  )
  const changeOf = (some: readonly CashLine[], ...kinds: CashLine["kind"][]) =>
    sum(some.filter((l) => kinds.includes(l.kind)).map((l) => l.cash))
  const depositFees = sum(
    inside
      .filter((l) => l.kind === "deposit" && l.state === "done")
      .map(({ fee }) => fee)
  )
  const after = lines.filter((line) => dayOf(line) > period.to)
  const before = lines.filter((line) => dayOf(line) < period.from)
  const closing = cash === null ? null : cash - sum(after.map((l) => l.cash))
  return {
    opening: closing === null ? null : closing - sum(inside.map((l) => l.cash)),
    closing,
    deposits: changeOf(inside, "deposit") + depositFees,
    depositFees,
    withdrawals: Math.abs(changeOf(inside, "withdrawal")),
    credits: changeOf(inside, "credit"),
    interest: changeOf(inside, "interest"),
    moves: changeOf(inside, "move"),
    started: changeOf(inside, "start"),
    trading: changeOf(inside, "trade", "settlement"),
    fees: sum(
      inside
        .filter((l) => l.kind === "trade" || l.kind === "settlement")
        .map(({ fee }) => fee)
    ),
    unexplained: cash === null ? null : changeOf(inside, "unexplained"),
    unexplainedBefore: cash === null ? null : changeOf(before, "unexplained"),
  }
}

/** The last moment of a New York day. */
export const endOfDay = (day: string): number =>
  newYorkDayStart(Date.parse(`${day}T17:00:00Z`) + 86_400_000) - 1

/** The statement of the period. `to` is a day that has begun: nothing is known of a later one. */
export function statementOf(
  ledger: AccountLedger,
  {
    from,
    to,
    manual,
    balances,
    bots = null,
    marks = {},
    now = Infinity,
    factsOf,
  }: StatementOptions
): Statement {
  const { lines: known, unexplained } = cashLinesOf(ledger)
  const first = known.at(0)
  // An account begins with nothing. What no list explains came before the first line of it.
  const lines =
    first && unexplained !== null && unexplained !== 0
      ? [
          { ...unexplainedLine(first.ts, unexplained), balance: unexplained },
          ...known,
        ]
      : known
  const begin = first ? newYorkDay(first.ts) : to
  const period: PulsePeriod = { from: from ?? (begin < to ? begin : to), to }
  const inPeriod = ({ ts }: { ts: number }): boolean => {
    const day = newYorkDay(ts)
    return day >= period.from && day <= period.to
  }

  const ends = new Map<string, Ended>()
  for (const [ticker, end] of Object.entries(ledger.ends)) ends.set(ticker, end)
  for (const { ticker, result, ts } of ledger.settlements)
    if (result !== null) ends.set(ticker, { result, ts })
  const endOf = (ticker: string): Ended | null => ends.get(ticker) ?? null

  const isChosen = ({ bot }: Pick<LedgerFill, "bot">): boolean =>
    bots === null || (typeof bot === "string" && bots.includes(bot))
  const fills = ledger.fills.filter(isChosen)
  const tellsManual = fills.every(({ by }) => by !== null)
  const counted = fills.filter(({ by }) => isCounted(manual, by))
  const ever = tradesOf(counted, endOf)
  const trades = ever.filter(inPeriod)
  const onlyManual = manual
    ? []
    : tradesOf(fills, endOf).filter(
        (trade) => trade.by === "manual" && inPeriod(trade)
      )

  const chosen = new Set(fills.map(({ id }) => id))
  const confirms = lines.filter(
    (line): line is TradeLine =>
      line.kind === "trade" && inPeriod(line) && chosen.has(line.id)
  )
  const shown = confirms.filter(({ by }) => isCounted(manual, by))
  // The cash is that of the whole account. Some of its bots have none of their own.
  const isWhole = fills.length === ledger.fills.length
  const showsCash = balances && isWhole

  return {
    ...{ period, manual, balances, tellsManual },
    leftOut: {
      confirms: confirms.length - shown.length,
      trades: onlyManual.length,
    },
    confirms: showsCash
      ? shown
      : shown.map((line) => ({ ...line, balance: null })),
    trades,
    stats: tradeStats(trades),
    days: periodDays(trades),
    fall: largestFall(trades),
    pulse: pulseOf(
      periodDays(ever).map(({ net, soFar: _, waiting: __, ...day }) => ({
        ...day,
        pnl: net,
      })),
      { from, to }
    ),
    series: seriesGroups(trades),
    performance: performanceOf(trades, {
      ...{ period, factsOf },
      // The growth of an account counts everything that happened in it.
      lines: isWhole && (manual || onlyManual.length === 0) ? lines : null,
    }),
    open: openAt(
      counted,
      endOf,
      Math.min(endOfDay(period.to), now),
      (ticker) => marks[ticker] ?? null
    ),
    cash: showsCash ? cashOf(lines, period, ledger.cash) : null,
    ledger: showsCash ? lines.filter(inPeriod) : null,
    unread: ledger.unread ?? [],
  }
}
