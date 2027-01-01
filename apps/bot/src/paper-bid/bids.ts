/**
 * Our bids on paper, and what the real tape would have filled of them. Pure.
 *
 * A bid is filled by public trades alone, and only by those that had to reach it:
 * - A trade at a worse price for its sender than ours came past us, so we had it first.
 * - A trade at exactly our price first serves the contracts that stood there before us.
 *   What is left over is ours. Whoever joined later stands behind us.
 *
 * Nobody can see whether a contract that leaves our price stood ahead of us or behind,
 * so `ahead` falls by trades alone. That can only count too few fills.
 */
import { opposite } from "@ktrader/core"
import type { Book, Price, Print, Qty, Side } from "@ktrader/core"

import { MOST } from "./rule"
import type { NoBid } from "./rule"

/** An order and a cancel need this long to the exchange. Trades until then still count. */
export const ON_THE_WAY = 500
/** A trade can be told this much later than it was made. */
const LATE_TRADE = 3_000

export type EndReason =
  | NoBid
  | "moved"
  | "filled"
  | "stale_data"
  | "missed_messages"
  | "not_trading"
  | "closing"
  | "stopped"
  /** The program ended without a word. What traded afterwards is not known. */
  | "restart"

/** Prices named `bid`, `ask` and `tradePrice` are YES prices, `price` is that of `side`. */
export type BidLine =
  | {
      type: "placed" | "refused"
      id: string
      ticker: string
      side: Side
      price: Price
      qty: Qty
      /** When it reached the book, by Kalshi's clock. */
      ts: number
      /** The minute it was judged by, and the best prices at its end. */
      minuteTs: number
      minuteBid: Price | null
      minuteAsk: Price | null
      /** Our chance that `side` wins. */
      value: number
      /** The best prices when it reached the book. A refused one met an offer. */
      bid: Price | null
      ask: Price | null
      /** Contracts that stood at our price before us. */
      ahead: Qty
      /** The bid that this one takes the place of. */
      replaces: string | null
    }
  | {
      type: "fill"
      id: string
      ticker: string
      side: Side
      ts: number
      tradeId: string
      tradePrice: Price
      price: Price
      qty: Qty
      by: "through" | "at_price"
    }
  | {
      type: "ended"
      id: string
      ts: number
      reason: EndReason
      /** What stood ahead of us and was not traded. This and the next three are null after a restart: nobody counted to the end. */
      ahead: Qty | null
      tradedAt: Qty | null
      tradedThrough: Qty | null
      /** The most that others offered at our price or below. They would have sold to us, yet no trade shows it, so it is no fill. */
      offered: Qty | null
      filled: Qty
      /** Trades may be missing: the line to Kalshi had a hole. */
      isIncomplete: boolean
    }

export interface Wanted {
  ticker: string
  side: Side
  price: Price
  value: number
  minuteTs: number
  minuteBid: Price | null
  minuteAsk: Price | null
}

interface OpenBid extends Wanted {
  id: string
  qty: Qty
  fromTs: number
  untilTs: number
  reason: EndReason
  ahead: Qty
  tradedAt: Qty
  tradedThrough: Qty
  offered: Qty
  filled: Qty
  isIncomplete: boolean
}

const keyOf = ({ ticker, side }: { ticker: string; side: Side }): string =>
  `${ticker} ${side}`

export class PaperBids {
  private open: OpenBid[] = []
  private readonly coming = new Map<
    string,
    Wanted & { dueTs: number; replaces: string | null }
  >()
  /** Filled of each side of each level. An event has one close, so this is a day's. */
  private readonly filled = new Map<string, Qty>()

  constructor(private readonly write: (line: BidLine) => void) {}

  /** Goes on from the lines of an earlier start: the limit of a day holds over it. */
  restore(lines: readonly BidLine[], now: number): void {
    const left = new Set<string>()
    for (const line of lines) {
      if (line.type === "placed") left.add(line.id)
      else if (line.type === "ended") left.delete(line.id)
      else if (line.type === "fill") this.count(keyOf(line), line.qty)
    }
    for (const id of left) {
      const fills = lines.filter((x) => x.type === "fill" && x.id === id)
      this.write({
        type: "ended",
        id,
        ts: now,
        reason: "restart",
        ahead: null,
        tradedAt: null,
        tradedThrough: null,
        offered: null,
        filled: fills.reduce(
          (sum, x) => sum + (x.type === "fill" ? x.qty : 0),
          0
        ),
        isIncomplete: true,
      })
    }
  }

  /** What one side of one level shall be from now on: a bid, or none and why. */
  want(
    of: { ticker: string; side: Side },
    wanted: Wanted | EndReason,
    now: number
  ): void {
    const key = keyOf(of)
    this.coming.delete(key)
    const standing = this.standing().find((bid) => keyOf(bid) === key)
    if (typeof wanted === "string") {
      if (standing) this.end(standing, wanted, now + ON_THE_WAY)
      return
    }
    // The same price keeps its place in line.
    if (standing?.price === wanted.price) return
    if (standing) this.end(standing, "moved", now + ON_THE_WAY)
    if (this.room(key) > 0)
      this.coming.set(key, {
        ...wanted,
        dueTs: now + ON_THE_WAY,
        replaces: standing?.id ?? null,
      })
  }

  /** Takes bids out at once, all of them or those that `of` picks. */
  pull(
    reason: EndReason,
    now: number,
    of: (ticker: string) => boolean = () => true
  ): void {
    for (const [key, { ticker }] of this.coming)
      if (of(ticker)) this.coming.delete(key)
    const isHole = reason === "stale_data" || reason === "missed_messages"
    for (const bid of this.open) {
      if (!of(bid.ticker)) continue
      if (isHole) bid.isIncomplete = true
      if (bid.untilTs === Infinity)
        this.end(bid, reason, isHole ? now : now + ON_THE_WAY)
    }
  }

  /** Lets orders arrive, and writes down those that are over. */
  tick(now: number, bookOf: (ticker: string) => Book | null): void {
    for (const [key, order] of this.coming)
      if (now >= order.dueTs) {
        this.coming.delete(key)
        const book = bookOf(order.ticker)
        // Without a book nobody knows our place in line.
        if (book) this.arrive(key, order, book, now)
      }
    this.finish(now - LATE_TRADE)
  }

  hearTrade(print: Print): void {
    // Block trades are agreed on privately and meet no bid.
    if (print.block) return
    const side = print.taker === "yes" ? "no" : "yes"
    const paid = side === "yes" ? print.price : opposite(print.price)
    for (const bid of this.open) {
      if (bid.ticker !== print.ticker || bid.side !== side) continue
      if (print.ts <= bid.fromTs || print.ts > bid.untilTs) continue
      if (paid > bid.price) continue
      let reaches = print.qty
      if (paid === bid.price) {
        bid.tradedAt += print.qty
        const first = Math.min(bid.ahead, print.qty)
        bid.ahead -= first
        reaches -= first
      } else bid.tradedThrough += print.qty
      const qty = Math.min(reaches, bid.qty - bid.filled, this.room(keyOf(bid)))
      if (qty <= 0) continue
      bid.filled += qty
      this.count(keyOf(bid), qty)
      this.write({
        type: "fill",
        id: bid.id,
        ticker: bid.ticker,
        side,
        ts: print.ts,
        tradeId: print.id,
        tradePrice: print.price,
        price: bid.price,
        qty,
        by: paid === bid.price ? "at_price" : "through",
      })
      if (bid.filled === bid.qty) this.end(bid, "filled", print.ts)
    }
  }

  hearBook(book: Book): void {
    for (const bid of this.standing())
      if (bid.ticker === book.ticker)
        bid.offered = Math.max(bid.offered, offeredTo(bid, book))
  }

  /** Writes down everything at once. For the end of the program. */
  close(now: number): void {
    this.pull("stopped", now)
    this.finish(Infinity)
  }

  private standing(): OpenBid[] {
    return this.open.filter(({ untilTs }) => untilTs === Infinity)
  }

  private room(key: string): Qty {
    return MOST - (this.filled.get(key) ?? 0)
  }

  private count(key: string, qty: Qty): void {
    this.filled.set(key, (this.filled.get(key) ?? 0) + qty)
  }

  private end(bid: OpenBid, reason: EndReason, ts: number): void {
    bid.untilTs = ts
    bid.reason = reason
  }

  private arrive(
    key: string,
    {
      dueTs: _,
      replaces,
      ...wanted
    }: Wanted & {
      dueTs: number
      replaces: string | null
    },
    book: Book,
    now: number
  ): void {
    const { ticker, side, price } = wanted
    const qty = this.room(key)
    if (qty <= 0) return
    const isRefused = offeredTo(wanted, book) > 0
    const onYes = side === "yes" ? price : opposite(price)
    const ours = side === "yes" ? book.bids : book.asks
    const ahead = ours.find((level) => level.price === onYes)?.qty ?? 0
    const id = `${ticker} ${side} ${now}`
    this.write({
      type: isRefused ? "refused" : "placed",
      id,
      ...wanted,
      qty,
      ts: now,
      bid: book.bids[0]?.price ?? null,
      ask: book.asks[0]?.price ?? null,
      ahead,
      replaces,
    })
    if (isRefused) return
    this.open.push({
      ...wanted,
      id,
      qty,
      fromTs: now,
      untilTs: Infinity,
      reason: "stopped",
      ahead,
      tradedAt: 0,
      tradedThrough: 0,
      offered: 0,
      filled: 0,
      isIncomplete: false,
    })
  }

  private finish(beforeTs: number): void {
    const over = this.open.filter((bid) => bid.untilTs < beforeTs)
    if (over.length === 0) return
    this.open = this.open.filter((bid) => !over.includes(bid))
    for (const bid of over)
      this.write({
        type: "ended",
        id: bid.id,
        ts: bid.untilTs,
        reason: bid.reason,
        ahead: bid.ahead,
        tradedAt: bid.tradedAt,
        tradedThrough: bid.tradedThrough,
        offered: bid.offered,
        filled: bid.filled,
        isIncomplete: bid.isIncomplete,
      })
  }
}

/** Contracts of others that a bid would trade with at once. */
function offeredTo(
  { side, price }: { side: Side; price: Price },
  book: Book
): Qty {
  const meets =
    side === "yes"
      ? book.asks.filter((level) => level.price <= price)
      : book.bids.filter((level) => level.price >= opposite(price))
  return meets.reduce((sum, level) => sum + level.qty, 0)
}
