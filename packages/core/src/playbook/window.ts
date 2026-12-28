/** What every rule of a playbook would have done in one finished window, or in one hour of price levels. */
import type { BacktestTrade, MarketBars } from "../backtest"
import type { Trust } from "../learning/trust"
import type { PlaybookRule } from "../playbook"
import { STANDARD_FEES } from "../risk/account"
import { BOT_REACTION } from "../rule"
import { replayMarket } from "../sim/replay"
import { FINE_TAILS, WHOLE_CENTS } from "../ticks"
import type { PastWindow } from "./memory"

/**
 * The rules trade as they would with the bot, which is what carries out the picks.
 * Rules for another kind of market did nothing here.
 */
export function playWindow(
  bars: MarketBars,
  rules: readonly PlaybookRule[],
  /** How far our own odds were trusted on that day. */
  trust: Trust
): PastWindow {
  const { kind, openTs, closeTs, expectedMove } = bars
  return {
    openTs,
    closeTs,
    expectedMove,
    trades: new Map(
      rules
        .filter(({ rule }) => rule.market === kind)
        .map(({ id, rule }) => [
          id,
          replayMarket(bars, {
            rule,
            delayMs: BOT_REACTION.delayMs,
            fees: STANDARD_FEES,
            bands: kind === "updown" ? FINE_TAILS : WHOLE_CENTS,
            trust,
            isQuiet: () => false,
          }).trades,
        ])
    ),
  }
}

/**
 * The same for everything that settles on one number: all price levels of an hour.
 * They win and lose together, so an hour is one result and not one for each level.
 * Null without a market.
 */
export function playEvent(
  markets: readonly MarketBars[],
  rules: readonly PlaybookRule[],
  trust: Trust
): PastWindow | null {
  const [first, ...others] = markets.map((one) => playWindow(one, rules, trust))
  if (!first) return null
  const trades = new Map<string, readonly BacktestTrade[]>(first.trades)
  for (const other of others)
    for (const [ruleId, made] of other.trades)
      trades.set(ruleId, [...(trades.get(ruleId) ?? []), ...made])
  return { ...first, trades }
}
