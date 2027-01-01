import type { ScoreInputs } from "../decide"
import { DOLLAR, type Micros } from "../units"

/** The whole Kelly stake, in hundredths of a percent. */
export const KELLY_ONE = 10_000

/** Two shares that have a name. */
export const RISK_PROFILES = { careful: 500, standard: 1_000 } as const

export type RiskProfile = keyof typeof RISK_PROFILES

/** What suggested sizes go by. */
export interface Sizing {
  /** Money set aside for trading. */
  bankroll: Micros
  /**
   * The share of the Kelly stake in hundredths of a percent, or the name of one.
   * `KELLY_ONE` is the whole stake. More than that bets more than the stake.
   */
  risk: number | RiskProfile
  /** A larger trade is cut to this. 0 or left out for no cap. */
  maxTrade?: Micros
}

/** The same as `score` takes it. */
export const sizesOf = ({
  bankroll,
  risk,
  maxTrade = 0,
}: Sizing): Required<
  Pick<ScoreInputs, "bankroll" | "kellyShare" | "maxTrade">
> => ({
  bankroll,
  kellyShare:
    (typeof risk === "number" ? risk : RISK_PROFILES[risk]) / KELLY_ONE,
  maxTrade: maxTrade > 0 ? maxTrade : null,
})

/**
 * What the page sizes its suggestions by: $100 at half of the Kelly stake. Nobody sets it, and no
 * bot goes by it. What a bot buys is set on the Bot page.
 */
export const SUGGESTED_BY: Sizing = {
  bankroll: 100 * DOLLAR,
  risk: KELLY_ONE / 2,
}
