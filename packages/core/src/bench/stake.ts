/** Where the stake of one leg stands now, from what the bot that trades it says of its run. */
import type { EdgeStatus } from "../bot"
import { growsFrom, type PlanMarket, stakeShares } from "../plan-legs"

export interface BenchStake {
  /** The share of a whole stake that one trade gets now. Null while the bot does not say. */
  now: number | null
  /** The share that the plan gives it. 1 is the whole stake. */
  began: number
  /** Why it stands there, in the words of the bot. Null when the bot gives none. */
  why: string | null
}

/** What the run says of the strategy: `LegStatus`, or the same for a run of one rule. */
export interface ToldOfStake {
  markets: readonly PlanMarket[]
  /** Null: the size in the rule counts, and no result moves it. Left out by a bot that does not say. */
  edge?: EdgeStatus | null
}

const isSame = (one: PlanMarket, other: PlanMarket): boolean =>
  one.series === other.series &&
  one.share === other.share &&
  one.grows === other.grows

/**
 * @param told Null while no run trades this market. A run that trades it with another share
 *   than the plan says nothing about the stake of the plan.
 */
export function benchStakeOf(
  market: PlanMarket,
  told: ToldOfStake | null
): BenchStake {
  const { share: began } = market
  const unknown: BenchStake = { now: null, began, why: null }
  if (!told?.markets.some((one) => isSame(one, market))) return unknown
  const { edge } = told
  if (edge === undefined) return unknown
  if (edge === null) return { now: began, began, why: null }
  if (!edge.follows) return { now: began, began, why: edge.sentence }
  // A strategy has one reading, of its first market that grows, or of a whole stake when none
  // does (`LegStatus`). It is no answer for a market that began elsewhere.
  const first = told.markets.find((one) => growsFrom(one) < 1)
  const readFrom = first ? growsFrom(first) : 1
  if (growsFrom(market) !== readFrom) return unknown
  const shares = stakeShares(market, edge.share)
  return { now: shares.edge * shares.share, began, why: edge.sentence }
}
