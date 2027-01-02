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
 * Map: the options, what a statement holds, `statementOf`.
 */
import type { Ending } from "../market"
import { newYorkDay } from "../time"
import type { Micros } from "../units"
import { tradeOf, tradeStats } from "./bot-trades"
import type { BotTrade, TradeStats, TradeTally } from "./bot-trades"
import { largestFall, periodDays } from "./period"
import type { Fall, PeriodDay } from "./period"
import { pulseOf } from "./pulse"
import type { Pulse, PulsePeriod } from "./pulse"
import { cashLinesOf } from "./statement-cash"
import type {
  AccountLedger,
  CashLine,
  LedgerFill,
  PlacedBy,
  TradeLine,
} from "./statement-cash"

export interface StatementOptions {
  /** Days as "2026-12-30", both inside. Null begins with the first line of the account. */
  from: string | null
  to: string
  /** With the trades that were placed by hand. */
  manual: boolean
  /** With the cash: deposits, withdrawals, credits and the balance after every line. */
  balances: boolean
}

/** The owner's decision of 2 January 2027. */
export const STATEMENT_DEFAULT = { manual: false, balances: false } as const

/** One market. `both` when a bot and the owner traded it. */
export interface StatementTrade extends BotTrade {
  by: PlacedBy | "both" | null
}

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
  /** What fills and settlements did to the cash together, fees taken off. Below zero when more was paid than came back. */
  trading: Micros
  fees: Micros
  /** What today's cash holds that no line of the account explains. It is in `opening`. */
  unexplained: Micros | null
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
  /** Null without `balances`. */
  cash: StatementCash | null
  /** Every line of the period, the oldest first, those placed by hand too: a balance counts all. Null without `balances`. */
  ledger: CashLine[] | null
}

type Tally = TradeTally & { by: StatementTrade["by"] }

const isCounted = (manual: boolean, by: PlacedBy | null): boolean =>
  manual || by !== "manual"

/** The fills of each market added up, with the part that only closed what was held. */
function talliesOf(
  fills: readonly LedgerFill[],
  resultOf: (ticker: string) => Ending | null
): Tally[] {
  const tallies = new Map<string, Required<Tally> & { held: number }>()
  for (const fill of [...fills].sort((a, b) => a.ts - b.ts)) {
    const { ticker, ts, qty, price, fee, by } = fill
    const known = tallies.get(ticker)
    const tally = known ?? {
      ...{ ticker, ts, result: resultOf(ticker), fees: 0, by, held: 0 },
      ...{ yesQty: 0, yesValue: 0, noQty: 0, noValue: 0 },
      closed: { yesQty: 0, yesValue: 0, noQty: 0, noValue: 0 },
    }
    tallies.set(ticker, tally)
    const isYes = fill.book === "bid"
    const closes = Math.min(qty, Math.max(0, isYes ? -tally.held : tally.held))
    for (const [sums, part] of [
      [tally, qty],
      [tally.closed, closes],
    ] as const) {
      sums[isYes ? "yesQty" : "noQty"] += part
      sums[isYes ? "yesValue" : "noValue"] += part * price
    }
    tally.held += isYes ? qty : -qty
    tally.ts = ts
    tally.fees += fee
    if (tally.by !== by)
      tally.by = tally.by === null || by === null ? null : "both"
  }
  return [...tallies.values()].map(({ held: _, closed, ...tally }) =>
    closed.yesQty + closed.noQty > 0 ? { ...tally, closed } : tally
  )
}

/** A market that was sold again in full made what it made, whatever its result will be. */
function statementTrade(tally: Tally): StatementTrade {
  const { by, ...sums } = tally
  const trade = tradeOf(sums)
  const isFlat = sums.result === null && sums.yesQty === sums.noQty
  const pnl = isFlat ? tradeOf({ ...sums, result: "yes" }).pnl : trade.pnl
  return { ...trade, pnl, by }
}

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
  inPeriod: (line: CashLine) => boolean,
  isAfter: (line: CashLine) => boolean,
  ledger: Pick<AccountLedger, "cash">,
  unexplained: Micros | null
): StatementCash {
  const period = lines.filter(inPeriod)
  const moved = (kind: CashLine["kind"]): Micros =>
    Math.abs(sum(period.filter((l) => l.kind === kind).map((l) => l.cash)))
  const market = period.filter(
    ({ kind }) => kind === "trade" || kind === "settlement"
  )
  const depositFees = sum(
    period
      .filter((l) => l.kind === "deposit" && l.state === "done")
      .map(({ fee }) => fee)
  )
  const closing =
    ledger.cash === null
      ? null
      : ledger.cash - sum(lines.filter(isAfter).map(({ cash }) => cash))
  return {
    opening:
      closing === null ? null : closing - sum(period.map(({ cash }) => cash)),
    closing,
    deposits: moved("deposit") + depositFees,
    depositFees,
    withdrawals: moved("withdrawal"),
    credits: moved("credit"),
    trading: sum(market.map(({ cash }) => cash)),
    fees: sum(market.map(({ fee }) => fee)),
    unexplained,
  }
}

/** The statement of the period. `to` is a day that has begun: nothing is known of a later one. */
export function statementOf(
  ledger: AccountLedger,
  { from, to, manual, balances }: StatementOptions
): Statement {
  const { lines, unexplained } = cashLinesOf(ledger)
  const first = lines.at(0)
  const begin = first ? newYorkDay(first.ts) : to
  const period: PulsePeriod = { from: from ?? (begin < to ? begin : to), to }
  const inPeriod = ({ ts }: { ts: number }): boolean => {
    const day = newYorkDay(ts)
    return day >= period.from && day <= period.to
  }

  const results = new Map<string, Ending | null>()
  for (const [ticker, { result }] of Object.entries(ledger.ends))
    results.set(ticker, result)
  for (const { ticker, result } of ledger.settlements)
    if (result !== null) results.set(ticker, result)
  const resultOf = (ticker: string): Ending | null =>
    results.get(ticker) ?? null

  const tellsManual = ledger.fills.every(({ by }) => by !== null)
  const counted = ledger.fills.filter(({ by }) => isCounted(manual, by))
  const tradesOf = (fills: readonly LedgerFill[]): StatementTrade[] =>
    talliesOf(fills, resultOf)
      .map(statementTrade)
      .sort((a, b) => a.ts - b.ts)
  const ever = tradesOf(counted)
  const trades = ever.filter(inPeriod)
  const onlyManual = manual
    ? []
    : tradesOf(ledger.fills).filter(
        (trade) => trade.by === "manual" && inPeriod(trade)
      )

  const confirms = lines.filter(
    (line): line is TradeLine => line.kind === "trade" && inPeriod(line)
  )
  const shown = confirms.filter(({ by }) => isCounted(manual, by))

  return {
    ...{ period, manual, balances, tellsManual },
    leftOut: {
      confirms: confirms.length - shown.length,
      trades: onlyManual.length,
    },
    confirms: balances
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
    cash: balances
      ? cashOf(
          lines,
          inPeriod,
          ({ ts }) => newYorkDay(ts) > period.to,
          ledger,
          unexplained
        )
      : null,
    ledger: balances ? lines.filter(inPeriod) : null,
  }
}
