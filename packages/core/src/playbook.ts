/**
 * Several rules side by side, of which at most one trades at a time.
 *
 * All of them are followed on paper all the time. Before a window opens, the one
 * with the best outlook under the market conditions of that moment gets to trade
 * it. A rule starts without trust, earns it with its own results and loses it
 * again. While none has earned enough, nobody trades.
 */
import type { Rule } from "./rule"

export interface PlaybookRule {
  id: string
  name: string
  rule: Rule
}

/** What to expect of one rule under the conditions of the moment. */
export interface Standing {
  ruleId: string
  /** Windows it has traded in so far. */
  results: number
  /** Expected profit per contract after fees, in price units, and one standard deviation of doubt about it. */
  edge: number
  doubt: number
  /** Chance that the edge is above zero, 0 to 1. */
  chance: number
}

export interface Choice {
  /** Null when no rule has earned enough trust. */
  ruleId: string | null
  /** Part of its full size the rule may trade, 0 to 1. It grows with the evidence. */
  share: number
  /** Every rule, the best outlook first. */
  standings: Standing[]
}
