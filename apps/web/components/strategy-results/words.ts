/**
 * What the results of a strategy say, in plain words and in dollars. The numbers come
 * from `@ktrader/core`: this only picks which ones to show and says them.
 */
import type { BacktestStats } from "@ktrader/core"
import {
  COMPARE_DAYS,
  COMPARE_TRADES,
  type Comparison,
  compareWithTest,
} from "@ktrader/core/strategy/compare"
import { PRICE_ONE } from "@ktrader/core/units"
import {
  became,
  betweenEach,
  dayOfYear,
  eachDollars,
  perContract,
} from "@ktrader/ui/lib/format"

import type { BotSide } from "@/app/bot/side"
import type { StrategyRow } from "@/app/strategies/load"

export const BOT_NAMES: Record<BotSide, string> = {
  paper: "paper bot",
  real: "real-money bot",
}

const counted = (count: number, one: string, many = `${one}s`): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`

/** The numbers that a strategy's bots are measured against. */
export interface TestOf {
  /** Followed day by day on Kalshi's prices, or the newest run on the Backtest page. */
  kind: "followed" | "backtest"
  stats: BacktestStats
  tradesADay: number | null
}

/** The days that were followed count before a backtest: there are more of them, and nobody picked them. */
export function testOf({
  followed,
  backtested,
}: Pick<StrategyRow, "followed" | "backtested">): TestOf | null {
  if (followed !== null && followed.stats.trades > 0)
    return {
      kind: "followed",
      stats: followed.stats,
      tradesADay: followed.tradesADay,
    }
  return backtested !== null && backtested.stats.trades > 0
    ? {
        kind: "backtest",
        stats: backtested.stats,
        tradesADay: backtested.tradesADay,
      }
    : null
}

/** Where the average can lie. Two days at least are needed to say that. */
const rangeWords = ({ net, margin, days }: BacktestStats): string =>
  days < 2 || margin >= PRICE_ONE
    ? "One day cannot say how far off that is."
    : `The true average is most likely ${betweenEach(net, margin)}.`

const madeWords = (net: number): string =>
  net < 0
    ? `lost ${eachDollars(-net)} on each contract`
    : `made ${eachDollars(net)} on each contract`

/** What the tests of a strategy say. */
export function testWords(
  row: Pick<StrategyRow, "ref" | "followed" | "backtested">
): string {
  const { followed, backtested, ref } = row
  const test = testOf(row)
  if (test === null) {
    if (followed !== null)
      return `No trade in its test since ${dayOfYear(followed.from)}.`
    if (backtested !== null) return "Its newest backtest ended without a trade."
    return ref.startsWith("version:")
      ? "No test of the last weeks yet. The scheduled jobs work them out, a day at a time."
      : "No saved test yet. Test it on the Backtest page."
  }
  const { stats, kind } = test
  const where =
    kind === "followed" && followed !== null
      ? `From ${dayOfYear(followed.from)} to ${dayOfYear(followed.through)} its test`
      : backtested !== null && backtested.count > 1
        ? `The newest of its ${backtested.count.toLocaleString("en-US")} backtests, on ${dayOfYear(backtested.ts)},`
        : `Its backtest${backtested === null ? "" : ` on ${dayOfYear(backtested.ts)}`}`
  return `${where} ${madeWords(stats.net)} after fees, going by ${counted(stats.days, "day")} with a trade. ${rangeWords(stats)}`
}

/** How its runs on the Backtest page came out. */
export function backtestWords(
  backtested: StrategyRow["backtested"]
): string | null {
  if (backtested === null) return null
  const { count, ts, stats } = backtested
  const result =
    stats.trades === 0
      ? "no trades"
      : `${perContract(stats.net)} after fees, ${stats.days < 2 ? "from one day only" : betweenEach(stats.net, stats.margin)}`
  return `${counted(count, "backtest")}, the newest on ${dayOfYear(ts)}: ${result}.`
}

/** What a sum of money became in the newest backtest. Null when that run did not work it out. */
export function moneyWords(
  backtested: StrategyRow["backtested"]
): string | null {
  if (backtested === null || backtested.account === null) return null
  const { start, end, days } = backtested.account
  return `${became(start, end)} in ${counted(Math.round(days), "day")}`
}

/** One bot against the test. */
export const comparisonOf = (row: StrategyRow, side: BotSide): Comparison =>
  compareWithTest(row.traded[side]?.each ?? null, testOf(row)?.stats ?? null)

const SAYS_MUCH: readonly Comparison["kind"][] = ["behind", "in_line", "ahead"]

/** The bot that the one sentence is about: real money first, unless only the paper bot has something to say. */
export function comparedSide(row: StrategyRow): BotSide {
  const sides = ["real", "paper"] as const
  return (
    sides.find((side) => SAYS_MUCH.includes(comparisonOf(row, side).kind)) ??
    sides.find((side) => comparisonOf(row, side).kind === "too_few") ??
    "paper"
  )
}

/** Whether a bot makes what the test says, in one sentence. */
export function compareWords(comparison: Comparison, side: BotSide): string {
  const bot = `The ${BOT_NAMES[side]}`
  switch (comparison.kind) {
    case "no_test":
      return "There is no test to hold the bots against yet."
    case "no_trades":
      return "No trade of a bot has a result yet, so there is nothing to compare with the test."
    case "too_few": {
      const { trades, days } = comparison
      const has = `${counted(trades, "trade")} on ${counted(days, "day")}`
      const needs = `It takes ${COMPARE_TRADES} trades on ${COMPARE_DAYS} days.`
      return comparison.side === "live"
        ? `Too few trades to compare the ${BOT_NAMES[side]} with the test: ${has} so far. ${needs}`
        : `The test is too short to compare with: ${has}. ${needs}`
    }
    case "behind":
    case "ahead":
      return `${bot} is ${comparison.kind === "behind" ? "behind" : "ahead of"} its test: it makes ${gapWords(comparison.difference)}. That is more than chance explains.`
    case "in_line":
      return `${bot} is in line with its test: it makes ${gapWords(comparison.difference)}, which can be chance.`
  }
}

function gapWords(difference: number): string {
  const gap = eachDollars(Math.abs(difference))
  if (!/[1-9]/.test(gap)) return "the same on each contract"
  return `${gap} ${difference < 0 ? "less" : "more"} on each contract`
}

/** Which bot trades it, and which one is told to but does not trade now. */
export function tradingWords({
  trading,
  assigned,
}: Pick<StrategyRow, "trading" | "assigned">): string {
  const names = (sides: readonly BotSide[]): string =>
    sides.map((side) => `the ${BOT_NAMES[side]}`).join(" and ")
  const waiting = assigned.filter((side) => !trading.includes(side))
  const told = `is assigned to ${names(waiting)}, which ${waiting.length > 1 ? "trade" : "trades"} it from the next start on.`
  if (trading.length === 0)
    return waiting.length === 0
      ? "No bot trades it now."
      : `No bot trades it now. It ${told}`
  const now = names(trading)
  return `${now.charAt(0).toUpperCase()}${now.slice(1)} ${trading.length > 1 ? "trade" : "trades"} it now.${waiting.length > 0 ? ` It ${told}` : ""}`
}

/** The Backtest page with this rule loaded. Null for a rule that the page cannot find by a name. */
export const testAddress = (ref: StrategyRow["ref"]): string | null =>
  /^(?:version|saved):/.test(ref)
    ? `/backtest?rule=${encodeURIComponent(ref)}`
    : null
