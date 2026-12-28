/**
 * Share of the suggested size. The full size, a tenth of the Kelly bet and at
 * most 2% of the money on one closing time, is already the most the research
 * supports for odds that still have to prove themselves. So there is no bolder
 * choice than `standard`.
 */
export const RISK_PROFILES = { careful: 0.5, standard: 1 } as const

export type RiskProfile = keyof typeof RISK_PROFILES
