/**
 * What a trading desk shows beside a position: both sides of the market as a buyer or a
 * seller of each sees it, how much waits in the book, what the coin cost when the bot
 * bought, and how far its price is from the strike.
 *
 * Its parts, in this order: the strike (`StrikeEdges`, `edgesOf`, `strikeGap`), the book
 * (`bothSides`), and the buy (`entrySeen`).
 */
import type { SignalEntry } from "../bot"
import { isSaleSignal } from "../bot"
import type { Book, BookLevel, MarketSpec, Side } from "../market"
import { opposite } from "../units"
import type { Price, Qty } from "../units"

/** Between which prices of the coin YES wins, in dollars. Null is no edge on that end. */
export interface StrikeEdges {
  /** YES wins above it, and on it unless `floorInclusive` is false. */
  floor: number | null
  /** YES wins at or below it. */
  cap: number | null
  /** False for an hourly level, which pays only above it (`MarketSpec.floorInclusive`). Left out, the floor itself is YES's. */
  floorInclusive?: boolean
}

/** The strike of a market as Kalshi describes it. Null when it names no price of the coin. */
export const edgesOf = ({
  floorStrike: floor,
  capStrike: cap,
  floorInclusive,
}: Pick<
  MarketSpec,
  "floorStrike" | "capStrike" | "floorInclusive"
>): StrikeEdges | null =>
  floor === null && cap === null
    ? null
    : { floor, cap, ...(!floorInclusive && { floorInclusive }) }

/** How far a price of the coin is from the strike of a market. */
export interface StrikeGap {
  /** The edge that decides, in dollars: the only one, or the nearer of the two. */
  level: number
  /** The price minus the level, in dollars. Above zero when the price is over it. */
  dollars: number
  /** The same as a part of the level: 0.01 is one percent. */
  share: number
  /** The side that wins if the price stays where it is. */
  side: Side
}

/**
 * Where `spot` stands against the strike. Null without a price or an edge, and for an
 * edge that is not above zero.
 */
export function strikeGap(
  spot: number | null,
  { floor, cap, floorInclusive = true }: StrikeEdges
): StrikeGap | null {
  if (spot === null || !Number.isFinite(spot)) return null
  const edges = [floor, cap].filter(
    (edge): edge is number => edge !== null && edge > 0
  )
  const [first, second = first] = edges
  if (first === undefined || second === undefined) return null
  const level =
    Math.abs(spot - first) <= Math.abs(spot - second) ? first : second
  const isOverFloor =
    floor === null || spot > floor || (floorInclusive && spot === floor)
  const isInside = isOverFloor && (cap === null || spot <= cap)
  return {
    level,
    dollars: spot - level,
    share: (spot - level) / level,
    side: isInside ? "yes" : "no",
  }
}

/** What waits on one side of a book: at how many prices, and how many contracts in all. */
export interface BookDepth {
  levels: number
  qty: Qty
}

/** One side of a market, in its own prices: NO at 40¢ where YES is at 60¢. */
export interface SideBook {
  /** What a seller of the side gets right now. Null when nobody buys. */
  bid: Price | null
  /** What a buyer of the side pays right now. Null when nobody sells. */
  ask: Price | null
  /** The orders that buy the side. */
  bids: BookDepth
  /** The orders that sell it. */
  asks: BookDepth
}

const depthOf = (
  levels: readonly BookLevel[],
  rest: BookDepth | undefined
): BookDepth => ({
  levels: levels.length + (rest?.levels ?? 0),
  qty: levels.reduce((sum, { qty }) => sum + qty, rest?.qty ?? 0),
})

/**
 * Both sides of one book. Kalshi keeps bids for YES and bids for NO, and a bid for NO
 * is an offer of YES at the opposite price. So the two sides are the same orders seen
 * from either end: who buys YES sells NO.
 */
export function bothSides({
  bids,
  asks,
  rest,
}: Pick<Book, "bids" | "asks" | "rest">): Record<Side, SideBook> {
  const [bid, ask] = [bids[0]?.price ?? null, asks[0]?.price ?? null]
  const buyers = depthOf(bids, rest?.bids)
  const sellers = depthOf(asks, rest?.asks)
  return {
    yes: { bid, ask, bids: buyers, asks: sellers },
    no: {
      bid: ask === null ? null : opposite(ask),
      ask: bid === null ? null : opposite(bid),
      bids: sellers,
      asks: buyers,
    },
  }
}

/** What the bot saw when it bought what it holds. */
export interface EntrySeen {
  /** The coin's price at the buys, in dollars, averaged by the contracts that each brought. */
  spot: number
  /** The first of those buys. */
  ts: number
}

/**
 * The coin's price at the buys of one side of one market, from the lines of the signal
 * log in any order. A signal counts with what its order filled. While no line says how
 * its order went, it counts with all that it asked for. Null when no buy of that side is
 * among the lines, or none of them saw a price.
 */
export function entrySeen(
  entries: readonly SignalEntry[],
  { ticker, side }: { ticker: string; side: Side }
): EntrySeen | null {
  /** What the fill lines of a signal add up to, and what its orders that are over say they filled. The larger is right when a page cuts some of them off. */
  const filled = new Map<number, Qty>()
  const over = new Map<number, Qty>()
  for (const { line } of entries) {
    if (line.kind === "fill")
      filled.set(line.signal, (filled.get(line.signal) ?? 0) + line.qty)
    if (line.kind === "order")
      over.set(line.signal, (over.get(line.signal) ?? 0) + line.filledQty)
  }
  let [qty, sum, ts] = [0, 0, Infinity]
  for (const { seq, line } of entries) {
    if (line.kind !== "signal" || line.ticker !== ticker || line.side !== side)
      continue
    if (line.order === null || line.index === null || isSaleSignal(line))
      continue
    const told = filled.has(seq) || over.has(seq)
    const weight = told
      ? Math.max(filled.get(seq) ?? 0, over.get(seq) ?? 0)
      : line.order.qty
    if (weight <= 0) continue
    qty += weight
    sum += line.index * weight
    ts = Math.min(ts, line.ts)
  }
  return qty === 0 ? null : { spot: sum / qty, ts }
}
