/**
 * What is remembered of one market and of one index, each piece with its time, so that a second
 * can be looked at as it was some seconds ago. A reading that is not known for sure is null.
 *
 * Volumes that came and went are kept as running totals. They are whole numbers, so the
 * difference of two of them is the same for a reader that began earlier.
 */
import type { MarketEvent, MarketFacts, MinuteBar } from "./events"
import { LiveBook } from "../flow/orderbook"
import { createOrderGrouper } from "../flow/parents"
import type { OrderChange } from "../flow/parents"
import { COLD_START } from "../flow/tiers"
import type { ParentOrder } from "../flow"
import type { BookLevel, Print } from "../market"
import type { BookSide } from "../orders"
import type { Price, Qty } from "../units"

/** The last one that `isBefore`, in a list where those come first. -1 when there is none. */
function lastWhere<T>(
  list: readonly T[],
  isBefore: (one: T) => boolean
): number {
  let [low, high] = [0, list.length]
  while (low < high) {
    const middle = (low + high) >> 1
    const one = list[middle]
    if (one !== undefined && isBefore(one)) low = middle + 1
    else high = middle
  }
  return low - 1
}

export interface Top {
  bid: BookLevel | null
  ask: BookLevel | null
}

/** Contracts that were put to and taken from the best price of each side. */
export interface TopFlow {
  came: Record<BookSide, Qty>
  gone: Record<BookSide, Qty>
}

interface TopAt extends Top {
  at: number
  bidCame: Qty
  bidGone: Qty
  askCame: Qty
  askGone: Qty
}

export class BookHistory {
  private book: LiveBook | null = null
  /**
   * How the best prices stood, since the book came whole. Empty while it is not known: what was
   * noted before a loss goes too, because the loss may be older than the message that showed it.
   */
  private tops: TopAt[] = []

  constructor(private readonly keepMs: number) {}

  /** A whole book. False when it says what is known already. */
  whole(event: Extract<MarketEvent, { type: "book" }>): boolean {
    const { ticker, ts, seenTs } = event
    const at = Math.min(ts ?? seenTs, seenTs)
    const next = new LiveBook(ticker, event.bids, event.asks, at)
    // Asked for again, as every full hour. When it differs, changes were missed on the way.
    if (this.book && isSame(this.book, next)) return false
    this.book = next
    this.tops = []
    this.note(at)
    return true
  }

  /** One change. False when it does not count: nobody knows the book it changes. */
  change(event: Extract<MarketEvent, { type: "change" }>): boolean {
    const { book } = this
    if (!book) return false
    const { side, price, delta } = event
    // Nothing is dated after it arrived.
    const at = Math.min(event.ts, event.seenTs)
    const before = book.top(side)?.price ?? null
    if (!book.change(side, price, delta, at)) {
      this.lose()
      return true
    }
    // The best price before or after it. Taking away the best makes the next one the best,
    // and what waits there did not come just now.
    const isBest = price === before || price === book.top(side)?.price
    this.note(at, isBest ? { side, delta } : undefined)
    return true
  }

  /** The book is not known until it comes whole again. False when it was not known before. */
  lose(): boolean {
    if (!this.book) return false
    this.book = null
    this.tops = []
    return true
  }

  top(at: number): Top | null {
    const one = this.find(at)
    if (!one) return null
    // Crossed for a moment: one side is gone already and its change is on the way.
    const isCrossed = one.bid && one.ask && one.bid.price >= one.ask.price
    return isCrossed ? null : one
  }

  /** After `from`, up to and including `to`. */
  flow(from: number, to: number): TopFlow | null {
    const [start, end] = [this.find(from), this.find(to)]
    if (!start || !end) return null
    return {
      came: {
        bid: end.bidCame - start.bidCame,
        ask: end.askCame - start.askCame,
      },
      gone: {
        bid: end.bidGone - start.bidGone,
        ask: end.askGone - start.askGone,
      },
    }
  }

  private find(at: number): TopAt | undefined {
    return this.tops[lastWhere(this.tops, (one) => one.at <= at)]
  }

  private note(ts: number, came?: { side: BookSide; delta: Qty }): void {
    const last = this.tops.at(-1)
    // Arrival decides the order. A time that steps back would undo what came before it.
    const at = Math.max(ts, last?.at ?? -Infinity)
    const next: TopAt = {
      at,
      bid: this.book?.top("bid") ?? null,
      ask: this.book?.top("ask") ?? null,
      bidCame: last?.bidCame ?? 0,
      bidGone: last?.bidGone ?? 0,
      askCame: last?.askCame ?? 0,
      askGone: last?.askGone ?? 0,
    }
    if (came)
      next[`${came.side}${came.delta > 0 ? "Came" : "Gone"}`] += Math.abs(
        came.delta
      )
    if (last?.at === at) this.tops[this.tops.length - 1] = next
    else this.tops.push(next)
    this.trim(at - this.keepMs)
  }

  /** Keeps the last one before `from`, which says how things stood then. */
  private trim(from: number): void {
    const first = lastWhere(this.tops, (one) => one.at <= from)
    // In one go now and then, so that a change costs little.
    if (first > 1_000 && first > this.tops.length / 2)
      this.tops.splice(0, first)
  }
}

function isSame(a: LiveBook, b: LiveBook): boolean {
  const [one, two] = [a.read(0), b.read(0)]
  return (["bids", "asks"] as const).every(
    (side) =>
      one[side].length === two[side].length &&
      one[side].every(
        ({ price, qty }, i) =>
          price === two[side][i]?.price && qty === two[side][i].qty
      )
  )
}

export class TradeHistory {
  /** Oldest first. Some arrive late, so they are put where their time says. */
  private orders: ParentOrder[] = []
  /** Trades that were agreed off the book. They are no orders and are kept apart. */
  private blocks: Pick<Print, "id" | "ts" | "qty">[] = []
  /** The contracts of every order there ever was, also of those that are forgotten. */
  private allQty: Qty = 0
  private readonly grouper: ReturnType<typeof createOrderGrouper>

  constructor(
    ticker: string,
    private readonly keepMs: number
  ) {
    // What it says about the direction, the class and the close is not read here.
    this.grouper = createOrderGrouper({ ticker, kind: "other", closeTs: 0 })
  }

  /** The order that this trade began or enlarged. Null for a block trade and for one that is known. */
  add(print: Print, seenTs: number): OrderChange | null {
    const [change] = this.grouper.add([print], COLD_START)
    if (!change) return null
    const { now, before } = change
    this.allQty += now.qty - (before?.qty ?? 0)
    const known = before ? this.orders.lastIndexOf(before) : -1
    if (known >= 0) this.orders[known] = now
    // One that grows after it was forgotten is too old to look at.
    else if (!before)
      this.orders.splice(
        lastWhere(this.orders, (one) => one.ts <= now.ts) + 1,
        0,
        now
      )
    // By arrival: a trade with a date in the future must not push out the others.
    const from = seenTs - this.keepMs
    const first = lastWhere(this.orders, (one) => one.ts <= from)
    if (first > 1_000 && first > this.orders.length / 2)
      this.orders = this.orders.slice(first)
    return change
  }

  /** The contracts of every order up to and including `to`. */
  qtyUntil(to: number): Qty {
    return this.between(to, Infinity).reduce(
      (left, { qty }) => left - qty,
      this.allQty
    )
  }

  /** A block trade. False for one that is known: two nodes record the same one. */
  addBlock({ id, ts, qty }: Print, seenTs: number): boolean {
    if (this.blocks.some((one) => one.id === id)) return false
    const from = seenTs - this.keepMs
    this.blocks = this.blocks.filter((one) => one.ts > from)
    this.blocks.push({ id, ts, qty })
    return true
  }

  /** Contracts of block trades after `from`, up to and including `to`. */
  blockQty(from: number, to: number): Qty {
    return this.blocks.reduce(
      (sum, { ts, qty }) => (ts > from && ts <= to ? sum + qty : sum),
      0
    )
  }

  /** After `from`, up to and including `to`. */
  between(from: number, to: number): readonly ParentOrder[] {
    return this.orders.slice(
      lastWhere(this.orders, (one) => one.ts <= from) + 1,
      lastWhere(this.orders, (one) => one.ts <= to) + 1
    )
  }

  /** After `from`, up to and including `to`, the newest first. Costs only what is looked at. */
  *back(from: number, to: number): Generator<ParentOrder> {
    for (let i = lastWhere(this.orders, (one) => one.ts <= to); i >= 0; i--) {
      const one = this.orders[i]
      if (!one || one.ts <= from) return
      yield one
    }
  }
}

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

/** Kalshi relays a reading a second. An older one does not stand in for one that is missing. */
const INDEX_EVERY = 1_000

export class IndexHistory {
  /** Two lists and not one of pairs: a day of readings is walked through every second, and this is many times as fast. */
  private times: number[] = []
  private values: number[] = []
  /** The paths that were asked for since the last reading: every market on this index asks for the same ones. */
  private readonly paths = new Map<string, readonly (number | null)[]>()

  constructor(private readonly keepMs: number) {}

  /** False for a second reading of the same moment: the first one counts. */
  add(ts: number, value: number, seenTs: number): boolean {
    const at = lastWhere(this.times, (one) => one <= ts)
    if (this.times[at] === ts) return false
    this.paths.clear()
    this.times.splice(at + 1, 0, ts)
    this.values.splice(at + 1, 0, value)
    const from = seenTs - this.keepMs
    const first = lastWhere(this.times, (one) => one <= from)
    if (first > 1_000) {
      this.times = this.times.slice(first)
      this.values = this.values.slice(first)
    }
    return true
  }

  at(ts: number): number | null {
    return this.valueAt(
      lastWhere(this.times, (one) => one <= ts),
      ts
    )
  }

  /** What `at` gives for `count` moments, each `stepMs` after the one before. Costs little more than one search. */
  path(
    from: number,
    stepMs: number,
    count: number
  ): readonly (number | null)[] {
    const key = `${from} ${stepMs} ${count}`
    let path = this.paths.get(key)
    if (!path) {
      // A second without a reading asks for other moments.
      if (this.paths.size > 100) this.paths.clear()
      this.paths.set(key, (path = this.walk(from, stepMs, count)))
    }
    return path
  }

  private walk(from: number, stepMs: number, count: number) {
    const { times, values: known } = this
    let i = lastWhere(times, (one) => one <= from)
    const places = Math.round(stepMs / INDEX_EVERY)
    const values: (number | null)[] = []
    for (let n = 0; n < count; n++) {
      const ts = from + n * stepMs
      // One reading a second, so the next one is about as many places on. From there it is found step by step.
      if (n > 0) i = Math.min(i + places, times.length - 1)
      while (i >= 0 && (times[i] ?? 0) > ts) i--
      while ((times[i + 1] ?? Infinity) <= ts) i++
      // `valueAt`, written out: it is the one line that a day of readings waits for.
      const at = times[i]
      const isFresh = at !== undefined && at > ts - INDEX_EVERY
      values.push(isFresh ? (known[i] ?? null) : null)
    }
    return values
  }

  /** The time of the newest reading up to `ts`. Null when at `now` it is older than what is remembered. */
  lastTs(ts: number, now: number): number | null {
    const last = this.times[lastWhere(this.times, (one) => one <= ts)]
    return last !== undefined && last > now - this.keepMs ? last : null
  }

  /** The reading at this place, unless it is too old to stand for `ts`. */
  private valueAt(place: number, ts: number): number | null {
    const at = this.times[place]
    return at !== undefined && at > ts - INDEX_EVERY
      ? (this.values[place] ?? null)
      : null
  }
}

export const spreadOf = ({ bid, ask }: Top): Price | null =>
  bid && ask ? ask.price - bid.price : null
