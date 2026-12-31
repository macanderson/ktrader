/**
 * Whether a bot makes with a strategy what its test says it should.
 *
 * Both sides are averages for one contract, and both can be off. A bot is only said to be
 * behind or ahead when the two lie further apart than both margins together allow.
 */
import type { BacktestStats, BacktestTrade } from "../backtest"
import { paidFor } from "../market"
import type { Side } from "../market"
import { mergeTallies, tradeOf } from "../records/bot-trades"
import type { TradeTally } from "../records/bot-trades"
import type { LedgerTrade } from "../records/run-ledger"
import type { Rule } from "../rule"
import { parseRule } from "../rules/schema"
import {
  type DayTally,
  joinDays,
  summarize,
  summarizeDays,
  tallyDays,
} from "../sim/stats"
import type { Micros } from "../units"
import { bodyHash } from "./catalog"

/** With fewer trades or days than this on either side, the averages say nothing yet. */
export const COMPARE_TRADES = 30
export const COMPARE_DAYS = 5

export type Comparison =
  /** There is no test with a trade. */
  | { kind: "no_test" }
  /** No bot trade with a known result yet. */
  | { kind: "no_trades" }
  /** One of the two is too short to compare. */
  | { kind: "too_few"; side: "live" | "test"; trades: number; days: number }
  | {
      kind: "behind" | "in_line" | "ahead"
      /** What the bot makes on one contract above its test, in price units. Below zero when it makes less. */
      difference: number
      /** How far that difference can be off, with 95% certainty. */
      margin: number
    }

export type Average = Pick<BacktestStats, "trades" | "days" | "net" | "margin">

const isShort = ({ trades, days }: Average): boolean =>
  trades < COMPARE_TRADES || days < COMPARE_DAYS

export function compareWithTest(
  live: Average | null,
  test: Average | null
): Comparison {
  if (test === null || test.trades === 0) return { kind: "no_test" }
  if (live === null || live.trades === 0) return { kind: "no_trades" }
  for (const [side, one] of [
    ["live", live],
    ["test", test],
  ] as const)
    if (isShort(one))
      return { kind: "too_few", side, trades: one.trades, days: one.days }
  const difference = live.net - test.net
  // The errors of two separate averages add up as squares.
  const margin = Math.hypot(live.margin, test.margin)
  return {
    kind:
      Math.abs(difference) <= margin
        ? "in_line"
        : difference < 0
          ? "behind"
          : "ahead",
    difference,
    margin,
  }
}

/** What a bot made with one strategy on one series, day by day, and the test there. */
export interface Compared {
  /** `liveDays` of its trades there. */
  days: readonly DayTally[]
  test: Average | null
}

export interface Together {
  /** What the bot makes on a contract over all of them. Null without a trade that a test stands beside. */
  live: BacktestStats | null
  /** What the tests made of the same mix: each counts by as many contracts as the bot bought there. */
  test: Average | null
  /** What the bot would have made with those contracts at the averages of the tests. */
  promised: Micros
  comparison: Comparison
}

/**
 * One answer for several strategies or coins: for an asset class, for example. Trades
 * without a test beside them are left out, or the two sides would be about different markets.
 *
 * Coins rise and fall together, so the trades of a day on all of them are one observation,
 * and the errors of the tests are added up as they are and not as squares. A verdict over
 * seven coins is not surer than that.
 */
export function compareTogether(parts: readonly Compared[]): Together {
  const both = parts.flatMap(({ days, test }) =>
    days.length > 0 && test !== null && test.trades > 0 ? [{ days, test }] : []
  )
  if (both.length === 0) {
    const isTested = parts.some(({ test }) => test !== null && test.trades > 0)
    return {
      ...{ live: null, test: null, promised: 0 },
      comparison: { kind: isTested ? "no_trades" : "no_test" },
    }
  }
  const live = summarizeDays(
    both.reduce<DayTally[]>((all, { days }) => joinDays(all, days), [])
  )
  const bought = both.map(({ days, test }) => ({
    test,
    qty: days.reduce((sum, day) => sum + day.qty, 0),
  }))
  const qty = bought.reduce((sum, one) => sum + one.qty, 0)
  const mixed = (of: (test: Average) => number): number =>
    bought.reduce((sum, one) => sum + one.qty * of(one.test), 0) / qty
  const test: Average = {
    trades: both.reduce((sum, one) => sum + one.test.trades, 0),
    // The tests cover the same nights, so their days are not added up.
    days: Math.max(...both.map((one) => one.test.days)),
    net: mixed(({ net }) => net),
    margin: mixed(({ margin }) => margin),
  }
  return {
    ...{ live, test, promised: Math.round(test.net * qty) },
    comparison: compareWithTest(live, test),
  }
}

/** The fills that bought something. Without a purchase the sale stands for itself: it closed what an earlier run held. */
const purchasesOf = (tally: TradeTally): TradeTally => {
  const { closed, ...all } = tally
  if (closed === undefined) return all
  const bought = {
    ...all,
    yesQty: all.yesQty - closed.yesQty,
    yesValue: all.yesValue - closed.yesValue,
    noQty: all.noQty - closed.noQty,
    noValue: all.noValue - closed.noValue,
  }
  return bought.yesQty + bought.noQty > 0 ? bought : all
}

/** The trade of a market in the shape of a tested one. It counts the contracts that were bought, as a test does, and what a sale brought is in `pnl`. */
const asTested = (tally: TradeTally): BacktestTrade[] => {
  const { ticker, ts, fees, pnl, result, qty: traded } = tradeOf(tally)
  if (pnl === null || result === null || traded === 0) return []
  const { side, qty, price, paid } = tradeOf(purchasesOf(tally))
  // Of a trade on both sides the one that won is shown, and YES where neither did.
  const shown: Side = side !== "both" ? side : result === "no" ? "no" : "yes"
  const isSold = qty < traded
  return [
    {
      ticker,
      side: shown,
      entryTs: ts,
      entryPrice: price,
      exitTs: ts,
      exitPrice: isSold ? (paid + pnl + fees) / qty : paidFor(shown, result),
      exit: "result",
      qty,
      fees,
      pnl,
      waited: false,
    },
  ]
}

/** A bot's trades with a result, in the shape of tested ones, the first one first. */
const settledTrades = (tallies: readonly TradeTally[]): BacktestTrade[] =>
  mergeTallies(tallies)
    .flatMap(asTested)
    .sort((a, b) => a.entryTs - b.entryTs)

/** The same numbers for a bot's trades as for a test. Trades without a result are left out. */
export const liveStats = (tallies: readonly TradeTally[]): BacktestStats =>
  summarize(settledTrades(tallies))

/** The same numbers for the trades of a ledger that are over. What was sold early counts with the price of the sale. */
export const ledgerStats = (trades: readonly LedgerTrade[]): BacktestStats =>
  summarize(
    trades
      .flatMap((trade) =>
        trade.pnl === null ? [] : [asTestedTrade(trade, trade.pnl)]
      )
      .sort((a, b) => a.entryTs - b.entryTs)
  )

const asTestedTrade = (
  { ticker, side, bought, sold, payout, closeTs, fees }: LedgerTrade,
  pnl: Micros
): BacktestTrade => ({
  ticker,
  side,
  entryTs: bought.fromTs,
  entryPrice: bought.price,
  exitTs: closeTs ?? sold?.toTs ?? bought.toTs,
  exitPrice: ((sold?.value ?? 0) + (payout ?? 0)) / bought.qty,
  exit: "result",
  qty: bought.qty,
  fees,
  pnl,
  waited: false,
})

/** The same trades day by day, by the New York day of their last fill: what `recentEdges` in `recent.ts` takes. */
export const liveDays = (tallies: readonly TradeTally[]): DayTally[] =>
  tallyDays(settledTrades(tallies))

/** The fills of every rule that the runs traded, by its `bodyHash`. Runs whose rule cannot be read are left out. */
export function talliesByStrategy<T extends TradeTally & { runId: string }>(
  runs: readonly { id: string; rule: Rule }[],
  tallies: readonly T[]
): Map<string, T[]> {
  const hashes = new Map(
    runs.flatMap(({ id, rule }) =>
      parseRule(rule).ok ? [[id, bodyHash(rule)] as const] : []
    )
  )
  const groups = new Map<string, T[]>()
  for (const tally of tallies) {
    const hash = hashes.get(tally.runId)
    if (hash !== undefined)
      groups.set(hash, [...(groups.get(hash) ?? []), tally])
  }
  return groups
}

/** What a bot did in one part of the markets that a strategy trades: the contracts of one coin, for example. */
export interface LivePart {
  /** `liveStats` of its trades there. */
  each: BacktestStats
  /** The markets it traded there, those without a result included. */
  markets: number
  /** `liveDays` of its trades there. */
  days: DayTally[]
}

/**
 * What each rule that the runs traded did, by its `bodyHash`, for every part of its markets
 * by itself, so that the trades on one coin are held against the test on that coin. `partOf` names the part that a
 * ticker belongs to. A part without a fill is not in the answer.
 */
export const liveByPart = (
  runs: readonly { id: string; rule: Rule }[],
  tallies: readonly (TradeTally & { runId: string })[],
  partOf: (ticker: string) => string
): Map<string, Map<string, LivePart>> =>
  new Map(
    Array.from(talliesByStrategy(runs, tallies), ([hash, group]) => {
      const parts = new Map<string, TradeTally[]>()
      for (const tally of group) {
        const part = partOf(tally.ticker)
        parts.set(part, [...(parts.get(part) ?? []), tally])
      }
      return [
        hash,
        new Map(
          Array.from(parts, ([part, fills]): [string, LivePart] => [
            part,
            {
              each: liveStats(fills),
              markets: mergeTallies(fills).length,
              days: liveDays(fills),
            },
          ])
        ),
      ]
    })
  )
