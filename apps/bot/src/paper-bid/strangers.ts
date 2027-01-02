/**
 * What happens to a stranger's new best bid in a book that the rule wants to bid in: how soon it
 * is topped, and who would have had the next seller. Our paper bid is not in the public book, so
 * every best bid there is a stranger's and none of them answers us. Pure.
 *
 * A side of a level is wanted while the rule picks a bid for it, and a best bid is new when the
 * best price of that side gets better, also if it does so at a price it had before. A seller is a
 * trade, or an offer that comes down to the bid's price. A watch is over when both are known.
 * Else it ends with the reason that takes our own bids out, and `next` or `toppedMs` stays null.
 */
import { opposite } from "@ktrader/core"
import type { Book, Print, Side } from "@ktrader/core"

import type { BidEvent, EndReason, StrangerBid } from "./records"
import { isCrossed, keyOf, offeredTo } from "./rule"

const SIDES = ["yes", "no"] as const

interface Watch extends Omit<StrangerBid, "type" | "endedTs"> {
  /** Infinity while it is watched. */
  untilTs: number
}

export class Strangers {
  private watches: Watch[] = []
  private readonly wanted = new Set<string>()
  /** The best price of each side of each level when its book was last seen, in that side's terms. */
  private readonly best = new Map<string, number | null>()

  constructor(private readonly write: (event: BidEvent) => void) {}

  want(of: { ticker: string; side: Side }, isWanted: boolean): void {
    if (isWanted) this.wanted.add(keyOf(of))
    else this.wanted.delete(keyOf(of))
  }

  hearBook(book: Book, isAnew: boolean): void {
    if (isCrossed(book)) return
    const { ticker, ts } = book
    // Nobody can say when what is new in a book sent anew came.
    for (const watch of isAnew ? [] : this.watching(ticker, ts))
      if (watch.next === null && offeredTo(watch, book) > 0)
        this.sold(watch, "it", "offer", ts)
    for (const side of SIDES) {
      const key = keyOf({ ticker, side })
      const top = side === "yes" ? book.bids[0] : book.asks[0]
      const price = !top
        ? null
        : side === "yes"
          ? top.price
          : opposite(top.price)
      const before = this.best.get(key)
      this.best.set(key, price)
      if (isAnew || before === undefined || !top || price === null) continue
      if (before !== null && price <= before) continue
      for (const watch of this.watching(ticker, ts))
        if (watch.side === side && price > watch.price)
          watch.toppedMs ??= ts - watch.ts
      if (this.wanted.has(key))
        this.watches.push({
          ticker,
          side,
          ts,
          price,
          qty: top.qty,
          toppedMs: null,
          next: null,
          nextMs: null,
          nextBy: null,
          reason: null,
          isIncomplete: false,
          untilTs: Infinity,
        })
    }
    this.writeKnown()
  }

  hearTrade(print: Print): void {
    if (print.block) return
    const side = print.taker === "yes" ? "no" : "yes"
    const paid = side === "yes" ? print.price : opposite(print.price)
    for (const watch of this.watching(print.ticker, print.ts))
      if (watch.side === side && watch.next === null && print.ts > watch.ts)
        this.sold(
          watch,
          paid > watch.price ? "better" : "it",
          "trade",
          print.ts
        )
    this.writeKnown()
  }

  /** Ends the watches of the tickers that `of` picks. Late trades until `ts` still count. */
  pull(reason: EndReason, ts: number, of: (ticker: string) => boolean): void {
    for (const key of this.wanted)
      if (of(key.slice(0, key.indexOf(" ")))) this.wanted.delete(key)
    const isHole = reason === "stale_data" || reason === "missed_messages"
    for (const watch of this.watches) {
      if (!of(watch.ticker) || watch.untilTs !== Infinity) continue
      watch.untilTs = ts
      watch.reason = reason
      watch.isIncomplete = isHole
    }
  }

  /** Writes down the watches that ended before `beforeTs`. */
  finish(beforeTs: number): void {
    this.writeThose((watch) => watch.untilTs < beforeTs)
  }

  private watching(ticker: string, ts: number): Watch[] {
    return this.watches.filter(
      (watch) =>
        watch.ticker === ticker && !watch.isIncomplete && ts <= watch.untilTs
    )
  }

  private sold(
    watch: Watch,
    next: "it" | "better",
    by: "trade" | "offer",
    ts: number
  ): void {
    watch.next = next
    watch.nextBy = by
    watch.nextMs = ts - watch.ts
  }

  private writeKnown(): void {
    this.writeThose((watch) => watch.toppedMs !== null && watch.next !== null)
  }

  private writeThose(isOver: (watch: Watch) => boolean): void {
    const over = this.watches.filter(isOver)
    if (over.length === 0) return
    this.watches = this.watches.filter((watch) => !over.includes(watch))
    for (const { untilTs, ...watch } of over) {
      const isKnown = watch.toppedMs !== null && watch.next !== null
      this.write({
        type: "stranger",
        ...watch,
        reason: isKnown ? null : watch.reason,
        endedTs: isKnown ? watch.ts + watched(watch) : untilTs,
      })
    }
  }
}

/** How long it took until both were known. */
const watched = (watch: Omit<Watch, "untilTs">): number =>
  Math.max(watch.toppedMs ?? 0, watch.nextMs ?? 0)
