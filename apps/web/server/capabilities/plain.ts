/**
 * The backend's own records in the units that a person says: dollars, cents, whole
 * contracts and times as text. A model reads 5_250_000 micro-dollars wrong sooner or later.
 */
import type { BacktestStats, Micros, Order, Rule } from "@ktrader/core"
import type {
  BotTrade,
  OrderStats,
  TradeStats,
} from "@ktrader/core/records/bot-trades"
import { ruleInWords } from "@ktrader/core/rules/describe"
import { DOLLAR } from "@ktrader/core/units"
import type { MarketKind } from "@ktrader/core"
import { contractName } from "@ktrader/ui/lib/words"

import type { BotReading, RunView } from "../../app/bot/api"
import { LIMIT_FIELDS, limitWords } from "../../app/bot/limits"
import { settingsNow, sizingSentence } from "../../app/bot/money"
import { lostOrders } from "../../app/bot/reading"
import { runningWords, strategyNow } from "../../app/bot/words"

/** Cents, contracts and dollars all have two decimals in their stored units, or six. */
const HUNDREDTHS = 100

type Maybe<T> = T extends null ? null : number

export const inDollars = <T extends Micros | null>(value: T): Maybe<T> =>
  (value === null ? null : value / DOLLAR) as Maybe<T>
/** A price of 1/10,000 dollar as cents. */
export const inCents = <T extends number | null>(value: T): Maybe<T> =>
  (value === null ? null : value / HUNDREDTHS) as Maybe<T>
export const inContracts = (qty: number): number => qty / HUNDREDTHS
/** Odds from 0 to 1 as percent, to a tenth. */
export const inPercent = <T extends number | null>(value: T): Maybe<T> =>
  (value === null ? null : Math.round(value * 1_000) / 10) as Maybe<T>
export const at = <T extends number | null | undefined>(
  ts: T
): string | null => (ts == null ? null : new Date(ts).toISOString())

const WINDOW_MS = 15 * 60_000

/** "3 PM above $50,300", "2:15 – 2:30 PM": a contract as the pages name it. */
export const contractWords = (market: {
  kind: MarketKind
  closeTs: number
  floorStrike: number | null
  capStrike: number | null
  ticker: string
}): string =>
  contractName({
    ...market,
    openTs: market.closeTs - WINDOW_MS,
    label: market.ticker,
    title: market.ticker,
  })

export const plainLimits = (
  limits: BotReading["control"]["limits"]
): Record<string, string> =>
  Object.fromEntries(
    LIMIT_FIELDS.map((field) => [
      field.label,
      limitWords(field, limits[field.key]),
    ])
  )

export const plainRule = (rule: Rule): string => ruleInWords(rule).sentence

export const plainOrder = (order: Order) => ({
  clientId: order.clientId,
  ticker: order.ticker,
  does: order.book === "bid" ? "buys YES or sells NO" : "buys NO or sells YES",
  yesPriceCents: inCents(order.price),
  contracts: inContracts(order.qty),
  filled: inContracts(order.filledQty),
  averageYesPriceCents: inCents(order.avgPrice),
  feesDollars: inDollars(order.fees),
  status: order.status,
  created: at(order.createdTs),
  reason: order.reason,
  error: order.error,
})

export const plainStats = (stats: BacktestStats) => ({
  trades: stats.trades,
  markets: stats.markets,
  days: stats.days,
  centsAContractAfterFees: inCents(stats.net),
  plusOrMinusCents: inCents(stats.margin),
  standardErrorsAboveZero: stats.t,
  winPercent: inPercent(stats.winRate),
  averagePaidCents: inCents(stats.avgPaid),
  profitDollars: inDollars(stats.pnl),
  feesDollars: inDollars(stats.fees),
  largestFallDollars: inDollars(stats.maxDrawdown),
  worstDayDollars: inDollars(stats.worstDay),
  bestDayDollars: inDollars(stats.bestDay),
})

export const plainTrade = (trade: BotTrade) => ({
  ticker: trade.ticker,
  time: at(trade.ts),
  side: trade.side,
  contracts: inContracts(trade.qty),
  paidDollars: inDollars(trade.paid),
  averagePriceCents: inCents(trade.price),
  feesDollars: inDollars(trade.fees),
  result: trade.result,
  profitDollars: inDollars(trade.pnl),
})

export const plainTradeStats = (stats: TradeStats) => ({
  settled: stats.settled,
  wins: stats.wins,
  losses: stats.losses,
  winPercent: inPercent(stats.winRate),
  neededWinPercent: inPercent(stats.neededWinRate),
  waitingForResult: stats.waiting,
  profitDollars: inDollars(stats.net),
  paidDollars: inDollars(stats.paid),
  feesDollars: inDollars(stats.fees),
  returnPercent: inPercent(stats.returnOnPaid),
  averageWinDollars: inDollars(stats.averageWin),
  averageLossDollars: inDollars(stats.averageLoss),
  best: stats.best && plainTrade(stats.best),
  worst: stats.worst && plainTrade(stats.worst),
  streak: stats.streak,
})

export const plainOrderStats = (stats: OrderStats) => ({
  sent: stats.sent,
  filled: stats.filled,
  partlyFilled: stats.partly,
  unfilled: stats.unfilled,
  waiting: stats.open,
  filledPercent: inPercent(stats.fillRate),
})

export const plainRun = (run: RunView) => ({
  id: run.id,
  mode: run.mode,
  rule: plainRule(run.plan.rule),
  started: at(run.startedTs),
  ended: at(run.endedTs),
  stopReason: run.stopReason,
  profitDollars: inDollars(run.pnl),
  feesDollars: inDollars(run.fees),
})

export function plainReading(reading: BotReading) {
  const { control, permission, status, release } = reading
  const { money, limits } = settingsNow(reading)
  const lost = new Set(
    lostOrders(reading, reading.now).map(({ clientId }) => clientId)
  )
  return {
    side: reading.side,
    time: at(reading.now),
    summary: runningWords(reading),
    isAllowedToTrade: permission.ok,
    whyNot: permission.ok ? null : permission.reason,
    commandsProblem: reading.controlProblem,
    settingsToSaveAgain: reading.lost ?? [],
    planProblem: reading.planProblem,
    storage: reading.storage,
    strategy: strategyNow(reading),
    until: permission.ok ? (at(control.armedUntil) ?? "stopped by you") : null,
    size: sizingSentence(money.sizing),
    smallestTradeDollars: inDollars(money.minTrade),
    largestTradeDollars: inDollars(money.maxTrade),
    paperAccountStartDollars:
      reading.side === "paper" ? inDollars(money.bankroll) : null,
    limits: plainLimits(limits),
    sellsWhenStopped: control.flattenOnStop,
    bot: status && {
      state: status.state,
      note: status.note,
      problem: status.problem,
      stopReason: status.stopReason,
      lastSign: at(status.heartbeatTs),
      isSilent:
        reading.silentAfter !== null && reading.now > reading.silentAfter,
      run: status.runId,
      cashDollars: inDollars(status.cash),
      atRiskDollars: inDollars(status.atRisk),
      profitTodayDollars: inDollars(status.pnlToday),
      profitTotalDollars: inDollars(status.pnlTotal),
      feesDollars: inDollars(status.feesTotal),
      belowBestPointDollars: inDollars(status.drawdown),
      positions: status.positions.map((one) => ({
        ticker: one.ticker,
        side: one.qty < 0 ? "no" : "yes",
        contracts: Math.abs(inContracts(one.qty)),
        costDollars: inDollars(one.cost),
        realizedDollars: inDollars(one.realized),
        feesDollars: inDollars(one.fees),
      })),
      openOrders: status.openOrders.map((one) => ({
        ...plainOrder(one),
        isLost: lost.has(one.clientId),
      })),
    },
    statusUnreachable: reading.statusUnreachable,
    leftUntilAStop:
      reading.stops?.map(({ stop, limit, left }) => ({
        stop,
        limitDollars: inDollars(limit),
        leftDollars: inDollars(left),
      })) ?? null,
    versions: release && {
      trades: release.current.commit,
      ready: release.ready && {
        commit: release.ready.commit,
        changes: release.ready.changes,
      },
      previous: release.previous?.commit ?? null,
      strategies: release.strategies,
      problem: release.problem,
    },
  }
}
