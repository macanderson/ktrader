/**
 * What a rule makes of a sum of money.
 *
 * A backtest says what one contract earned on average. This says it in dollars:
 * an account starts with a sum, every trade is sized the way the bot sizes it,
 * and each result goes back into the account before the next trade is sized.
 */
import type { BotMoney } from "./money"
import { DOLLAR } from "./units"
import type { Micros } from "./units"

export interface AccountSettings {
  /** What the account starts with. */
  start: Micros
  /** How a trade is sized: the bot's own settings. */
  money: Pick<BotMoney, "sizing" | "minTrade" | "maxTrade">
  /**
   * The most contracts one order buys: about what the best price offers. Null for
   * no bound. Then an order stops only where its fee can no longer be worked out
   * exactly, at about half a million contracts.
   */
  mostContracts: number | null
}

/**
 * A hundred dollars, half of the Kelly stake, no smallest and no largest trade.
 * An order stops at two thousand contracts, so that the account does not grow
 * past what a market can fill at the price it shows.
 */
export const DEFAULT_ACCOUNT: AccountSettings = {
  start: 100 * DOLLAR,
  money: {
    sizing: { kind: "kelly", fraction: 0.5 },
    minTrade: 0,
    maxTrade: null,
  },
  mostContracts: 2_000,
}

/** One New York month of the account. */
export interface AccountMonth {
  /** As "2026-11". */
  month: string
  /** What the account was worth when the month began and when it ended. */
  start: Micros
  end: Micros
  trades: number
}

/**
 * What the same days could have brought in another order. A day that is drawn
 * again trades in the account as it stands by then: every order gets the size
 * that the same settings give it there, and none is larger than `mostContracts`.
 */
export interface AccountRange {
  /** How many times the days were drawn again. */
  paths: number
  /** What the account ended with in the worst twentieth, the middle and the best twentieth of them. */
  low: Micros
  middle: Micros
  high: Micros
  /** The share of them that ended above the start. */
  profitable: number
}

export interface AccountResult {
  settings: AccountSettings
  /** What the account was worth at the end. `end - settings.start` is the profit. */
  end: Micros
  lowest: Micros
  highest: Micros
  /**
   * The deepest fall from a high point, in money and as a share of that high
   * point. The two need not be the same fall: an account that has grown falls
   * further in money.
   */
  worstFall: Micros
  worstFallShare: number
  /** Days from the first market to the last, and days with a trade. */
  days: number
  tradingDays: number
  trades: number
  /**
   * Orders cut down to `mostContracts`, and trades left out because the account
   * could not pay for one contract: the stake was too small for one, or the cash
   * at hand was. A rule that looks again and again counts once until it gets in.
   * A rule that buys in turns counts every turn. An order is in one of the three
   * counts at most: left out, or else cut to the cash, or else cut to the bound.
   */
  capped: number
  skipped: number
  /** Orders made smaller because the cash at hand did not pay for all of the stake. Missing in results from before it was counted. */
  trimmed?: number
  fees: Micros
  /** Growth in an average month of 30 days as a share: 0.25 is 25%. Null with fewer than two days. */
  monthlyGrowth: number | null
  byMonth: AccountMonth[]
  /** What the account was worth over time, thinned to a few hundred points. */
  curve: { ts: number; worth: Micros }[]
  /** Null while there are too few days to draw again. */
  range: AccountRange | null
}
