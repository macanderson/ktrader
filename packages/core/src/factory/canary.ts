/**
 * The canary of a batch: a rule that follows the index's last bar and sells one bar later, on a worthless copy of
 * the days. It earns only where a program is told of a bar before it has ended, so it alarms at once in a lab that
 * is early, where the fakes need luck (`PLAN-3.md` of the private repository, issue 253).
 *
 * What it does not see: an index that was early in the days as they were saved. Its copy is tossed from those days
 * and washes the leak out, as the fakes do.
 */
import type { BacktestTrade, MarketBars } from "../backtest"
import type { Reaction } from "../rule"
import { MIN_TRADES } from "../sim/stats"
import { followsIndex } from "./planted-batch"
import { runProgram } from "./program"
import type { ProgramRunInput } from "./program"
import { ruleProgram } from "./rule-program"

const DAY = 86_400_000

/** The mean of a day's profit over its standard error. */
export function strengthOf(
  trades: readonly BacktestTrade[],
  from: number,
  days: number
): number {
  const made = Array.from({ length: days }, () => 0)
  for (const { entryTs, pnl } of trades) {
    const day = Math.floor((entryTs - from) / DAY)
    const sum = made[day]
    if (sum !== undefined) made[day] = sum + pnl
  }
  const mean = made.reduce((a, b) => a + b, 0) / days
  const squares = made.reduce((sum, one) => sum + (one - mean) ** 2, 0)
  return squares === 0 ? 0 : mean / Math.sqrt(squares / (days - 1) / days)
}

/** Its strength on this worthless copy. Null where it buys too little to show anything: then nobody has looked. */
export function canaryOn(
  copy: readonly MarketBars[],
  run: Pick<ProgramRunInput, "resultWaitMs" | "fees" | "bands"> & {
    reaction: Reaction
    from: number
    days: number
  }
): number | null {
  const { reaction, resultWaitMs, fees, bands, from, days } = run
  const [first] = copy
  if (!first || first.kind === "other") return null
  const rule = followsIndex(first)
  const { delayMs } = reaction
  const opened = new Map(copy.map(({ ticker, openTs }) => [ticker, openTs]))
  const trades = runProgram(ruleProgram(rule, { delayMs, fees, bands }), {
    ...{ trades: copy, orders: "take", delayMs, resultWaitMs, fees, bands },
  }).trades.filter(({ ticker }) => (opened.get(ticker) ?? 0) >= from)
  return trades.length < MIN_TRADES ? null : strengthOf(trades, from, days)
}
