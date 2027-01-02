/**
 * What a strategy without turns made of a market each minute, for the capture ledger. Such a
 * strategy decides at every look, several times a second, so the bot counts no turns of it.
 * Its notes for studies hold the first look of each minute (`TurnNote` without an `outcome`).
 * That is the moment at which a replay of bars a minute shows a signal: the end of a bar.
 */
import { outcomeOf } from "../records/turn-counts"
import type { KeptTurn, TurnOutcome } from "../records/turn-counts"
import type { TurnNote } from "../records/study-log"
import type { Rule } from "../rule"

const MINUTE = 60_000

/** Names a look: the minute that it began. Stands in `KeptTurn.turn`. */
export const minuteOf = (ts: number): number => Math.floor(ts / MINUTE) * MINUTE

/** What kept the bot from deciding, by `TurnNote.words` of such a look (`keepSample` in apps/bot/src/trader.ts). */
const HINDRANCES: Readonly<Record<string, TurnOutcome>> = {
  closing_only: "off",
  no_odds: "no_odds",
  no_strike: "no_strike",
  no_price: "no_price",
  old_price: "old_price",
  exchange: "exchange",
}

/** Filters that need no price. They keep the rule out whatever the bot lacked. */
const WITHOUT_PRICE: readonly TurnOutcome[] = ["early", "late", "news", "hours"]

/**
 * What one of these looks counts as, in the order of `whyUndecided` (`sim/turn-words.ts`): the
 * rule's own reasons go before what the bot lacked. `bought` says that the rule wanted to buy
 * then, and not that it did. Null for a turn of a strategy that has turns: `bot-turns.ts` keeps those.
 */
export function lookOfNote(
  { ts, leg, ticker, outcome, words, reading, input }: TurnNote,
  { maxEntries }: Pick<Rule, "maxEntries">
): KeptTurn | null {
  if (outcome !== null) return null
  const own = outcomeOf(reading)
  const hindrance = words === null ? null : (HINDRANCES[words] ?? "not_seen")
  const found = (): TurnOutcome => {
    if (hindrance === "off") return "off"
    if (input.entries >= maxEntries) return "most_buys"
    // It opens nothing beside what it holds.
    if (input.heldQty !== 0) return "paused"
    if (WITHOUT_PRICE.includes(own)) return own
    if (input.openOrders > 0) return "open_order"
    return hindrance ?? own
  }
  return { leg, ticker, turn: minuteOf(ts), outcome: found() }
}
