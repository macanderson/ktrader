/**
 * An hourly event as one market: what a rule for the market `ladder` trades.
 *
 * The event has one contract for each strike, "Bitcoin at $50,000 or above", and all
 * of them settle on one number. So one memory, one count of orders and one stake are
 * for the whole hour. This file says which contracts belong to it.
 * `sim/ladder-step.ts` chooses between them at each look.
 *
 * The bot and a backtest ask the same functions, each with the contracts it knows.
 */
import type { MarketSpec } from "../market"
import { coinOf } from "../pricing/volatility-coins"
import type { Tails } from "../pricing/fair-value"
import type { Rule } from "../rule"

/** A ladder rule trades the last quarter of the hour: the time of the 15-minute window that closes with it. */
export const QUARTER_MS = 900_000

/** How many strikes a ladder rule looks at on each side of the window's strike. */
const EACH_SIDE = 2
/** How many strikes of an hour that are at most. */
export const LOOKED_AT_STRIKES = 2 * EACH_SIDE

export const isLadder = ({ market }: Pick<Rule, "market">): boolean =>
  market === "ladder"

/**
 * What a rule counts as one market, by name: the contract, and for a ladder rule the
 * event. The memory of a rule is kept under it.
 */
export const marketKey = (
  rule: Pick<Rule, "market">,
  { ticker, eventTicker }: Pick<MarketSpec, "ticker" | "eventTicker">
): string => (isLadder(rule) ? eventTicker : ticker)

/** When a rule trades a contract: while it is open, and for a ladder rule in the last quarter of the hour. */
export const tradingWindow = (
  rule: Pick<Rule, "market">,
  { openTs, closeTs }: Pick<MarketSpec, "openTs" | "closeTs">
): Pick<MarketSpec, "openTs" | "closeTs"> => ({
  openTs: isLadder(rule) ? closeTs - QUARTER_MS : openTs,
  closeTs,
})

/**
 * Whose tails the odds of a rule have, for `Engine.view` and `fairValue`. In its last
 * quarter an hourly contract asks the same as the 15-minute window that closes with
 * it, so a ladder rule goes by odds that are made the same way for both.
 */
export const tailsOf = (rule: Pick<Rule, "market">): Tails | undefined =>
  isLadder(rule) ? "window" : undefined

/** The strike of the 15-minute window on the same coin that closes with the hour. Null while it is not known. */
export function windowStrike(
  hour: Pick<MarketSpec, "coin" | "closeTs">,
  markets: Iterable<
    Pick<MarketSpec, "coin" | "kind" | "openTs" | "closeTs" | "floorStrike">
  >
): number | null {
  for (const one of markets)
    if (
      one.kind === "updown" &&
      one.closeTs === hour.closeTs &&
      one.closeTs - one.openTs === QUARTER_MS &&
      coinOf(one) === coinOf(hour)
    )
      return one.floorStrike
  return null
}

/**
 * The contracts of one event that a ladder rule looks at, lowest strike first: two at
 * or below the window's strike and two above it. Not the four closest ones: when the
 * window's strike lies near one of them, three of the closest are on one side.
 *
 * None when all strikes lie on one side. Then the list does not reach as far as the
 * window's strike, and the ones at its end are not the nearest.
 *
 * @param event Contracts of one event. They may be a part of it, without a hole.
 */
export function nearestStrikes<T extends Pick<MarketSpec, "floorStrike">>(
  event: readonly T[],
  strike: number
): T[] {
  const ladder = event
    .flatMap((contract) =>
      contract.floorStrike === null
        ? []
        : [{ contract, at: contract.floorStrike }]
    )
    .sort((a, b) => a.at - b.at)
  const below = ladder.filter(({ at }) => at <= strike)
  const above = ladder.filter(({ at }) => at > strike)
  if (below.length === 0 || above.length === 0) return []
  return [...below.slice(-EACH_SIDE), ...above.slice(0, EACH_SIDE)].map(
    ({ contract }) => contract
  )
}
