/** ktrader's odds next to Kalshi's, and whether the gap is worth paying for. */
import type { Side } from "./market"
import type { Price } from "./units"

/** Our own probability, from the Bitcoin price, the strike, the time left and recent volatility. Kalshi's price is not an input. */
export interface FairValue {
  ticker: string
  /** Time of the Bitcoin reading behind it. */
  ts: number
  /** The same by our own clock: see `IndexTick`. */
  provenTs?: number
  /** Probability that YES wins, 0 to 1. */
  yes: number
  /** Where the settlement average is expected to land, in index dollars. */
  expected: number
  /** One standard deviation of that average, in index dollars. */
  sd: number
  /** Distance from the strike in standard deviations. */
  z: number
}

export type NoTradeReason =
  | "fair_price"
  | "unproven"
  | "no_quote"
  | "wide_spread"
  | "stale_data"
  /** The price model has no numbers for the market's coin, or nobody knows what the market is about: see `modelProblem`. */
  | "no_model"
  | "just_opened"
  | "closing"
  | "news_window"
  /** Worth it, but the bankroll and the limits do not pay for a hundredth of a contract. */
  | "no_room"

export type Verdict =
  | {
      kind: "trade"
      side: Side
      /** What that side costs now. */
      price: Price
      /** The most that is still worth paying. */
      maxPrice: Price
      /** Expected profit per contract after the fee, in price units (100 = 1¢). */
      edge: number
      /** To the hundredth, and at least one hundredth. */
      contracts: number
    }
  | { kind: "wait"; reason: NoTradeReason }

export interface Score {
  ticker: string
  ts: number
  /** ktrader's own odds of YES. */
  model: number | null
  /** Kalshi's implied odds of YES. */
  market: number | null
  /**
   * Kalshi's odds, moved towards ktrader's as far as results have backed those up.
   * Verdicts use this one, so odds that have not beaten Kalshi's price cannot trigger a trade.
   */
  blended: number | null
  /** The share of the gap between the two that counts: 0 ignores ktrader's odds, 1 follows them. Below 0 they have misled. */
  modelWeight: number
  /** Expected profit per contract after the fee if bought at market now, in price units. */
  edgeYes: number | null
  edgeNo: number | null
  verdict: Verdict
}
