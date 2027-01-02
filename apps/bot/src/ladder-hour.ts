/**
 * The hours that a ladder rule trades (`rules/ladder.ts` in `@ktrader/core`), as the
 * trader needs them: which hour is on, which strike a look at it is about, and what
 * lies on it already. Pure: the trader passes in the contracts that it knows.
 */
import type {
  MarketSpec,
  MarketView,
  Order,
  Rule,
  SizeChoices,
  StakeShares,
} from "@ktrader/core"
import { stakesOfHour } from "@ktrader/core"
import { flatPosition } from "@ktrader/core/risk/account"
import { openOrders } from "@ktrader/core/risk/order-machine"
import {
  nearestStrikes,
  tradingWindow,
  windowStrike,
} from "@ktrader/core/rules/ladder"
import { bestStrike } from "@ktrader/core/sim/ladder-step"

import { heldByBot, heldByLeg, legOfOrder, together, unowned } from "./legs"
import type { LegRun } from "./legs"
import type { Books } from "./saved"

/**
 * The contracts of one strategy, put together by hour: one entry for each event whose
 * last quarter has begun. `spec` is any contract of it that is open, for what all of
 * them share, and `hour` has them all.
 */
export function hoursOf<T extends { spec: MarketSpec }>(
  rule: Pick<Rule, "market">,
  traded: readonly T[],
  now: number
): (T & { hour: MarketSpec[] })[] {
  const events = new Map<string, T[]>()
  for (const one of traded) {
    const { eventTicker } = one.spec
    if (now >= tradingWindow(rule, one.spec).openTs)
      events.set(eventTicker, [...(events.get(eventTicker) ?? []), one])
  }
  return [...events.values()].flatMap((contracts) => {
    const any =
      contracts.find(({ spec }) => spec.status === "open") ?? contracts[0]
    return any ? [{ ...any, hour: contracts.map(({ spec }) => spec) }] : []
  })
}

/** One look at a market. For one that is a single contract the last two are false. */
export interface MarketLook {
  /** The contract that it is about: of an hour, one strike. */
  view: MarketView
  /** Nobody knows which strikes the look is about. The view is that of any contract then, and nothing may be bought by it. */
  isBlind: boolean
  /** One of the strikes has no price that is new enough, and it could be the best one. */
  isPartial: boolean
}

/**
 * Which strike of an hour a look is about: the best one of those around the strike of
 * the 15-minute window (`bestStrike`), as far as they have a price. Null when none of
 * them can be seen.
 *
 * @param hour The contracts of the hour.
 * @param listed Everything that is listed. The 15-minute window is found there.
 * @param viewOf What the rule sees of one contract.
 * @param orders The open orders that the rule sees: those on every strike of the hour.
 * @param maxQuoteAgeMs The owner's limit on the age of a price.
 */
export function lookAtHour(
  rule: Rule,
  hour: readonly MarketSpec[],
  listed: Iterable<MarketSpec>,
  viewOf: (spec: MarketSpec) => MarketView | null,
  orders: readonly Order[],
  maxQuoteAgeMs: number | null
): MarketLook | null {
  const open = hour.filter(({ status }) => status === "open")
  const [any] = open
  if (any === undefined) return null
  const strike = windowStrike(any, listed)
  const strikes = strike === null ? [] : nearestStrikes(hour, strike)
  if (strikes.length === 0) {
    const view = viewOf(any)
    return (
      view && { view: { ...view, orders }, isBlind: true, isPartial: false }
    )
  }
  const views = strikes
    .filter((spec) => open.includes(spec))
    .flatMap((spec) => viewOf(spec) ?? [])
  const priced = views.filter(
    ({ quoteAgeMs }) =>
      Number.isFinite(quoteAgeMs) && quoteAgeMs <= (maxQuoteAgeMs ?? Infinity)
  )
  const view = bestStrike(rule, priced.length > 0 ? priced : views)
  return (
    view && {
      view: { ...view, orders },
      isBlind: false,
      isPartial: priced.length < views.length,
    }
  )
}

/**
 * The open orders that a ladder rule sees, on every strike of an hour: its own. A run of
 * one rule sees all orders there, as `ordersOfLeg` has it for one contract.
 */
export const ordersOnHour = (
  ledger: Books["ledger"],
  run: LegRun,
  leg: string | null,
  isOfHour: (ticker: string) => boolean
): Order[] =>
  openOrders(ledger).filter(
    (one) =>
      isOfHour(one.ticker) && (leg === null || legOfOrder(run, one) === leg)
  )

/**
 * What lies on an hour already, for the stake of a ladder rule. For a strategy of a set
 * with `oneStake` it is all that the bot's strategies hold and that the others have on
 * order, beside what this one bought itself. Anywhere else it is what this one bought.
 * Without `ownOnly`, what a person bought by hand counts in both.
 * `Trader.stakeOf` does the same for a rule that trades one contract.
 *
 * @param isOfHour Whether a contract belongs to the hour. All strikes count, not only those that a look is about.
 */
export function lyingOnHour(
  {
    account: { positions },
    ledger,
    parts,
    shares,
  }: Pick<Books, "account" | "ledger" | "parts" | "shares">,
  run: LegRun,
  leg: string | null,
  { oneStake, ownOnly }: Pick<SizeChoices, "oneStake" | "ownOnly">,
  isOfHour: (ticker: string) => boolean
): Pick<StakeShares, "held" | "own"> {
  const isShared = leg !== null && oneStake === true
  const orders = openOrders(ledger)
  const strikes = new Set(
    [
      ...Object.keys(positions),
      // The account is flat where two strategies hold opposite sides.
      ...Object.keys(parts),
      // It is flat too where a person sold what the bot bought.
      ...(ownOnly ? Object.keys(shares) : []),
      ...orders.map(({ ticker }) => ticker),
    ].filter(isOfHour)
  )
  const { held, own } = stakesOfHour(
    [...strikes].map((ticker) => {
      const byBot = heldByBot(shares, ticker)
      const bought = leg === null ? byBot : heldByLeg(parts, leg, ticker)
      const others = orders.filter(
        (one) => one.ticker === ticker && legOfOrder(run, one) !== leg
      )
      if (ownOnly) return { held: byBot, others, own: bought }
      const held = positions[ticker] ?? flatPosition(ticker)
      const byHand = unowned(held, leg === null ? shares : parts, ticker)
      return {
        held,
        others,
        own: isShared ? bought : together(bought, byHand),
      }
    })
  )
  return isShared ? { held, own } : { own }
}
