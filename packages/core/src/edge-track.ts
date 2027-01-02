/**
 * How much of the edge that a rule expects really arrives, measured on the bot's
 * own settled trades, and what that does to the stakes.
 *
 * When the bot buys, the rule expects an edge: what the contract is worth by the
 * rule's odds, minus the price and the fee. When the market has its result, the
 * trade has made something: the result, or the sale, less what was paid and the
 * fees. A price that was worse than the one the rule decided on is in there too.
 * What the exchange rounds off the balance is not: it is up to a hundredth of a cent
 * for each fill, so a cent a contract for an order of a hundredth of a contract, and
 * the edge of a contract does not depend on the size of its order.
 * The tally keeps both sums. The share of the expected edge that arrived is
 *
 *     (prior + made) / (prior + expected)
 *
 * and the Kelly stake is multiplied by it, held between 0 and 1. A part of a set
 * that grows (`PlanMarket.grows`) reads it as (prior x from + made) / (prior +
 * expected), where `from` is the part of a stake that the tests vouch for. It
 * starts there, grows to a whole stake while its trades bring in what the rule
 * expects, and falls to nothing when they do not. With `from` 1 the two are one.
 *
 * The prior stands
 * for the tests: so many orders that brought in all of the edge the rule expects.
 * Without it a handful of trades would decide, because the result of one trade is
 * many times larger than its edge.
 *
 * Both sums are kept per order and per contract: every settled order adds its
 * expected cents a contract and its made cents a contract, whatever its size. In
 * plain dollars last week's orders would outweigh everything before them as soon
 * as the account has grown, and the prior with them.
 *
 * Older orders fade: after one half-life an order counts half. So a share that
 * fell comes back by itself, with new trades or with time.
 *
 * The sums are measures, not money on the books, so they are not whole numbers.
 */
import type { MarketView } from "./engine"
import { paidFor } from "./market"
import type { Ending, Side } from "./market"
import type { RunMode } from "./orders"
import { holdsToResult } from "./rule"
import type { Rule } from "./rule"
import { edgeAt, entryCost, entryPrice, stakeOddsOf } from "./rules/signal"
import { onceForEach } from "./rules/hash"
import { tradeHash } from "./rules/trade-hash"
import { CONTRACT, DOLLAR, PRICE_ONE } from "./units"
import type { Micros, Qty } from "./units"

const DAY_MS = 24 * 3_600_000

/** How the stakes follow the measured edge. The owner's setting. */
export interface EdgeFollowing {
  /** False leaves every stake as the rule asks for it. The tally is kept all the same. */
  follows: boolean
  /** The tests count as this many settled orders that brought in all of the edge the rule expects. More makes the share slower and steadier. */
  priorOrders: number
  /** After this many days a settled order counts half. */
  halfLifeDays: number
}

/**
 * What an account starts with. A thousand orders and thirty days are what the
 * simulations on the tested trades found best: a smaller prior or a shorter
 * half-life follows luck and costs growth while the edge is fine, larger ones
 * react later when it goes.
 */
export const DEFAULT_EDGE: EdgeFollowing = {
  follows: true,
  priorOrders: 1_000,
  halfLifeDays: 30,
}

/**
 * The name of the tally that a strategy's trades count in. Rules that trade alike
 * share it, and so do rules that differ in the size written in them: the measure
 * is for each contract, so other stakes do not start it over. Paper and real money
 * are measured apart, because their fills are not the same.
 *
 * @param leg Where one bot trades several strategies at once: the id of this one. Then every strategy has a tally of its own, so one that loses its edge lowers its own stakes and no others.
 */
export const tallyKey = (mode: RunMode, rule: Rule, leg?: string): string =>
  [mode, ...(leg === undefined ? [] : [leg]), unsizedHash(rule)].join(":")

/** What a rule trades, whatever its size. */
const unsizedHash = onceForEach((rule: Rule): string =>
  tradeHash({ ...rule, size: { kind: "contracts", contracts: 1 } })
)

/**
 * The edge the rule expects of one contract that it buys on `side` right now: what
 * the contract is worth by the odds the rule goes by, minus the price it would pay
 * and the fee. It is the edge that the Kelly stake is worked out from. Null when
 * the rule has no odds or no price for it.
 */
export function expectedEdge(
  rule: Rule,
  side: Side,
  view: MarketView
): Micros | null {
  const { entry } = rule
  const price = entryPrice(rule, side, view)
  const which = entry.kind === "edge" ? entry.odds : "blended"
  // The stake of a rule with a model of the stake goes by that model's edge, so that is the edge measured.
  const staked = stakeOddsOf(rule, side, view)
  const edge =
    rule.stakeModelVersion === undefined
      ? edgeAt(rule, side, price, view, which)
      : staked === null || price === null
        ? null
        : staked * PRICE_ONE - entryCost(rule, price, view)
  return edge === null ? null : Math.round(edge * (DOLLAR / PRICE_ONE))
}

/** One contract of a signal that no order went out for. */
export interface UnboughtContract {
  /** The edge the rule expected of it. */
  expected: Micros
  /** What it would have cost with its fee, at the price the rule saw. */
  cost: Micros
}

/**
 * One contract of a signal whose order did not leave for want of money, so that
 * the measure goes on while a strategy cannot trade. It counts as bought at the
 * price the rule saw and held to the result. For a rule that bids first that is what
 * it pays when nobody meets its bid, so its measure is never better than its orders.
 *
 * Null where nobody can say what an order would have made: the rule has no odds
 * or no price, its order waits in the book and may never fill, or the rule sells
 * before the result at a price that nobody knows now.
 */
export function unboughtContract(
  rule: Rule,
  side: Side,
  view: MarketView
): UnboughtContract | null {
  if (rule.order.kind !== "take" || !holdsToResult(rule)) return null
  const price = entryPrice(rule, side, view)
  const expected = expectedEdge(rule, side, view)
  if (price === null || expected === null) return null
  const cost = Math.round(entryCost(rule, price, view) * (DOLLAR / PRICE_ONE))
  return { expected, cost }
}

/** What an unbought contract would have made, once its market has its result. */
export const unboughtMade = (
  { cost }: Pick<UnboughtContract, "cost">,
  side: Side,
  result: Ending
): Micros => paidFor(side, result) * (DOLLAR / PRICE_ONE) - cost

export interface EdgeTally {
  /** When the sums were last faded. 0 before the first trade. */
  ts: number
  /** Settled orders, each counted once however large it was. */
  orders: number
  /** The edge the rule expected of them, a contract: micro-dollars, summed over the orders. */
  expected: number
  /** What they made a contract after fees and before rounding, summed the same way. */
  made: number
  /** The same two for all contracts together, and the contracts: for the page, which says it in dollars. */
  expectedMoney: number
  madeMoney: number
  contracts: number
}

export const NO_TALLY: EdgeTally = {
  ts: 0,
  orders: 0,
  expected: 0,
  made: 0,
  expectedMoney: 0,
  madeMoney: 0,
  contracts: 0,
}

/** One market that has its result, as far as one run traded it. */
export interface SettledTrade {
  /** When the result was booked. */
  ts: number
  /** How many orders bought into it. */
  orders: number
  /** The contracts they bought. */
  qty: Qty
  /** The edge the rule expected of all of them when it bought, in micro-dollars. */
  expected: number
  /** What the trade made after fees and before rounding, in micro-dollars. */
  made: number
}

/** The tally as it counts at `now`: everything in it weighs less by half for every half-life that has passed. */
export function fadeTally(
  tally: EdgeTally,
  now: number,
  halfLifeDays: number
): EdgeTally {
  const passed = now - tally.ts
  // A clock that went back, or no half-life at all, fades nothing.
  if (!(passed > 0) || !(halfLifeDays > 0)) return tally
  const keep = 0.5 ** (passed / (halfLifeDays * DAY_MS))
  return {
    ts: now,
    orders: tally.orders * keep,
    expected: tally.expected * keep,
    made: tally.made * keep,
    expectedMoney: tally.expectedMoney * keep,
    madeMoney: tally.madeMoney * keep,
    contracts: tally.contracts * keep,
  }
}

/** The tally with one more settled trade in it. A trade without an order or without a contract adds nothing. */
export function addTrade(
  tally: EdgeTally,
  trade: SettledTrade,
  halfLifeDays: number
): EdgeTally {
  const faded = fadeTally(tally, trade.ts, halfLifeDays)
  const contracts = trade.qty / CONTRACT
  const sound =
    trade.orders > 0 &&
    contracts > 0 &&
    Number.isFinite(trade.expected) &&
    Number.isFinite(trade.made)
  if (!sound) return faded
  return {
    ts: Math.max(faded.ts, trade.ts),
    orders: faded.orders + trade.orders,
    expected: faded.expected + (trade.orders * trade.expected) / contracts,
    made: faded.made + (trade.orders * trade.made) / contracts,
    expectedMoney: faded.expectedMoney + trade.expected,
    madeMoney: faded.madeMoney + trade.made,
    contracts: faded.contracts + contracts,
  }
}

/** What the tally says right now. */
export interface EdgeReading {
  /** What the Kelly stake is multiplied by: the measured share, held between 0 and 1. For a part that grows it is the part of a whole stake. */
  share: number
  /** The share of the expected edge that arrived, with the prior counted in. It can be above 1 and below 0. */
  measured: number
  /** Settled orders in the tally, with older ones counting less. */
  orders: number
  /** The contracts of those orders. */
  contracts: number
  /** What the rule expected of them, in micro-dollars. */
  expected: Micros
  /** What they made. */
  made: Micros
}

/**
 * Reads the tally at `now`. Before the first settled trade, and for a rule that
 * expects no edge of its trades, there is nothing to measure against: the share
 * is `from` and the stakes are as they began.
 *
 * @param from Below 1, the share of the stake that a growing part began with (`growsFrom`). One that is not a number of 0 to 1 counts as 1.
 */
export function readEdge(
  tally: EdgeTally | undefined,
  now: number,
  {
    priorOrders,
    halfLifeDays,
  }: Pick<EdgeFollowing, "priorOrders" | "halfLifeDays">,
  from = 1
): EdgeReading {
  const start = from >= 0 && from < 1 ? from : 1
  const { orders, expected, made, expectedMoney, madeMoney, contracts } =
    fadeTally(tally ?? NO_TALLY, now, halfLifeDays)
  const counts = {
    orders,
    contracts,
    expected: Math.round(expectedMoney),
    made: Math.round(madeMoney),
  }
  if (!(orders > 0) || !(expected > 0))
    return { share: start, measured: start, ...counts }
  // So many orders at the edge that the rule expects of an order on average.
  const prior = Math.max(0, priorOrders) * (expected / orders)
  const measured = (prior * start + made) / (prior + expected)
  return { share: Math.min(1, Math.max(0, measured)), measured, ...counts }
}

/** A share as a person reads it: "82%". Nothing that is there is called 0%, and nothing that is short of all of it 100%. */
export const sharePercent = (share: number): string => {
  const whole = Math.round(share * 100)
  if (whole <= 0) return "less than 1%"
  if (whole >= 100) return "more than 99%"
  return `${whole}%`
}

/**
 * What the edge following does right now, in one sentence.
 *
 * The share holds the rule's own estimate beside the trades, so in between all
 * and nothing the sentence names both. The trades alone are `made` and `expected`
 * of the reading, and whoever shows the sentence shows those beside it.
 *
 * @param follows Whether the stakes follow the share: the owner's setting, and only for a stake by the edge.
 * @param from The same as `readEdge` took for this reading. Below 1 the sentence says where the stake is and where it began.
 * @param hasLeast Whether the owner set a smallest trade (`hasSmallestTrade`). A stake of nothing is raised to it.
 */
export function edgeSentence(
  reading: EdgeReading,
  follows: boolean,
  from = 1,
  hasLeast = false
): string {
  const { share, measured, orders } = reading
  const least = hasLeast ? "your smallest trade" : "a hundredth of a contract"
  if (follows && from < 1) return grownSentence(share, orders, from, least)
  if (!(orders > 0))
    return follows
      ? "No trade of this strategy has settled yet, so stakes are at 100%."
      : "No trade of this strategy has settled yet."
  const found =
    measured >= 1
      ? "Trades brought in all of the edge the rule expected"
      : share <= 0
        ? "Trades brought in none of the edge the rule expected"
        : `The trades and the rule's own estimate together come to ${sharePercent(share)} of the edge the rule expected`
  if (!follows) return `${found}. Stakes do not follow it.`
  if (measured >= 1) return `${found}, so stakes are at 100%.`
  if (share <= 0)
    return `${found}, so the bot buys ${least} on a signal until they do.`
  return `${found}, so stakes are at ${sharePercent(share)}.`
}

/** `edgeSentence` for a part that grows, while the stakes follow. */
function grownSentence(
  share: number,
  orders: number,
  from: number,
  least: string
): string {
  const began = sharePercent(from)
  if (!(orders > 0))
    return `No trade of this strategy has settled yet, so stakes are at ${began} of a whole stake.`
  if (share <= 0)
    return `Its stakes fell to nothing. They began at ${began}. The bot buys ${least} on a signal until its trades earn them back.`
  const now =
    share >= 1 ? "a whole stake" : `${sharePercent(share)} of a whole stake`
  return `Its stakes are at ${now}. They began at ${began}.`
}
