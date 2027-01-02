/**
 * Our bids on paper, and what the real tape would have filled of them. Pure.
 *
 * The strict count is filled by public trades alone, and only by those that had to reach it:
 * - A trade at a worse price for its sender than ours came past us, so we had it first.
 * - A trade at exactly our price first serves the contracts that stood there before us.
 *   What is left over is ours. Whoever joined later stands behind us.
 *
 * Nobody can see whether a contract that leaves our price stood ahead of us or behind,
 * so `ahead` falls by trades alone. That can only count too few fills.
 *
 * A third kind, `offered`, is an offer that comes down to our price or below while the bid
 * stands: with our bid in the book its sender would have traded with us. It is counted beside
 * the strict count and takes nothing from it, so there are two counts of what is filled:
 * strict (`filled`), and with offers (`filledWithOffers`: offers first come, then what a trade
 * brings of what is still open). Of offers only the growth over the most ever offered to a bid
 * counts: one that is made smaller, taken away or sent again is not sold to us twice.
 */
import { opposite } from "@ktrader/core"
import type { Book, Price, Print, Qty, Side } from "@ktrader/core"

import { FORM } from "./records"
import type { BidEvent, BidLine, EndReason } from "./records"
import { isCrossed, keyOf, MOST, offeredTo } from "./rule"
import { Strangers } from "./strangers"

/** An order and a cancel need this long to the exchange. Trades until then still count. */
export const ON_THE_WAY = 500
/** A trade can be told this much later than it was made. */
const LATE_TRADE = 3_000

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
  filledWithOffers: Qty
  isIncomplete: boolean
}

export class PaperBids {
  private open: OpenBid[] = []
  private readonly coming = new Map<
    string,
    Wanted & { dueTs: number; replaces: string | null }
  >()
  /** Filled of each side of each level. An event has one close, so this is a day's. */
  private readonly filled = new Map<string, Qty>()
  private readonly filledWithOffers = new Map<string, Qty>()
  private readonly write: (event: BidEvent) => void
  private readonly strangers: Strangers

  constructor(write: (line: BidLine) => void) {
    this.write = (event) => {
      write({ ...event, form: FORM })
    }
    this.strangers = new Strangers(this.write)
  }

  /** Goes on from the lines of an earlier start: the limit of a day holds over it. */
  restore(lines: readonly BidLine[], now: number): void {
    const left = new Set<string>()
    for (const line of lines) {
      if (line.type === "placed") left.add(line.id)
      else if (line.type === "ended") left.delete(line.id)
      else if (line.type !== "fill") continue
      else if (line.by === "offered")
        this.count(this.filledWithOffers, keyOf(line), line.qty)
      else {
        this.count(this.filled, keyOf(line), line.qty)
        // A line of form 1 had no offers to take from it.
        const part = line.withOffered ?? line.qty
        this.count(this.filledWithOffers, keyOf(line), part)
      }
    }
    for (const id of left) {
      let filled = 0
      let filledWithOffers = 0
      for (const x of lines) {
        if (x.type !== "fill" || x.id !== id) continue
        if (x.by === "offered") filledWithOffers += x.qty
        else {
          filled += x.qty
          filledWithOffers += x.withOffered ?? x.qty
        }
      }
      this.write({
        type: "ended",
        id,
        ts: now,
        reason: "restart",
        ahead: null,
        tradedAt: null,
        tradedThrough: null,
        offered: null,
        filled,
        filledWithOffers,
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
    this.strangers.want(of, typeof wanted !== "string")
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
    this.strangers.pull(reason, now, of)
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
    this.strangers.finish(now - LATE_TRADE)
  }

  hearTrade(print: Print): void {
    this.strangers.hearTrade(print)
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
      const withOffered = Math.max(0, Math.min(reaches, this.openWith(bid)))
      bid.filled += qty
      this.count(this.filled, keyOf(bid), qty)
      bid.filledWithOffers += withOffered
      this.count(this.filledWithOffers, keyOf(bid), withOffered)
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
        withOffered,
      })
      if (bid.filled === bid.qty) this.end(bid, "filled", print.ts)
    }
  }

  /**
   * For the book after every change. `isAnew` marks a whole book as Kalshi sent it: nobody
   * can say when what is new in it came, so it fills nothing.
   */
  hearBook(book: Book, isAnew = false): void {
    this.strangers.hearBook(book, isAnew)
    // One side of a crossed book is already gone, and the next change says which.
    if (isCrossed(book)) return
    for (const bid of this.open) {
      // A bid with a hole ended where the hole began.
      if (bid.ticker !== book.ticker || bid.isIncomplete) continue
      if (book.ts > bid.untilTs) continue
      const offered = offeredTo(bid, book)
      const more = offered - bid.offered
      if (more <= 0) continue
      bid.offered = offered
      // One from before the bid arrived would have had it refused, or would have been taken.
      if (isAnew || book.ts <= bid.fromTs) continue
      const qty = Math.min(more, this.openWith(bid))
      const best = bid.side === "yes" ? book.asks[0] : book.bids[0]
      if (qty <= 0 || !best) continue
      bid.filledWithOffers += qty
      this.count(this.filledWithOffers, keyOf(bid), qty)
      this.write({
        type: "fill",
        id: bid.id,
        ticker: bid.ticker,
        side: bid.side,
        ts: book.ts,
        offerPrice: best.price,
        price: bid.price,
        qty,
        by: "offered",
      })
    }
  }

  /** Writes down everything at once. For the end of the program. */
  close(now: number): void {
    this.pull("stopped", now)
    this.finish(Infinity)
    this.strangers.finish(Infinity)
  }

  private standing(): OpenBid[] {
    return this.open.filter(({ untilTs }) => untilTs === Infinity)
  }

  private room(key: string): Qty {
    return MOST - (this.filled.get(key) ?? 0)
  }

  /** What is still open of a bid when offers count too. */
  private openWith(bid: OpenBid): Qty {
    const ofDay = MOST - (this.filledWithOffers.get(keyOf(bid)) ?? 0)
    return Math.min(bid.qty - bid.filledWithOffers, ofDay)
  }

  private count(of: Map<string, Qty>, key: string, qty: Qty): void {
    of.set(key, (of.get(key) ?? 0) + qty)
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
      filledWithOffers: 0,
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
        filledWithOffers: bid.filledWithOffers,
        isIncomplete: bid.isIncomplete,
      })
  }
}
