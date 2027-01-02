/** What is remembered of a contract's own facts and of its minute bars, each piece with its time, like the rest in `history.ts`. */
import type { MarketEvent, MarketFacts, MinuteBar } from "./events"
import { lastWhere } from "./history"
import type { Price, Qty } from "../units"

export interface PriceRange {
  high: Price
  low: Price
}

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

  /**
   * Something may have been missed: nothing is known until the market's facts come again, and then from the time that
   * they say. False when nothing was known before.
   */
  lose(): boolean {
    return this.known.splice(0).length > 0
  }

  at(ts: number): MarketFacts | null {
    return (
      this.known[lastWhere(this.known, (one) => one.ts <= ts)]?.facts ?? null
    )
  }
}

const MINUTE_MS = 60_000

/** The minute bars of a market, all of them: one a minute until it closes. */
export class MinuteHistory {
  /** By the end of the minute. */
  private readonly bars = new Map<number, MinuteBar>()
  private readonly ends: number[] = []
  /** The last answer of `range`, which only changes with a new bar. */
  private known: { key: string; range: PriceRange | null } | null = null

  /** False for a second bar of the same minute: the first one counts. */
  add(bar: MinuteBar): boolean {
    if (this.bars.has(bar.endTs)) return false
    this.bars.set(bar.endTs, bar)
    this.ends.splice(
      lastWhere(this.ends, (one) => one < bar.endTs) + 1,
      0,
      bar.endTs
    )
    this.known = null
    return true
  }

  /** The newest whole minute at `ts`, or the one `back` minutes before it. Null when the newest is no longer the newest. */
  at(ts: number, back = 0): MinuteBar | null {
    const end = this.ends[lastWhere(this.ends, (one) => one <= ts)]
    return end === undefined || end <= ts - MINUTE_MS
      ? null
      : (this.bars.get(end - back * MINUTE_MS) ?? null)
  }

  /** The contracts of the `count` newest minutes at `ts`. */
  qty(ts: number, count: number): Qty | null {
    const last = this.at(ts)
    if (!last) return null
    let sum = 0
    for (let back = 0; back < count; back++) {
      const bar = this.bars.get(last.endTs - back * MINUTE_MS)
      if (!bar) return null
      sum += bar.qty
    }
    return sum
  }

  /** The highest and the lowest trade of the minutes after `start`. Null when one is missing or nobody traded. */
  range(ts: number, start: number): PriceRange | null {
    const last = this.at(ts)
    if (!last) return null
    const key = `${last.endTs} ${start}`
    if (this.known?.key !== key)
      this.known = { key, range: this.rangeOf(last.endTs, start) }
    return this.known.range
  }

  private rangeOf(end: number, start: number): PriceRange | null {
    let [high, low] = [-Infinity, Infinity]
    for (let at = end; at > start; at -= MINUTE_MS) {
      const bar = this.bars.get(at)
      if (!bar) return null
      high = Math.max(high, bar.price?.high ?? -Infinity)
      low = Math.min(low, bar.price?.low ?? Infinity)
    }
    return high < low ? null : { high, low }
  }
}
