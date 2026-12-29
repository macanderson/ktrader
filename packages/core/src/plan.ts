/**
 * Which way will it end, which side to buy, up to what price, and when to get out?
 *
 * A verdict answers whether to buy at this moment, and mostly says "wait". This
 * answers the rest for every contract with odds, by the same fees and the same
 * thresholds, so the buy-in price of a call is the `maxPrice` of its verdict.
 */
import {
  betterSide,
  highestPrice,
  isChance,
  neededEdge,
  offer,
  THRESHOLDS,
} from "./decide"
import type { ScoreInputs } from "./decide"
import type { Basis, Plan } from "./desk"
import { feePerContract } from "./fees"
import { impliedOdds, quoteAge } from "./market"
import type { MarketSpec, Quote, Side } from "./market"
import { mirrorBands, snapUp, tickUp } from "./ticks"
import { PRICE_ONE } from "./units"
import type { Price } from "./units"

export type PlanInputs = Pick<
  ScoreInputs,
  "now" | "spec" | "quote" | "fair" | "blended" | "modelWeight" | "oddsError"
>

/** What it takes to leave the side picked last. Without it a price or odds on the edge would turn the pick around every second. */
const HOLD = {
  /** The cheap side stays the pick until its edge is down to half of what made it one. */
  edge: THRESHOLDS.minEdge / 2,
  /** The likely side stays the pick until its odds are down to 49%. */
  odds: 0.01,
} as const

/** `previous` is the side of this contract's last plan, if there was one. */
export function planOf(
  inputs: PlanInputs,
  previous: Side | null = null
): Plan | null {
  const { now, spec, quote, fair, blended, modelWeight, oddsError } = inputs
  // Without results behind them the blended odds are Kalshi's own price, which says nothing about what ktrader thinks.
  const proven = modelWeight > 0 && isChance(blended)
  const yes = proven ? blended : (fair?.yes ?? null)
  if (!isChance(yes)) return null

  const oddsFor = (side: Side): number => (side === "yes" ? yes : 1 - yes)
  const finish: Side = yes >= 0.5 ? "yes" : "no"
  const best = betterSide(yes, quote, spec)
  const isCheap = (side: Side, edge: number): boolean =>
    best?.side === side && best.edge >= edge
  const holds =
    previous !== null &&
    (isCheap(previous, HOLD.edge) || Math.abs(yes - 0.5) < HOLD.odds)
  const side =
    best && best.edge >= THRESHOLDS.minEdge
      ? best.side
      : holds
        ? previous
        : finish
  const worth = oddsFor(side) * PRICE_ONE
  // Nobody knows yet how far off unproven odds are. The price to buy at must then be good by Kalshi's odds too.
  const sure = proven ? worth : Math.min(worth, marketWorth(side, quote))

  const isFresh =
    quote !== null && Math.abs(quoteAge(quote, now)) <= THRESHOLDS.maxQuoteAgeMs
  const needed = isFresh ? neededEdge(oddsError) : Infinity
  // Odds that have done worse than Kalshi's price are no ground to buy or sell at any price.
  const isReliable = Number.isFinite(needed) && !(modelWeight < 0)
  return {
    finish,
    finishOdds: oddsFor(finish),
    side,
    odds: oddsFor(side),
    edge: offer(side, yes, quote, spec)?.edge ?? null,
    buyUpTo: isReliable ? highestPrice(side, sure, needed, spec) : null,
    sellFrom: isReliable ? lowestSale(side, worth, spec) : null,
    proven,
    basis: basisOf(inputs, finish, oddsFor(finish), proven),
  }
}

/** Where the odds of `finish` come from, and how far they can be relied on. */
function basisOf(
  { quote, fair, modelWeight, oddsError }: PlanInputs,
  finish: Side,
  odds: number,
  proven: boolean
): Basis {
  const chance = (yes: number | null): number | null =>
    !isChance(yes) ? null : finish === "yes" ? yes : 1 - yes
  const known = {
    ktrader: chance(fair?.yes ?? null),
    kalshi: chance(quote && impliedOdds(quote)),
    weight: modelWeight,
  }
  const nothing = { low: null, high: null }
  // Without Kalshi's price nothing was weighed, so a weight of 0 says nothing about past results.
  if (known.kalshi === null)
    return { ...known, ...nothing, confidence: "unknown" }
  if (modelWeight < 0) return { ...known, ...nothing, confidence: "against" }
  if (!proven) return { ...known, ...nothing, confidence: "unproven" }
  if (oddsError === null || !(oddsError >= 0))
    return { ...known, ...nothing, confidence: "unknown" }

  const margin = THRESHOLDS.minErrors * oddsError
  const low = Math.max(0, odds - margin)
  const high = Math.min(1, odds + margin)
  const isInside = low <= known.kalshi && known.kalshi <= high
  return { ...known, low, high, confidence: isInside ? "margin" : "backed" }
}

/** What `side` is worth by Kalshi's odds. Nothing when there are none. */
function marketWorth(side: Side, quote: Quote | null): number {
  const yes = quote && impliedOdds(quote)
  if (yes === null) return 0
  return (side === "yes" ? yes : 1 - yes) * PRICE_ONE
}

/** The lowest price the market accepts that brings in at least `worth` after the fee. Null when none does. */
function lowestSale(
  side: Side,
  worth: number,
  { bands, fees }: MarketSpec
): Price | null {
  const valid = side === "yes" ? bands : mirrorBands(bands)
  let lowest = snapUp(worth, valid)
  while (
    lowest !== null &&
    lowest - feePerContract(lowest, fees, "taker") < worth
  )
    lowest = tickUp(lowest, valid)
  return lowest
}
