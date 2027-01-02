/**
 * What a strategy without turns made of a market each minute, for the capture ledger. Such a
 * strategy decides at every look, several times a second, so the bot counts no turns of it.
 * Its notes for studies hold the first look of each minute (`TurnNote` without an `outcome`).
 * That is the moment at which a replay of bars a minute shows a signal: the end of a bar.
 */
import { impliedOdds } from "../market"
import { outcomeOf } from "../records/turn-counts"
import type { KeptTurn, TurnOutcome } from "../records/turn-counts"
import type { TurnNote } from "../records/study-log"
import type { Rule } from "../rule"
import { PRICE_ONE, priceFromCents } from "../units"

const MINUTE = 60_000

/** `turn` is the minute of the look, and `ts` when the look began: the time of a line that it wrote into the signal log. */
export interface KeptLook extends KeptTurn {
  ts: number
}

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
 * Why no side had an edge at prices that the bot could go by: `no_price` of a reading says no
 * more than that. As `whyNever` in `sim/turn-words.ts`: what keeps the rule out whatever its
 * odds are goes before odds that were not there. The fee is not in a note, so a price that only
 * the fee makes too high counts as one to buy at.
 */
function whyNoEdge(
  { entry, filters }: Pick<Rule, "entry" | "filters">,
  { reading, input }: Pick<TurnNote, "reading" | "input">
): TurnOutcome {
  const { bid, ask, quoteAgeMs } = input
  if (bid === null && ask === null && quoteAgeMs === null) return "no_price"
  const isBuyable = reading.sides.some(
    ({ price }) =>
      price !== null &&
      price >= priceFromCents(filters.price.min) &&
      price <= priceFromCents(filters.price.max) &&
      PRICE_ONE - price >= (reading.needed ?? 0)
  )
  if (!isBuyable) return "price"
  return entry.kind === "edge" &&
    entry.odds === "blended" &&
    impliedOdds(input) === null
    ? "spread"
    : "no_odds"
}

/**
 * What one of these looks counts as, in the order of `whyUndecided` (`sim/turn-words.ts`): the
 * rule's own reasons go before what the bot lacked. `bought` says that the rule wanted to buy
 * then, and not that it did. Null for a turn of a strategy that has turns: `bot-turns.ts` keeps those.
 */
export function lookOfNote(
  { ts, leg, ticker, outcome, words, reading, input }: TurnNote,
  rule: Pick<Rule, "maxEntries" | "entry" | "filters">
): KeptLook | null {
  if (outcome !== null) return null
  const own = outcomeOf(reading)
  const hindrance = words === null ? null : (HINDRANCES[words] ?? "not_seen")
  const found = (): TurnOutcome => {
    if (hindrance === "off") return "off"
    if (input.entries >= rule.maxEntries) return "most_buys"
    // It opens nothing beside what it holds.
    if (input.heldQty !== 0) return "paused"
    if (WITHOUT_PRICE.includes(own)) return own
    if (input.openOrders > 0) return "open_order"
    if (hindrance !== null) return hindrance
    return own === "no_price" ? whyNoEdge(rule, { reading, input }) : own
  }
  return { leg, ticker, turn: minuteOf(ts), ts, outcome: found() }
}
