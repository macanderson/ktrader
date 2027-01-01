/**
 * The order of strategies on one contract type, also of those without K scores. The
 * Strategies page (`apps/web/components/strategies/shelf.ts`) and `strategies_list`
 * (`apps/web/server/capabilities/strategies.ts`) both sort by it.
 */
import { byKProfit, type KScores } from "../account"
import { MIN_DAYS } from "../sim/stats"
import type { Average } from "./compare"

export interface Ranked {
  scores: KScores | null
  /** What its test made on one contract. Null without a test or without a trade. */
  each: Average | null
}

/** 0: has scores. 1: traded on enough days for its average to say something. 2: the rest. */
const tierOf = ({ scores, each }: Ranked): 0 | 1 | 2 =>
  scores !== null ? 0 : each !== null && each.days >= MIN_DAYS ? 1 : 2

/**
 * Best first: by K scores, then by what one contract made. 0 for two that traded on too few
 * days: an average of a few trades can be anything, so it gives no place.
 */
export function byRank(a: Ranked, b: Ranked): number {
  const tier = tierOf(a)
  if (tier !== tierOf(b)) return tier - tierOf(b)
  if (a.scores && b.scores) return byKProfit(a.scores, b.scores)
  return tier === 1 && a.each && b.each ? b.each.net - a.each.net : 0
}
