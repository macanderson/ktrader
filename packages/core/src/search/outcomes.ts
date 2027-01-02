/**
 * What one buy comes to, for each row: bought there, and ended the way the rule says. It
 * depends on the row, the order and the exit, and on no condition. So it is worked out once
 * for each way to trade, and every rule with that way adds up the same numbers.
 *
 * The prices are those of the backtest (`sim/replay.ts` and `sim/rule-engine.ts`): an
 * order that trades at once meets the price of the bar that the rule saw, a sale at a stop
 * sells at the bid that reached it, and the fee is that of the whole fill. `parity.test.ts`
 * holds the two against each other.
 */
import type { MarketBars } from "../backtest"
import { paidFor } from "../market"
import { feeOnFill } from "../risk/account"
import { snapDown, snapUp } from "../ticks"
import { PRICE_ONE, priceFromCents } from "../units"
import type { Micros, Price, Qty } from "../units"
import { bidAt, endOfLook, offerAt } from "./looks"
import type { Looks, RowSide } from "./looks"
import type { SearchExit, SearchOrder } from "./rule"

/** One buy from its order to its end. */
export interface Outcome {
  /** What was paid and got for one contract, in price units of the side. */
  paid: Price
  got: Price
  fees: Micros
  pnl: Micros
  entryTs: number
  exitTs: number
  /** The look at which it was sold. Null when it was held to the result. */
  soldAt: number | null
}

/** A price of the side on the scale of YES, and back. */
const turned = (side: RowSide, price: number): number =>
  side === 0 ? price : PRICE_ONE - price

/** The nearest price of the side that the market takes. Null when there is none at which anything can trade. */
function onGrid(
  { bands }: Looks,
  side: RowSide,
  price: number,
  way: "down" | "up"
): Price | null {
  const snap = (way === "down") === (side === 0) ? snapDown : snapUp
  const yes = snap(turned(side, price), bands)
  return yes === null || yes <= 0 || yes >= PRICE_ONE ? null : turned(side, yes)
}

/** The price at which a waiting order fills in the minute after a look, and null when it does not. */
function waitedFor(
  looks: Looks,
  bars: MarketBars,
  look: number,
  side: RowSide
): Price | null {
  const bid = bidAt(bars, look, side)
  if (bid === 0) return null
  const highest = (offerAt(bars, look, side) || PRICE_ONE) - 1
  const price = onGrid(looks, side, Math.min(bid, highest), "down")
  if (price === null) return null
  const low = bars.low[look + 1] ?? 0
  const high = bars.high[look + 1] ?? 0
  const yes = turned(side, price)
  const isThrough = side === 0 ? low > 0 && low < yes : high > yes
  return isThrough ? price : null
}

/** What a buy at a look comes to. Null when nothing is bought. The row has to be one of `offeredRows`. */
export function outcomeAt(
  looks: Looks,
  bars: MarketBars,
  look: number,
  side: RowSide,
  order: SearchOrder,
  exit: SearchExit,
  qty: Qty
): Outcome | null {
  const { each, fees, delayMs, stepMs } = looks
  const waits = order.kind === "wait"
  const paid = waits
    ? waitedFor(looks, bars, look, side)
    : offerAt(bars, look, side)
  if (paid === null || paid === 0) return null
  const ts = endOfLook(bars, look)
  // A bid that filled shows at the end of the minute, and its clock starts there.
  const entryTs = waits ? Math.min(bars.closeTs, ts + stepMs) : ts + delayMs
  const since = waits ? entryTs : ts
  const buyFee = feeOnFill(
    side === 0 ? "bid" : "ask",
    turned(side, paid),
    qty,
    fees,
    waits ? "maker" : "taker"
  )
  const target =
    exit.target === null
      ? null
      : onGrid(looks, side, paid + priceFromCents(exit.target), "up")
  let isLeaving = false
  // Nobody sees a price between two bars, so the first chance to sell is the next look.
  for (let at = look + 1; at < each; at++) {
    const now = endOfLook(bars, at)
    const bid = bidAt(bars, at, side)
    isLeaving ||= wantsOut(exit, paid, bid, now - since, bars.closeTs - now)
    if (bid === 0 || !(isLeaving || (target !== null && bid >= target)))
      continue
    const sellFee = feeOnFill(
      side === 0 ? "ask" : "bid",
      turned(side, bid),
      qty,
      fees,
      "taker"
    )
    const allFees = buyFee + sellFee
    return {
      paid,
      got: bid,
      fees: allFees,
      pnl: (bid - paid) * qty - allFees,
      entryTs,
      exitTs: now + delayMs,
      soldAt: at,
    }
  }
  const got = paidFor(side === 0 ? "yes" : "no", bars.result)
  return {
    paid,
    got,
    fees: buyFee,
    pnl: (got - paid) * qty - buyFee,
    entryTs,
    exitTs: bars.closeTs,
    soldAt: null,
  }
}

/** Whether a trade ends now, whatever it takes. The target is no such reason: it waits for its price. */
export function wantsOut(
  { stop, stopLine, after, beforeClose }: SearchExit,
  paid: Price,
  bid: Price,
  heldMs: number,
  leftMs: number
): boolean {
  if (stop !== null && bid > 0 && bid <= paid - priceFromCents(stop))
    return true
  if (stopLine !== null && bid > 0 && bid <= priceFromCents(stopLine))
    return true
  if (beforeClose !== null && leftMs <= beforeClose * 1_000) return true
  return after !== null && heldMs >= after * 1_000
}

/** One way to trade, worked out for every row that can be bought. */
export interface OutcomeColumn {
  /** Profit after fees in millionths of a dollar. NaN where nothing is bought. */
  pnl: Float64Array
  /** What a contract cost, in price units. */
  paid: Float64Array
  /** In millionths of a dollar. */
  fees: Float64Array
}

export function outcomesOf(
  looks: Looks,
  order: SearchOrder,
  exit: SearchExit,
  qty: Qty
): OutcomeColumn {
  const { markets, each, rows } = looks
  const pnl = new Float64Array(rows).fill(NaN)
  const paid = new Float64Array(rows)
  const fees = new Float64Array(rows)
  markets.forEach((market, at) => {
    for (let look = 0; look < each; look++)
      for (const side of [0, 1] as const) {
        const one = outcomeAt(looks, market, look, side, order, exit, qty)
        if (!one) continue
        const row = (at * each + look) * 2 + side
        pnl[row] = one.pnl
        paid[row] = one.paid
        fees[row] = one.fees
      }
  })
  return { pnl, paid, fees }
}
