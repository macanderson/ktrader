import { THRESHOLDS } from "../decide"
import type { Micros } from "../units"

/**
 * Share of the suggested size. The full size, a tenth of the Kelly bet and at
 * most 2% of the money on one closing time, is already the most the research
 * supports for odds that still have to prove themselves. So there is no bolder
 * choice than `standard`.
 */
export const RISK_PROFILES = { careful: 0.5, standard: 1 } as const

export type RiskProfile = keyof typeof RISK_PROFILES

/** What the suggested sizes go by. */
export interface Sizing {
  /** Money set aside for trading. */
  bankroll: Micros
  risk: RiskProfile
}

/** The part of the bankroll that counts for a suggestion. */
export const sizingBankroll = ({ bankroll, risk }: Sizing): Micros =>
  Math.floor(bankroll * RISK_PROFILES[risk])

/** The largest share of it on one closing time. Only the dearer contracts get that much. */
const LARGEST_STAKE = Math.max(...THRESHOLDS.maxStake.map(({ share }) => share))

/** The most that all suggestions with the same closing time put at risk together. */
export const mostAtRisk = (sizing: Sizing): Micros =>
  Math.round(sizingBankroll(sizing) * LARGEST_STAKE)
