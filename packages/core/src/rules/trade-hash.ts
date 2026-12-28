/**
 * A name for what a rule trades, rather than for how it was typed.
 *
 * A rule gets one look at the locked weeks. A change that moves no trade must not
 * buy a second one, so numbers are rounded to the unit the engine uses, and a
 * setting without effect gets a fixed value, before the name is made.
 */
import type { IgnoredInput } from "../backtest"
import type { Entry, ExitPlan, Filters, OrderStyle, Rule } from "../rule"
import { priceFromCents, priceToCents } from "../units"
import { hashOf } from "./hash"
import { withBankroll } from "./size"

/** To the engine's unit of a price: 1/100 of a cent. */
const cents = (value: number): number => priceToCents(priceFromCents(value))
/** For dollars, standard deviations and hundredths of a percent. The engine has no unit for them, and nobody means less than this. */
const hundredths = (value: number): number => Math.round(value * 100) / 100
const share = (value: number): number => Math.round(value * 10_000) / 10_000

/**
 * Rules with the same name trade alike. `ignored` names what the data cannot
 * answer for: rules that differ in nothing else are the same rule there.
 */
export const tradeHash = (
  rule: Rule,
  ignored: readonly IgnoredInput[] = []
): string => hashOf(plainRule(rule, ignored))

/** The rule with everything taken out that moves no trade. Exported for its test. */
export function plainRule(
  rule: Rule,
  ignored: readonly IgnoredInput[] = []
): Rule {
  const filters = plainFilters(rule.filters)
  return {
    ...rule,
    entry: plainEntry(rule.entry),
    filters: {
      ...filters,
      skipNews: filters.skipNews && !ignored.includes("skipNews"),
    },
    order: plainOrder(rule.order, filters),
    exit: plainExit(rule.exit),
    size: plainSize(rule),
    // There is no pause after the only trade, and a rule that buys in turns goes by its turns.
    cooldown:
      rule.maxEntries === 1 || rule.every !== undefined ? 0 : rule.cooldown,
  }
}

function plainEntry(entry: Entry): Entry {
  switch (entry.kind) {
    case "edge":
      return { ...entry, minEdge: cents(entry.minEdge) }
    case "price_move":
      return { ...entry, move: cents(entry.move) }
    case "bitcoin_move":
      return { ...entry, bps: hundredths(entry.bps) }
    case "last_window":
      return { ...entry, sd: hundredths(entry.sd) }
    case "big_orders":
      return { ...entry, dollars: hundredths(entry.dollars) }
    case "leader":
    case "always":
      return entry
  }
}

const plainFilters = (filters: Filters): Filters => ({
  ...filters,
  price: { min: cents(filters.price.min), max: cents(filters.price.max) },
  maxSpread: cents(filters.maxSpread),
})

function plainOrder(
  order: OrderStyle,
  { price, secondsLeft }: Filters
): OrderStyle {
  if (order.kind === "take")
    return {
      ...order,
      // It never pays more than the highest price, however far it may go.
      maxSlippage: Math.min(
        cents(order.maxSlippage),
        cents(price.max - price.min)
      ),
    }
  const { offset, cancelAfter, cancelOnMove } = order
  return {
    ...order,
    offset: cents(offset),
    // It never waits past the last moment to get in, however long it may wait.
    cancelAfter: Math.min(cancelAfter, secondsLeft.max - secondsLeft.min),
    cancelOnMove: cancelOnMove === null ? null : hundredths(cancelOnMove),
  }
}

const plainExit = (exit: ExitPlan): ExitPlan => ({
  ...exit,
  target: exit.target === null ? null : cents(exit.target),
  stop: exit.stop === null ? null : cents(exit.stop),
  targetStyle: exit.target === null ? "wait" : exit.targetStyle,
})

function plainSize(rule: Rule): Rule["size"] {
  const { size } = withBankroll(rule)
  if (size.kind === "contracts") return size
  if (size.kind === "dollars")
    return { ...size, dollars: hundredths(size.dollars) }
  // `withBankroll` leaves none of the old ones.
  if ("maxDollars" in size) return size
  const fraction = share(size.fraction)
  const bankroll = hundredths(size.bankroll)
  const cap = size.cap === null ? null : hundredths(size.cap)
  // The stake is never more than its share of the bankroll, so a higher cap stops nothing.
  const isHigh = cap !== null && cap >= fraction * bankroll
  return { ...size, fraction, bankroll, cap: isHigh ? null : cap }
}
