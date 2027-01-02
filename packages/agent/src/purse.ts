/**
 * The money of one turn: what its answers cost, and what counts against its limit.
 *
 * The two differ once nobody says what an answer cost, because `claude.ts` has no price for
 * its model or because it broke off. The sum is unknown from then on. The limit still has to
 * end the turn, so such an answer counts as what its tokens cost at the dearest price that is
 * known here.
 */
import { assumedCost, type TokensUsed } from "./claude"

export interface Purse {
  readonly limitUsd: number
  /** What counts against the limit. */
  readonly spentUsd: number
  /** The most that one answer counted so far. */
  readonly dearestUsd: number
  /** What the answers cost together. Null once nobody said it of one. */
  readonly costUsd: number | null
  /** Takes one answer in, and says what it counts. */
  pay(answer: {
    model: string
    costUsd: number | null
    used: TokensUsed
    /** What came on top of the tokens, such as the price of a search on the web. */
    feesUsd?: number
  }): number
}

export function openPurse(limitUsd: number): Purse {
  let spentUsd = 0
  let dearestUsd = 0
  let costUsd: number | null = 0
  return {
    limitUsd,
    get spentUsd() {
      return spentUsd
    },
    get dearestUsd() {
      return dearestUsd
    },
    get costUsd() {
      return costUsd
    },
    pay({ model, costUsd: cost, used, feesUsd = 0 }) {
      const counts = (cost ?? assumedCost(model, used)) + feesUsd
      spentUsd += counts
      dearestUsd = Math.max(dearestUsd, counts)
      costUsd = costUsd === null || cost === null ? null : costUsd + counts
      return counts
    },
  }
}
