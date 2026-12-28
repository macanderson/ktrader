/** What each size class did in a finished market, and whether it was right. */
import { SIZE_TIERS } from "../flow"
import type { TierThresholds } from "../flow"
import { tradeFee } from "../fees"
import type { TierResult } from "../journal"
import type { MarketSpec, Print, Side } from "../market"
import { cost, PRICE_ONE } from "../units"
import { createOrderGrouper } from "./parents"

/** How long after an order its price is looked at again. */
const LATER_MS = 60_000

/**
 * One line per size class for a market that has settled, from its whole tape.
 *
 * Near-certain orders are included here, unlike in the live totals: this is an
 * account of money made and lost, and nothing may be missing from it. `limits`
 * should be the ones that applied before the market opened.
 */
export function tierResults(
  spec: MarketSpec,
  result: Side,
  tape: readonly Print[],
  limits: TierThresholds
): TierResult[] {
  const orders = createOrderGrouper(spec).add(tape, limits)
  const trades = orders
    .flatMap((order) => order.prints)
    .sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1))
  const blank = () => ({
    orders: 0,
    yes: 0,
    no: 0,
    profit: 0,
    gain: 0,
    size: 0,
  })
  const sums = { retail: blank(), mid: blank(), whale: blank(), mega: blank() }

  let latest = 0
  for (const { now: order, prints } of orders) {
    const sum = sums[order.tier]
    sum.orders += 1
    sum[order.taker] += order.cost
    const payout = order.taker === result ? cost(PRICE_ONE, order.qty) : 0
    const fees = prints.reduce(
      (total, { price, qty }) =>
        total + tradeFee(price, qty, spec.fees, "taker"),
      0
    )
    sum.profit += payout - order.cost - fees

    // The last trade within the next minute shows where the price went. The final minute has no "later".
    const later = order.ts + LATER_MS
    if (later > spec.closeTs) continue
    while ((trades[latest + 1]?.ts ?? Infinity) <= later) latest += 1
    const trade = trades[latest]
    if (trade === undefined || trade.ts <= order.ts) continue
    const rise = trade.price - order.avgPrice
    sum.gain += order.effective * (order.taker === "yes" ? rise : -rise)
    sum.size += order.effective
  }

  return SIZE_TIERS.map((tier) => {
    const { gain, size, ...sum } = sums[tier]
    return {
      ticker: spec.ticker,
      closeTs: spec.closeTs,
      tier,
      ...sum,
      after60s: size === 0 ? null : gain / size,
    }
  })
}
