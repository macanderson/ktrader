/**
 * Whether the recorded order books bear out the fills of a bot. A fill on paper is an assumed
 * one: the pretend exchange goes by what the bot had heard, and nobody ever saw the order.
 * Here each order that filled is held against the books and trades that the recorder wrote down.
 *
 * - What an order took at once: how much of it was on offer up to its limit, and what the
 *   same contracts cost by the book.
 * - What an order got by waiting: how many contracts of others stood before it when it
 *   arrived, and how many were traded until it filled. See `Verdict`.
 *
 * The book of a moment is the one right before it: every change that Kalshi stamped earlier. So
 * an order with real money never meets itself. A book in doubt is no book (`replay.ts`).
 *
 * README.md, "Fills against the recorded books", has the command and how to read the answer.
 * What this finds is private, as everything recorded is.
 */
import type {
  Book,
  BookSide,
  Price,
  Print,
  Qty,
  SignalEntry,
  SignalLine,
} from "@ktrader/core"
import { isSaleOrder } from "@ktrader/core/orders"
import { averageOf } from "@ktrader/core/records/bot-look"
import type { LookAverage } from "@ktrader/core/records/bot-look"
import { printFrom } from "@ktrader/kalshi/normalize"

import { changeFrom } from "./book-clock"
import { SECOND, tickerOf } from "./format"
import type { Line } from "./format"
import type { GapStat } from "./pack"
import { replayBooks } from "./replay"

/** An order that filled, as the signal log tells it. */
export interface FilledOrder {
  clientId: string
  ticker: string
  closeTs: number
  /** `bid` buys YES, `ask` sells it or buys NO. */
  book: BookSide
  limit: Price
  isSale: boolean
  /**
   * When the exchange had it. On paper when the pretend one had answered, which is no earlier.
   * With real money an answer alone does not tell: it comes after the order stands in the
   * recorded book and may have filled. Null where the log does not say.
   */
  arrivedTs: number | null
  /** In the order in which they traded. Prices are YES prices. */
  fills: { price: Price; qty: Qty; maker: boolean; ts: number }[]
}

/**
 * - `sure`: it would have filled. So many contracts were traded at its price that it was its
 *   turn, or somebody traded or offered past its price.
 * - `maybe`: there were trades at its price, but fewer than that. It filled only if others
 *   before it had left the line, and nobody can see who left.
 * - `never`: nobody traded at its price or past it before the log says that it filled.
 */
export type Verdict = "sure" | "maybe" | "never"

/** Why an order is not judged. */
export type Unknown =
  /** The book was in a gap or not recorded yet at some moment that counts. */
  | "no_book"
  /** It waited, and the log does not say since when. */
  | "no_arrival"

export interface Judged {
  order: FilledOrder
  /** Null when it was judged. */
  unknown: Unknown | null
  /** What it took at once. Null when it took nothing. */
  taken: {
    qty: Qty
    /** As much of it as the book had on offer up to the limit. */
    there: Qty
    /** What it paid above the book for a contract of `there`, in price units: below zero it paid less than it would have. Null when nothing was there. */
    over: number | null
  } | null
  /** What it got by waiting. Null when it got nothing so. */
  waited: { qty: Qty; ahead: Qty; verdict: Verdict } | null
}

const OPPOSITE: Record<BookSide, BookSide> = { bid: "ask", ask: "bid" }

/** Whether an order at `limit` trades with one at `price` on the other side. */
const meets = (book: BookSide, limit: Price, price: Price): boolean =>
  book === "bid" ? price <= limit : price >= limit

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0)

/**
 * The lines of one bot's signal log, each once, by their numbers. `hash` tells lines apart and `seq`
 * does not: when the log was changed under the bot, a new one begins at line 1 (docs/bot.md), and
 * the lake keeps the lines of both. A fill that waited to be written can then stand in both, under
 * another number and hash. Two equal fills within one log are two trades.
 */
function linesOnce(entries: readonly SignalEntry[]): SignalLine[] {
  const unique = [...new Map(entries.map((one) => [one.hash, one])).values()]
  /** The log that a line belongs to, by the hash of the line. Its first line names it. */
  const logs = new Map<string, string>()
  const inLog = new Map<string, number>()
  const kept = new Map<string, number>()
  return unique
    .sort((a, b) => a.seq - b.seq)
    .flatMap<SignalLine>(({ prev, hash, line }) => {
      const log = logs.get(prev) ?? hash
      logs.set(hash, log)
      if (line.kind !== "fill") return [line]
      const { clientId, price, qty, maker, fillTs } = line
      const fill = JSON.stringify([clientId, price, qty, maker, fillTs])
      const count = (inLog.get(`${log} ${fill}`) ?? 0) + 1
      inLog.set(`${log} ${fill}`, count)
      if (count <= (kept.get(fill) ?? 0)) return []
      kept.set(fill, count)
      return [line]
    })
}

/** The orders that filled, out of the lines of one bot's signal log. A line that stands there twice counts once. */
export function filledOrders(
  entries: readonly SignalEntry[],
  isPaper: boolean
): FilledOrder[] {
  const orders = new Map<string, FilledOrder>()
  const lines = linesOnce(entries)
  for (const line of lines)
    if (line.kind === "signal" && line.order)
      orders.set(line.order.clientId, {
        ...{ clientId: line.order.clientId, ticker: line.ticker },
        ...{ closeTs: line.closeTs, book: line.order.book },
        limit: line.order.price,
        isSale: isSaleOrder({ reduceOnly: false, reason: line.reason }),
        ...{ arrivedTs: null, fills: [] },
      })
  for (const line of lines) {
    if (line.kind !== "fill" && line.kind !== "order") continue
    const order = orders.get(line.clientId)
    if (!order) continue
    if (line.kind === "fill") {
      const { price, qty, maker, fillTs } = line
      order.fills.push({ price, qty, maker, ts: fillTs })
    } else
      order.arrivedTs ??=
        line.times?.exchangeTs ??
        (isPaper ? line.times?.answeredTs : null) ??
        null
  }
  return [...orders.values()]
    .filter(({ fills }) => fills.length > 0)
    .map((order) => ({
      ...order,
      fills: [...order.fills].sort((a, b) => a.ts - b.ts),
    }))
}

/** The first and the last moment whose book or trades count for an order. */
export function spanOf({ arrivedTs, fills }: FilledOrder): {
  fromTs: number
  toTs: number
} {
  const times = fills.map(({ ts }) => ts)
  return {
    fromTs: Math.min(...times, arrivedTs ?? Infinity),
    toTs: Math.max(...times),
  }
}

/** A line that is this much later than a moment has every change from before it behind it. */
const LATE = SECOND

type Doubt = Pick<GapStat, "fromTs" | "scope">

interface Track extends Judged {
  fromTs: number
  toTs: number
  /** When it took what it took at once. Null when it took nothing, or that is judged. */
  takesTs: number | null
  /** When it began to wait. Null when it never did, or is waiting. */
  joinsTs: number | null
  /** What was traded at its price, past it, and offered to it since it waits. Null while it does not. */
  seen: { atPrice: Qty; past: Qty; offered: Qty; prints: Set<string> } | null
  isOver: boolean
}

export interface FillCheck {
  /** Takes the next line of the stream on which the markets of these orders were recorded. */
  apply(line: Line): void
  /** Every order, once all lines were read. `laterDoubts` are those of the last hour (`readHour`). */
  end(laterDoubts?: readonly Doubt[]): Judged[]
}

/**
 * @param isPaper Nobody saw an order on paper, so the recorded book still shows what it took. That
 * comes off for the orders after it, for as long as the price is shown, as the pretend exchange does it.
 */
export function checkFills(
  orders: readonly FilledOrder[],
  isPaper: boolean
): FillCheck {
  const replay = replayBooks()
  const tracks = orders
    .map(trackOf)
    .sort((a, b) => a.fromTs - b.fromTs || a.toTs - b.toTs)
  const byTicker = new Map<string, Track[]>()
  for (const track of tracks) {
    const { ticker } = track.order
    byTicker.set(ticker, [...(byTicker.get(ticker) ?? []), track])
  }
  /** Contracts that orders on paper took from a price that is still shown, by market and by side and price. */
  const used = new Map<string, Map<string, Qty>>()
  /** Those from `next` on have not begun. */
  let next = 0
  let begun: Track[] = []

  const fail = (track: Track, why: Unknown): void => {
    const nothing = { taken: null, waited: null, seen: null }
    const never = { takesTs: null, joinsTs: null, isOver: true }
    Object.assign(track, { unknown: why, ...nothing, ...never })
  }

  /**
   * What an order that wants `qty` gets of the offers up to its limit, the best first, and what that
   * costs. An offer that an order on paper took is gone for the orders after it.
   */
  function takeOffers(
    { book, limit, ticker }: FilledOrder,
    { bids, asks }: Book,
    qty: Qty
  ): { there: Qty; cost: number } {
    const side = OPPOSITE[book]
    const gone = used.get(ticker) ?? new Map<string, Qty>()
    let [there, cost] = [0, 0]
    for (const level of side === "ask" ? asks : bids) {
      if (there === qty || !meets(book, limit, level.price)) break
      const name = `${side} ${level.price}`
      const before = gone.get(name) ?? 0
      const got = Math.min(qty - there, Math.max(0, level.qty - before))
      there += got
      cost += got * level.price
      if (isPaper && got > 0) gone.set(name, before + got)
    }
    if (gone.size > 0) used.set(ticker, gone)
    return { there, cost }
  }

  function take(track: Track): void {
    const { book, ticker, fills } = track.order
    const shown = replay.book(ticker)
    if (!shown) return fail(track, "no_book")
    // The cheapest first, as the book gives them.
    const paid = fills
      .filter(({ maker }) => !maker)
      .sort((a, b) => (book === "bid" ? a.price - b.price : b.price - a.price))
    const qty = sum(paid.map((fill) => fill.qty))
    const { there, cost } = takeOffers(track.order, shown, qty)
    let [left, spent] = [there, 0]
    for (const fill of paid) {
      const part = Math.min(left, fill.qty)
      left -= part
      spent += part * fill.price
    }
    const more = (book === "bid" ? 1 : -1) * (spent - cost)
    track.taken = { qty, there, over: there === 0 ? null : more / there }
  }

  function join(track: Track): void {
    const { book, limit, ticker, fills } = track.order
    const shown = replay.book(ticker)
    if (!shown) return fail(track, "no_book")
    const levels = book === "bid" ? shown.bids : shown.asks
    track.waited = {
      qty: sum(fills.filter(({ maker }) => maker).map(({ qty }) => qty)),
      ahead: levels.find(({ price }) => price === limit)?.qty ?? 0,
      verdict: "never",
    }
    track.seen = { atPrice: 0, past: 0, offered: 0, prints: new Set() }
    lookAtOffers(track)
  }

  /** Whoever offers at the price of an order that waits trades with it. Nobody saw one on paper, so there the offer went into the book instead. */
  function lookAtOffers(track: Track): void {
    const { order, waited, seen } = track
    const shown = isPaper ? replay.book(order.ticker) : null
    if (!shown || !waited || !seen) return
    seen.offered += takeOffers(order, shown, waited.qty - reached(track)).there
  }

  /** How many contracts of the offers and trades so far were this order's. */
  const reached = ({ waited, seen }: Track): Qty =>
    waited && seen
      ? Math.min(
          waited.qty,
          seen.offered + seen.past + Math.max(0, seen.atPrice - waited.ahead)
        )
      : 0

  function leave(track: Track): void {
    const { waited, seen } = track
    if (waited && seen)
      waited.verdict =
        reached(track) >= waited.qty
          ? "sure"
          : seen.prints.size > 0 || seen.offered > 0
            ? "maybe"
            : "never"
    track.isOver = true
  }

  /** Everything that Kalshi stamped before `ts` is in the books. */
  function reach(track: Track, ts: number): void {
    if (track.isOver) return
    if (track.takesTs !== null && track.takesTs <= ts) {
      track.takesTs = null
      take(track)
    }
    if (track.joinsTs !== null && track.joinsTs <= ts) {
      track.joinsTs = null
      join(track)
    }
    if (track.toTs < ts) leave(track)
  }

  /** A trade goes to the orders that wait, one after the other. On paper one contract of it can fill only one of them. */
  function trade(waiting: readonly Track[], print: Print): void {
    if (print.block) return
    // Whoever buys YES trades with the offers. Whoever buys NO trades with the bids.
    const book = print.taker === "yes" ? "ask" : "bid"
    let left = print.qty
    for (const track of waiting) {
      if (track.order.book !== book) continue
      const { order, seen } = track
      const isPast = print.price !== order.limit
      if (!seen || seen.prints.has(print.id)) continue
      if (print.ts <= (order.arrivedTs ?? Infinity)) continue
      if (isPast && !meets(book, order.limit, print.price)) continue
      const before = reached(track)
      // One that got nothing of it still saw a trade at its price.
      seen.prints.add(print.id)
      seen[isPast ? "past" : "atPrice"] += left
      if (isPaper) left -= reached(track) - before
    }
  }

  /** What was taken from a price comes back once nobody offers there any more. */
  function forget(ticker: string): void {
    const gone = used.get(ticker)
    if (!gone) return
    const shown = replay.book(ticker)
    const names = new Set([
      ...(shown?.asks ?? []).map(({ price }) => `ask ${price}`),
      ...(shown?.bids ?? []).map(({ price }) => `bid ${price}`),
    ])
    for (const name of gone.keys()) if (!names.has(name)) gone.delete(name)
  }

  function applyTo(line: Line, ticker: string, ts: number): void {
    const open = (byTicker.get(ticker) ?? []).filter(({ isOver }) => !isOver)
    // Two orders of one moment take one after the other.
    for (const track of open) reach(track, ts)
    replay.apply(line)
    if (open.length === 0) return
    // The best price is the first to trade, and at one price who came first.
    const waiting = open
      .filter(({ isOver, seen }) => !isOver && seen)
      .sort(({ order: a }, { order: b }) =>
        a.book === b.book
          ? (a.book === "bid" ? -1 : 1) * (a.limit - b.limit)
          : a.book === "bid"
            ? -1
            : 1
      )
    if (line.t === "trade") {
      if (waiting.length > 0) trade(waiting, printFrom(line.msg))
      return
    }
    if (!replay.knows(ticker)) {
      used.delete(ticker)
      for (const track of waiting) fail(track, "no_book")
      return
    }
    // To read a whole book takes long, and most changes neither offer more nor take a price away.
    const change = line.t === "delta" ? changeFrom(line.msg, ts) : null
    if (!change || change.delta < 0) forget(ticker)
    if (!change || change.delta > 0)
      for (const track of waiting) lookAtOffers(track)
  }

  /** The books after `fromTs` were not what they seemed. Those before it were. */
  function doubt({ fromTs, scope }: Doubt): void {
    for (const track of tracks.slice(0, next))
      if (
        (scope === undefined || scope === track.order.ticker) &&
        // Our clock says when the gap began, and Kalshi's when the order traded.
        (fromTs === null ? !track.isOver : track.toTs > fromTs - LATE)
      )
        fail(track, track.unknown ?? "no_book")
  }

  function begin(ts: number): void {
    for (
      let track = tracks[next];
      track && track.fromTs <= ts;
      track = tracks[++next]
    )
      begun.push(track)
    for (const track of begun) reach(track, ts)
    begun = begun.filter(({ isOver }) => !isOver)
  }

  return {
    apply(line) {
      begin(line.seenTs - LATE)
      if (line.t === "gap") {
        // An order of the last second has not been reached yet, and is in doubt too.
        begin(line.seenTs)
        if (line.scope === undefined) used.clear()
        else used.delete(line.scope)
        replay.apply(line)
        return doubt(line)
      }
      const ticker =
        line.t === "snapshot" || line.t === "delta" || line.t === "trade"
          ? tickerOf(line.msg)
          : null
      if (ticker === null) return replay.apply(line)
      applyTo(line, ticker, line.ts ?? line.seenTs)
    },
    end(laterDoubts = []) {
      begin(Infinity)
      laterDoubts.forEach(doubt)
      return tracks.map(({ order, unknown, taken, waited }) => ({
        ...{ order, unknown, taken, waited },
      }))
    },
  }
}

function trackOf(order: FilledOrder): Track {
  const { fills, arrivedTs } = order
  const first = fills.find(({ maker }) => !maker)
  const isWaiting = fills.some(({ maker }) => maker)
  const isLost = isWaiting && arrivedTs === null
  return {
    ...{ order, ...spanOf(order) },
    unknown: isLost ? "no_arrival" : null,
    ...{ taken: null, waited: null, seen: null },
    // An order with real money is not to meet what it took itself.
    takesTs: first ? Math.min(first.ts, arrivedTs ?? Infinity) : null,
    joinsTs: isWaiting ? arrivedTs : null,
    isOver: isLost,
  }
}

/** What the orders of some days come to. Purchases and sales are told apart: they are summed on their own. */
export interface FillSums {
  orders: number
  unknown: Record<Unknown, number>
  taken: {
    orders: number
    qty: Qty
    /** As much of it as the books had on offer. */
    there: Qty
    /** `Judged.taken.over`, by contracts. A New York day is one observation. */
    over: LookAverage | null
  }
  waited: Record<Verdict, { orders: number; qty: Qty }>
}

export function sumFills(judged: readonly Judged[]): FillSums {
  const took = judged.flatMap(({ order, taken }) =>
    taken ? [{ ...taken, closeTs: order.closeTs }] : []
  )
  const waits = judged.flatMap(({ waited }) => waited ?? [])
  const those = (verdict: Verdict) => {
    const some = waits.filter((one) => one.verdict === verdict)
    return { orders: some.length, qty: sum(some.map(({ qty }) => qty)) }
  }
  const without = (why: Unknown): number =>
    judged.filter(({ unknown }) => unknown === why).length
  return {
    orders: judged.length,
    unknown: {
      no_book: without("no_book"),
      no_arrival: without("no_arrival"),
    },
    taken: {
      orders: took.length,
      qty: sum(took.map(({ qty }) => qty)),
      there: sum(took.map(({ there }) => there)),
      over: averageOf(
        took.flatMap(({ over, there, closeTs }) =>
          over === null ? [] : [{ closeTs, value: over, qty: there }]
        )
      ),
    },
    waited: {
      ...{ sure: those("sure"), maybe: those("maybe"), never: those("never") },
    },
  }
}
