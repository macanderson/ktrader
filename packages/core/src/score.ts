/** ktrader's odds next to Kalshi's, and whether the gap is worth paying for. */
import type { Side } from "./market"
import type { Price } from "./units"

/** Our own probability, from the Bitcoin price, the strike, the time left and recent volatility. Kalshi's price is not an input. */
export interface FairValue {
  ticker: string
  ts: number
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
  | "just_opened"
  | "closing"
  | "news_window"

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
   * The two combined, weighted by how well each has actually predicted. Verdicts
   * use this one, so a model that has not beaten Kalshi's price cannot trigger a trade.
   */
  blended: number | null
  /** Weight the model's disagreement currently gets, 0 (ignore it) to 1 (trust it fully). */
  modelWeight: number
  /** Expected profit per contract after the fee if bought at market now, in price units. */
  edgeYes: number | null
  edgeNo: number | null
  verdict: Verdict
}
