/**
 * What a rule makes of one market at one moment, as numbers for a page: which
 * side it would buy, what both sides cost, and how far each is from good enough.
 *
 * The bot writes one of these for every turn it decided. The browser works one
 * out from its own prices several times a second. Both go through `judgeTurn`,
 * so the page cannot show another rule than the one the bot trades.
 */
import type { MarketView } from "../engine"
import type { MarketSpec, Side } from "../market"
import { flatPosition } from "../risk/account"
import type { Rule } from "../rule"
import { edgeAt, entryPrice, kellyShare } from "../rules/signal"
import type { EntrySizer } from "../rules/signal"
import { onGrid, onYesScale } from "../rules/side"
import { CONTRACT, PRICE_ONE, priceFromCents } from "../units"
import type { Price, Qty } from "../units"
import { judgeTurn } from "./rule-engine"
import type { Turn } from "./rule-engine"

/** One side of the contract as its buyer sees it. */
export interface SideReading {
  side: Side
  /** The chance that this side wins, 0 to 1. Null when there are no odds. */
  odds: number | null
  /** What one contract costs right now, before the fee. Null when nobody sells it. */
  price: Price | null
  /** Odds minus price and fee, in price units. Null when either is unknown. */
  edge: number | null
  /** Whether the edge is one that the rule buys: as large as it needs, and not too large for it. For a rule without a needed edge: whether it wants this side. */
  meets: boolean
}

export interface TurnReading {
  ticker: string
  openTs: number
  closeTs: number
  /** The moment that was judged. */
  turn: number
  /** When the market was looked at. A few seconds after `turn` at most. */
  ts: number
  /** How old the price was by then. Null without a price. */
  ageMs: number | null
  /** The side that the rule wants. Null when it wants none. */
  side: Side | null
  /** Why it buys nothing. Null when it buys. `paused`: it bought a short while ago. `missed`: nobody could decide. */
  why: Turn["why"] | "paused" | "missed"
  /** With `why` "size": it is the model that sets the stake. Left out, it is not. */
  stake?: "no odds" | "no edge"
  /** The order: how many contracts, and the most that each may cost. Null without one. */
  qty: Qty | null
  limit: Price | null
  /** The highest price of `side` at which the rule still buys it. Null when no price does, or when the rule does not go by the edge. */
  highest: Price | null
  /** The edge that the rule needs, in price units. Null for a rule that does not go by the edge. */
  needed: Price | null
  /** The edge from which on the rule leaves the side to others, in price units. Left out where the rule has none. */
  neededBelow?: Price
  /** YES first. Empty when the market was not looked at. */
  sides: SideReading[]
}

/** Whether the rule buys, and not only likes one side. */
export const buys = ({ why }: Pick<TurnReading, "why">): boolean => why === null

/** Whether the better side has a larger edge than the rule buys. */
export const isTooLarge = ({
  neededBelow = Infinity,
  sides,
}: Pick<TurnReading, "neededBelow" | "sides">): boolean =>
  sides.some(({ edge }) => edge !== null && edge >= neededBelow)

/** The side with the larger edge. Null without odds or prices. */
export function betterSide({
  sides,
}: Pick<TurnReading, "sides">): SideReading | null {
  let best: SideReading | null = null
  for (const one of sides)
    if (one.edge !== null && (best?.edge == null || one.edge > best.edge))
      best = one
  return best
}

/**
 * The highest price at which `side` still has the edge that the rule needs, and
 * that the rule may pay. The edge only shrinks as the price goes up, so the first
 * price from above that is good enough is the highest.
 */
export function highestPrice(
  rule: Rule,
  side: Side,
  view: MarketView
): Price | null {
  const { entry, filters } = rule
  if (entry.kind !== "edge") return null
  const yes = view[entry.odds]
  if (yes === null) return null
  const odds = side === "yes" ? yes : 1 - yes
  const needed = priceFromCents(entry.minEdge)
  const lowest = priceFromCents(filters.price.min)
  // The fee only makes it less, so the search starts where there would be none.
  const free = Math.ceil(odds * PRICE_ONE - needed)
  let price = onGrid(
    side,
    Math.min(free, priceFromCents(filters.price.max)),
    "down",
    view
  )
  while (price !== null && price >= lowest) {
    const edge = edgeAt(rule, side, price, view, entry.odds)
    if (edge !== null && edge >= needed) return price
    price = onGrid(side, price - 1, "down", view)
  }
  return null
}

const nameOf = ({ ticker, openTs, closeTs }: MarketSpec) => ({
  ticker,
  openTs,
  closeTs,
})

/** One turn that was judged. `turn` is its moment, and `view` what the judgement was made on. */
export function turnReading(
  rule: Rule,
  view: MarketView,
  turn: number,
  judged: Turn
): TurnReading {
  const { entry } = rule
  const { spec, ts, quoteAgeMs } = view
  const which = entry.kind === "edge" ? entry.odds : "blended"
  const needed = entry.kind === "edge" ? priceFromCents(entry.minEdge) : null
  const neededBelow =
    entry.kind === "edge" && entry.maxEdge !== undefined
      ? priceFromCents(entry.maxEdge)
      : undefined
  const odds = view[which]
  const sides = (["yes", "no"] as const).map((side): SideReading => {
    const price = entryPrice(rule, side, view)
    const edge = edgeAt(rule, side, price, view, which)
    return {
      side,
      odds: odds === null || side === "yes" ? odds : 1 - odds,
      price,
      edge,
      meets:
        needed === null
          ? judged.side === side
          : edge !== null && edge >= needed && edge < (neededBelow ?? Infinity),
    }
  })
  const { side, request } = judged
  // A turn that bids first may pay as much as the order after the bid.
  const last = judged.request && (judged.then ?? judged.request)
  const named = side ?? betterSide({ sides })?.side ?? null
  return {
    ...nameOf(spec),
    turn,
    ts,
    ageMs: Number.isFinite(quoteAgeMs) ? quoteAgeMs : null,
    side,
    why: judged.why,
    ...("stake" in judged && judged.stake && { stake: judged.stake }),
    qty: request?.qty ?? null,
    limit: side && last && onYesScale(side, last.price),
    highest: named && highestPrice(rule, named, view),
    needed,
    ...(neededBelow !== undefined && { neededBelow }),
    sides,
  }
}

/** Why the rule itself buys nothing. */
export type RuledOut = Exclude<Turn["why"], null>

/** A turn in which nothing was judged. With a `RuledOut` the rule would have bought nothing either. */
export const emptyTurn = (
  spec: MarketSpec,
  turn: number,
  ts: number,
  why: RuledOut | "paused" | "missed"
): TurnReading => ({
  ...nameOf(spec),
  turn,
  ts,
  ageMs: null,
  side: null,
  why,
  qty: null,
  limit: null,
  highest: null,
  needed: null,
  sides: [],
})

/** One contract. A page that asks what the rule makes of the market does not ask for a size. */
const ONE: EntrySizer = () => CONTRACT
const ONE_WITH_EDGE: EntrySizer = (rule, side, price, view) =>
  kellyShare(rule, side, price, view) > 0 ? CONTRACT : 0

/**
 * What the rule would do if its turn were now. It says nothing about the size:
 * that depends on the account, which only the bot knows.
 */
export function readingNow(
  rule: Rule,
  seen: Omit<MarketView, "position" | "orders">
): TurnReading {
  const { spec, ts } = seen
  const view = { ...seen, position: flatPosition(spec.ticker), orders: [] }
  // A Kelly stake by a model buys only with that model's odds and an edge by them. A fixed one does
  // not ask it. The account may size otherwise than the rule says, which a page does not know.
  const isByModel =
    rule.stakeModelVersion !== undefined && rule.size.kind === "kelly"
  const judged = judgeTurn(rule, view, ts, isByModel ? ONE_WITH_EDGE : ONE)
  return { ...turnReading(rule, view, ts, judged), qty: null }
}

/** All turns of a rule that buys in turns on one market, oldest first. Empty for any other rule. */
export function turnsOf(
  { every, filters }: Rule,
  { openTs, closeTs }: Pick<MarketSpec, "openTs" | "closeTs">
): number[] {
  if (every === undefined) return []
  const { min, max } = filters.secondsLeft
  const turns: number[] = []
  for (let left = every; left <= max; left += every) {
    const turn = closeTs - left * 1_000
    if (turn < openTs) break
    if (left >= min) turns.unshift(turn)
  }
  return turns
}

/** When the bot decides next on this market. Null when it does not any more, or when the rule does not go by turns. */
export function nextTurn(
  rule: Rule,
  spec: Pick<MarketSpec, "openTs" | "closeTs">,
  now: number
): number | null {
  return turnsOf(rule, spec).find((turn) => turn > now) ?? null
}
