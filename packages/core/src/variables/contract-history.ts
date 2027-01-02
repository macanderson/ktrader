/** What is remembered of what a contract says of itself, each piece with its time, like the rest in `history.ts`. */
import type { MarketEvent, MarketFacts } from "./events"
import { lastWhere } from "./history"

/** What was known of a market's own facts, and when. */
export class FactsHistory {
  /** Oldest first. */
  private readonly known: { ts: number; facts: MarketFacts }[] = []

  /** False when it says what is known already. */
  add(event: Extract<MarketEvent, { type: "facts" }>): boolean {
    // Nothing is dated after it arrived.
    const ts = Math.min(event.ts, event.seenTs)
    const at = lastWhere(this.known, (one) => one.ts <= ts)
    const before = this.known[at]
    if (before && JSON.stringify(before.facts) === JSON.stringify(event.facts))
      return false
    this.known.splice(at + 1, 0, { ts, facts: event.facts })
    return true
  }

  at(ts: number): MarketFacts | null {
    return (
      this.known[lastWhere(this.known, (one) => one.ts <= ts)]?.facts ?? null
    )
  }
}
