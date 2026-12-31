/**
 * The coins in the bar at the top: what each costs, what its open 15-minute contract costs
 * on Kalshi, and how likely ktrader thinks UP is. The browser reads Bitcoin by itself, so
 * for the others, and until its own prices are there, the server is asked (`load.ts`).
 */
import type { Price } from "@ktrader/core"
import { decisionsOf } from "@ktrader/core/records/decisions"
import { TESTED_SERIES } from "@ktrader/kalshi/coins"

export interface CoinNow {
  /** Kalshi's series: "KXETH15M". */
  series: string
  /** "ETH". */
  id: string
  /** "Ethereum". */
  name: string
  /** In dollars. Null when no source has answered. */
  price: number | null
  /** The best prices of YES, which is UP. Null without a contract or without an offer. */
  bid: Price | null
  ask: Price | null
  /** How likely UP is by ktrader's newest odds, 0 to 1. Null when it has none for this contract. */
  up: number | null
}

/** The 15-minute series of the bar, Bitcoin's first. */
export const BAR_SERIES = TESTED_SERIES.filter(({ minutes }) => minutes === 15)

type Turns = Parameters<typeof decisionsOf>[1]["turns"]

/** How likely UP is by the newest look that a bot had at this contract. */
export function upOdds(ticker: string, turns: Turns): number | null {
  const newest = decisionsOf(ticker, {
    ...{ turns, log: [], everyMs: null, leg: null },
  }).findLast(({ side, odds }) => side !== null && odds !== null)
  if (!newest || newest.odds === null) return null
  return newest.side === "yes" ? newest.odds : 1 - newest.odds
}

export interface Prediction {
  side: "yes" | "no"
  /** 0.5 to 1 of the side that is more likely. */
  odds: number | null
  /** What one contract of that side costs now. */
  price: Price | null
}

/** The side that ktrader thinks is more likely. Without its odds, UP and its price. */
export function predictionOf({
  up,
  bid,
  ask,
}: Pick<CoinNow, "up" | "bid" | "ask">): Prediction {
  if (up === null || up >= 0.5) return { side: "yes", odds: up, price: ask }
  return { side: "no", odds: 1 - up, price: bid === null ? null : 10_000 - bid }
}
