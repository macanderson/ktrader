/**
 * The 15-minute contracts of the bar at the top: what each coin costs, what its open
 * contract costs on Kalshi, and how likely UP is. The browser reads Bitcoin by itself, so
 * for the others, and until its own prices are there, the server is asked (`load.ts`).
 * `open-markets.ts` makes the list under the bar's chip from them.
 */
import type { Price } from "@ktrader/core"
import { decisionsOf } from "@ktrader/core/records/decisions"
import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"

export interface CoinNow {
  /** Kalshi's series: "KXETH15M". */
  series: string
  /** "ETH". */
  id: string
  /** "Ethereum". */
  name: string
  /** In dollars. Null when no source has answered. */
  price: number | null
  /** When the contract that the rest is about closes. Null while none is open. */
  closeTs: number | null
  /** The best prices of YES, which is UP. Null without a contract or without an offer. */
  bid: Price | null
  ask: Price | null
  /** Kalshi's prices could not be read just now, so nobody knows whether there is an offer. */
  isUnread: boolean
  /** How likely UP is, 0 to 1. Null when nobody has odds for this contract. */
  up: number | null
  /** Whose odds `up` is. Kalshi's price stands in for Bitcoin while ktrader has none of its own. */
  by: "ktrader" | "kalshi"
}

/** Every 15-minute series that is followed, Bitcoin's first. */
export const BAR_SERIES = UPDOWN_SERIES.filter(({ minutes }) => minutes === 15)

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

/** What one contract of each side costs now. Null where nobody offers it. */
export const costsOf = ({
  bid,
  ask,
}: Pick<CoinNow, "bid" | "ask">): Record<"yes" | "no", Price | null> => ({
  yes: ask,
  no: bid === null ? null : 10_000 - bid,
})

/** The side that is more likely. Without odds, UP and its price. */
export function predictionOf({
  up,
  ...quote
}: Pick<CoinNow, "up" | "bid" | "ask">): Prediction {
  const { yes, no } = costsOf(quote)
  return up === null || up >= 0.5
    ? { side: "yes", odds: up, price: yes }
    : { side: "no", odds: 1 - up, price: no }
}
