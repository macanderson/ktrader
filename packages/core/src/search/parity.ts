/**
 * Holds the search against the backtest: the same rule on the same days has to make the
 * same trades. No search counts before it does.
 *
 * THE TOLERANCE, written down before the first comparison: none. Every trade has the same
 * market, side, moment, price, number of contracts, fee and profit, to the millionth of a
 * dollar, and the t-value that the bar is held against is the same to a billionth. Both
 * engines read the same bars, so there is nothing that could make a difference come right.
 *
 * What both leave out is the same too: inside a minute nobody knows when a price came, so
 * an order meets the price that the rule saw. The harder case is asked of the few rules
 * that the search sends on (`confirm.ts`).
 */
import type { BacktestStats, BacktestTrade } from "../backtest"
import { numbersOf, marketsWith } from "../pricing/nightly"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { replayRun } from "../sim/backtest"
import { summarize, summarizeDays } from "../sim/stats"
import { qtyFromContracts } from "../units"
import { endOfLook } from "./looks"
import type { Looks } from "./looks"
import type { SearchRule } from "./rule"
import { scorerOf, strengthOf, talliesOf } from "./score"
import type { Scorer } from "./score"

export interface Parity {
  old: BacktestStats
  fast: BacktestStats
  /** Trades that only one of the two made. */
  onlyOld: number
  onlyFast: number
  /** Trades that both made, with another price, size, fee or profit. */
  differ: number
  /** What is not the same, in one sentence. Null when nothing is. */
  problem: string | null
}

const nameOf = (ticker: string, side: string, ts: number): string =>
  `${ticker} ${side} ${ts}`

/** The trades that the backtest makes of a rule on the markets of `looks`. */
export const backtestTrades = (looks: Looks, rule: Rule): BacktestTrade[] =>
  replayRun({
    rule,
    reaction: { ...BOT_REACTION, delayMs: looks.delayMs },
    dataset: { id: "search", version: "search", lockedFrom: Infinity },
    markets: marketsWith(numbersOf(rule), looks.markets),
    locked: false,
    tried: 1,
    fees: looks.fees,
    bands: looks.bands,
  }).trades

/** @param fast The same rule in the form of the search: `fromRule`. */
export function comparedWith(
  looks: Looks,
  scorer: Scorer,
  rule: Rule,
  fast: SearchRule
): Parity {
  const contracts = rule.size.kind === "contracts" ? rule.size.contracts : 1
  // The scorer at hand buys one contract.
  const mine =
    contracts === 1 ? scorer : scorerOf(looks, qtyFromContracts(contracts))
  const waits = fast.order.kind === "wait"
  const made = mine.trades(fast)
  const old = backtestTrades(looks, rule)
  const byName = new Map(
    old.map((trade) => [nameOf(trade.ticker, trade.side, trade.entryTs), trade])
  )
  let [onlyFast, differ] = [0, 0]
  for (const { row, qty, paid, fees, pnl } of made) {
    const market = looks.markets[Math.floor(row / (looks.each * 2))]
    if (!market) continue
    const ts = endOfLook(market, (row >>> 1) % looks.each)
    const entryTs = ts + (waits ? looks.stepMs : looks.delayMs)
    const name = nameOf(market.ticker, (row & 1) === 0 ? "yes" : "no", entryTs)
    const same = byName.get(name)
    if (!same) {
      onlyFast++
      continue
    }
    byName.delete(name)
    if (
      same.qty !== qty ||
      same.entryPrice !== Math.round(paid / qty) ||
      same.fees !== fees ||
      same.pnl !== pnl
    )
      differ++
  }
  const onlyOld = byName.size
  const oldStats = summarize(old)
  const fastStats = summarizeDays(talliesOf(looks, made))
  const { t } = strengthOf(mine.score(fast))
  const isSame = Math.abs(t - oldStats.t) < 1e-9
  return {
    old: oldStats,
    fast: fastStats,
    onlyOld,
    onlyFast,
    differ,
    problem:
      onlyOld + onlyFast + differ > 0
        ? `${onlyOld} trades only in the backtest, ${onlyFast} only in the search, ${differ} with other numbers.`
        : isSame
          ? null
          : `The trades are the same, and the t-value is ${t} in place of ${oldStats.t}.`,
  }
}
