import type { ScoreInputs } from "../decide"
import type { Micros } from "../units"

/** The whole Kelly stake, in hundredths of a percent. */
export const KELLY_ONE = 10_000

/** The two sizes there were before the share could be typed. Settings saved then still hold these names. */
export const RISK_PROFILES = { careful: 500, standard: 1_000 } as const

export type RiskProfile = keyof typeof RISK_PROFILES

/** What the suggested sizes go by. All of it is the person's own choice. */
export interface Sizing {
  /** Money set aside for trading. */
  bankroll: Micros
  /**
   * The share of the Kelly stake in hundredths of a percent, or the name of an older
   * size. `KELLY_ONE` is the whole stake. More than that bets more than the stake.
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
 * The most that one suggestion can cost. A trade that cannot lose would get this
 * much. It is never more than the bankroll: a share above the whole Kelly stake
 * asks for more, and there is no more money to spend.
 */
export function mostOnOneTrade(sizing: Sizing): Micros {
  const { bankroll, kellyShare, maxTrade } = sizesOf(sizing)
  return Math.min(
    Math.round(bankroll * kellyShare),
    maxTrade ?? Infinity,
    bankroll
  )
}
