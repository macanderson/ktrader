/**
 * What a rule with a pace of its own (`Rule.pace`) sees beside every other rule: the live
 * market. Both arms of a test see it in the same way, so that only their pace differs.
 */
import type { MarketView, Rule } from "@ktrader/core"
import { withoutPrices } from "@ktrader/core/sim/turn-words"

import type { LiveInputs, Trigger } from "./live-inputs"

/**
 * The oldest price that such a rule goes by, where the owner set no limit. Kalshi proves a
 * quiet price fresh about once a second, so this is a feed that has stopped.
 */
export const OLDEST_PRICE_MS = 5_000

/** What the trader needs of `LiveInputs`. */
export type LiveSource = Pick<LiveInputs, "marketOf" | "triggerOf">

/**
 * The market with what the live feed brought. Its prices are left out while the whole book is
 * not known exactly, or while nobody can say that the price still holds: the rule then sends
 * nothing, takes back nothing and sells nothing, and its turn stays open.
 */
export function pacedView(
  view: MarketView,
  source: LiveSource,
  oldestMs: number | null
): MarketView {
  const live = source.marketOf(view.spec.ticker, view.ts)
  const isKnown =
    live.book !== null && view.quoteAgeMs <= (oldestMs ?? OLDEST_PRICE_MS)
  return { ...(isKnown ? view : withoutPrices(view)), live }
}

export const isPaced = (rule: Pick<Rule, "pace">): boolean =>
  rule.pace !== undefined

/** The event behind a look, as the log of decisions keeps it. */
export const triggerWords = (
  trigger: Trigger | null,
  now: number
): { type: string; agoMs: number } | null =>
  trigger && { type: trigger.type, agoMs: Math.max(0, now - trigger.seenTs) }
