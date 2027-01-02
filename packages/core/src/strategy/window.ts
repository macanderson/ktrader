/** What each of several rules would have done in one finished window, or in one hour of price levels. */
import type { BacktestTrade, MarketBars } from "../backtest"
import type { Trust } from "../learning/trust"
import { numbersOf } from "../pricing/nightly"
import type { Numbers } from "../pricing/nightly"
import { STANDARD_FEES } from "../risk/account"
import { BOT_REACTION, type Rule } from "../rule"
import { isLadder } from "../rules/ladder"
import { marketsFor } from "../sim/backtest"
import { replayMarket } from "../sim/replay"
import { FINE_TAILS, WHOLE_CENTS } from "../ticks"

export interface NamedRule {
  id: string
  rule: Rule
}

/** Everything that opened and closed together. */
export interface PastWindow {
  openTs: number
  closeTs: number
  /** How far Bitcoin was expected to move in it, as seen at the open: one standard deviation, as a share of the price. */
  expectedMove: number | null
  /** What each rule did, by its id. Rules that did not trade are left out. */
  trades: ReadonlyMap<string, readonly BacktestTrade[]>
}

/** How far our own odds were trusted on that day, by the numbers behind them. */
type TrustIn = (numbers: Numbers) => Trust

/** Whether a moment lay in the quiet time around scheduled news, as far as the bot knew then. */
type IsQuiet = (ts: number) => boolean

const NEVER_QUIET: IsQuiet = () => false

/** What a rule does with the bot on the markets that it makes of these contracts. */
const tradesOf = (
  rule: Rule,
  contracts: readonly MarketBars[],
  trustIn: TrustIn,
  isQuiet: IsQuiet
): BacktestTrade[] => {
  const numbers = numbersOf(rule)
  // No saved day has the odds of a package or of a model, so such a rule trades nothing here.
  if (numbers === "package" || numbers === "variables") return []
  if (rule.stakeModelVersion !== undefined) return []
  return marketsFor(rule, contracts).flatMap(
    (market) =>
      replayMarket(market, {
        rule,
        delayMs: BOT_REACTION.delayMs,
        fees: STANDARD_FEES,
        bands: market.kind === "updown" ? FINE_TAILS : WHOLE_CENTS,
        trust: trustIn(numbers),
        isQuiet,
      }).trades
  )
}

/**
 * The rules trade as they would with the bot. Rules for another kind of market did
 * nothing here, and a ladder rule needs the whole hour: `playEvent`.
 *
 * @param isQuiet For a rule that stays out around news (`Filters.skipNews`). Without it such a rule trades straight through them, as in a backtest without a calendar.
 */
export function playWindow(
  bars: MarketBars,
  rules: readonly NamedRule[],
  trustIn: TrustIn,
  isQuiet: IsQuiet = NEVER_QUIET
): PastWindow {
  const { kind, openTs, closeTs, expectedMove } = bars
  return {
    openTs,
    closeTs,
    expectedMove,
    trades: new Map(
      rules
        .filter(({ rule }) => rule.market === kind)
        .map(({ id, rule }) => [id, tradesOf(rule, [bars], trustIn, isQuiet)])
    ),
  }
}

/**
 * The same for everything that settles on one number: all price levels of an hour.
 * They win and lose together, so an hour is one result and not one for each level.
 * A ladder rule trades them as one market, once the levels know the strike of the
 * 15-minute window that closes with them (`MarketBars.windowStrike`). Null without a market.
 */
export function playEvent(
  markets: readonly MarketBars[],
  rules: readonly NamedRule[],
  trustIn: TrustIn,
  isQuiet: IsQuiet = NEVER_QUIET
): PastWindow | null {
  const [first, ...others] = markets.map((one) =>
    playWindow(one, rules, trustIn, isQuiet)
  )
  if (!first) return null
  const trades = new Map<string, readonly BacktestTrade[]>(first.trades)
  for (const other of others)
    for (const [ruleId, made] of other.trades)
      trades.set(ruleId, [...(trades.get(ruleId) ?? []), ...made])
  for (const { id, rule } of rules)
    if (isLadder(rule))
      trades.set(id, tradesOf(rule, markets, trustIn, isQuiet))
  return { ...first, trades }
}
