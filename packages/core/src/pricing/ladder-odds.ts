/**
 * The odds that the hourly ladder gives the strike of a 15-minute contract.
 *
 * The 15-minute contract that closes on the hour and the price levels of that hour
 * (the ladder) settle on the same number. The ladder is quoted at fixed levels, the
 * 15-minute contract at the price where its window opened, which lies between two
 * of them. So the ladder has odds of its own for that price: those of the level
 * below and of the level above, joined by how far the strike lies between the two.
 *
 * Nothing here is fitted. A rule reads these odds with `odds: "ladder"` in its entry.
 * Each step is the one the rule was tested with, so change none of them without
 * testing the rule again.
 */
import { quoteAge } from "../market"
import type { MarketSpec, Quote } from "../market"
import { CENT, PRICE_ONE } from "../units"
import type { Price } from "../units"

/** One price level of a ladder. YES pays when the result ends above `strike`. */
export interface LadderLevel {
  strike: number
  /** Best prices of YES. Null when nobody bids or nobody offers. */
  bid: Price | null
  ask: Price | null
}

/** What the ladder says about one contract's strike at one moment. */
export interface LadderReading {
  /** The odds of YES, 0 to 1. */
  odds: number
  /** How old the older of the two prices is that the odds rest on. Infinity while nothing proves one of them. */
  ageMs: number
}

/** A level whose best prices are this far apart, 6¢, or further says too little about its odds. */
const TOO_WIDE: Price = 6 * CENT
/** Odds closer to 0 or to 1 than this are read as this. A level at the very edge would say "never" or "always". */
const LEAST_ODDS = 0.003

/**
 * The chance that the result ends at or above `strike`, as the ladder prices it.
 *
 * The two levels around the strike decide: the nearest one below it, and the
 * nearest one at or above it. Each says its odds with the middle of its bid and
 * ask. On the scale of log-odds the answer lies between the two, as far along as
 * the strike lies between the levels.
 *
 * Null when a level is missing on either side, or when one of the two has no bid,
 * no ask, or prices 6¢ or more apart. A level further away never stands in for one
 * of the two: its odds are those of another price.
 */
export function ladderOdds(
  strike: number,
  levels: readonly LadderLevel[]
): number | null {
  const around = levelsAround(strike, levels)
  if (around === null) return null
  const { below, above } = around
  const low = middleOdds(below)
  const high = middleOdds(above)
  if (low === null || high === null) return null
  const share = within(
    (strike - below.strike) / (above.strike - below.strike),
    0,
    1
  )
  const joined = (1 - share) * logOdds(low) + share * logOdds(high)
  return 1 / (1 + Math.exp(-joined))
}

/**
 * The nearest level below `strike` and the nearest one at or above it. Null when
 * either is missing. A strike that is no number has no levels around it.
 */
export function levelsAround<Level extends Pick<LadderLevel, "strike">>(
  strike: number,
  levels: readonly Level[]
): { below: Level; above: Level } | null {
  let below: Level | null = null
  let above: Level | null = null
  for (const level of levels)
    if (level.strike < strike) {
      if (below === null || level.strike > below.strike) below = level
    } else if (level.strike >= strike) {
      if (above === null || level.strike < above.strike) above = level
    }
  return below === null || above === null ? null : { below, above }
}

/**
 * The levels of the ladder that settles together with `spec`: the price levels with
 * the same closing time. Empty for a contract that is no 15-minute contract, and for
 * one whose window does not end with a ladder's hour.
 */
export function ladderOf(
  spec: MarketSpec,
  specs: Iterable<MarketSpec>
): MarketSpec[] {
  if (spec.kind !== "updown") return []
  const levels: MarketSpec[] = []
  for (const one of specs)
    if (
      one.kind === "above" &&
      one.closeTs === spec.closeTs &&
      one.floorStrike !== null &&
      one.capStrike === null &&
      !one.floorInclusive
    )
      levels.push(one)
  return levels
}

/**
 * What the ladder says about `spec` right now, from the prices that are known.
 * `specs` are all contracts that are followed, and `quoteOf` gives the last price
 * of one.
 *
 * Null when no ladder closes with this contract, when its strike is not known yet,
 * or when the two levels around the strike cannot be used: see `ladderOdds`.
 */
export function readLadder(
  spec: MarketSpec,
  specs: Iterable<MarketSpec>,
  quoteOf: (ticker: string) => Quote | null | undefined,
  now: number
): LadderReading | null {
  const strike = spec.floorStrike
  if (strike === null) return null
  const around = levelsAround(
    strike,
    ladderOf(spec, specs).map((level) => ({
      strike: level.floorStrike ?? NaN,
      ticker: level.ticker,
    }))
  )
  if (around === null) return null
  const below = quoteOf(around.below.ticker)
  const above = quoteOf(around.above.ticker)
  if (!below || !above) return null
  const odds = ladderOdds(strike, [
    { strike: around.below.strike, bid: below.bid, ask: below.ask },
    { strike: around.above.strike, bid: above.bid, ask: above.ask },
  ])
  return odds === null
    ? null
    : { odds, ageMs: Math.max(quoteAge(below, now), quoteAge(above, now)) }
}

/** The middle of a level's bid and ask as odds, 0 to 1. Null when the level cannot be used. */
function middleOdds({ bid, ask }: LadderLevel): number | null {
  if (bid === null || ask === null) return null
  // Asked this way round, a broken number is no price.
  if (!(bid > 0 && ask > 0 && ask - bid < TOO_WIDE)) return null
  return (bid + ask) / (2 * PRICE_ONE)
}

function logOdds(odds: number): number {
  const kept = within(odds, LEAST_ODDS, 1 - LEAST_ODDS)
  return Math.log(kept / (1 - kept))
}

const within = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, value))
