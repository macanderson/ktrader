/** Builders for tests and made-up markets. Nothing in here was learned from a real result. */
import { PARTS } from "./trust"
import type { Learned } from "./trust"

const DAY = 86_400_000
/** So many results that what was assumed before them no longer matters. */
const PLENTY = 1e6

/**
 * What a month of results before `ts` looks like after which our own odds get
 * this share of the say, give or take one standard error, for all of a contract's life.
 */
export function learnedWith(share: number, error: number, ts: number): Learned {
  const day = Math.floor(ts / DAY)
  const [weight, pull] = [PLENTY, share * PLENTY]
  const evidence = { weight, pull, luck: (error * PLENTY) ** 2 }
  const nothing = { weight: 0, pull: 0, luck: 0 }
  return {
    first: day - 30,
    day,
    before: PARTS.map(() => evidence),
    today: PARTS.map(() => nothing),
  }
}
