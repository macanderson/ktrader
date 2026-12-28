/**
 * Prices as the buyer of one side sees them.
 *
 * Kalshi keeps one book in YES prices. A rule thinks in the price of the side it
 * buys, and these few functions are the only place where one becomes the other.
 */
import type { MarketView } from "../engine"
import type { Side } from "../market"
import { snapDown, snapUp } from "../ticks"
import { PRICE_ONE } from "../units"
import type { Price } from "../units"

type Prices = Pick<MarketView, "bid" | "ask">

export const otherSide = (side: Side): Side => (side === "yes" ? "no" : "yes")

/** From the price of a side to the YES price: NO at 40¢ is YES at 60¢. The way back is the same. */
export const onYesScale = (side: Side, price: number): number =>
  side === "yes" ? price : PRICE_ONE - price

/** What a buyer of `side` pays right now. */
export function bestOffer(side: Side, { bid, ask }: Prices): Price | null {
  const price = side === "yes" ? ask : bid
  return price === null ? null : onYesScale(side, price)
}

/** What a seller of `side` gets right now. */
export function bestBid(side: Side, { bid, ask }: Prices): Price | null {
  const price = side === "yes" ? bid : ask
  return price === null ? null : onYesScale(side, price)
}

/** The nearest price of `side` that the market takes, going down or up from `price`. Null when there is none. */
export function onGrid(
  side: Side,
  price: number,
  way: "down" | "up",
  { spec }: Pick<MarketView, "spec">
): Price | null {
  const snap = (way === "down") === (side === "yes") ? snapDown : snapUp
  const yes = snap(onYesScale(side, price), spec.bands)
  // Some lists of valid prices start at 0 and end at $1, where nothing can trade.
  return yes === null || yes <= 0 || yes >= PRICE_ONE
    ? null
    : onYesScale(side, yes)
}
