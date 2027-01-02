/**
 * The variables of Kalshi's minute bars: the best prices at the end of the newest minute, how wide they are, what an
 * order would cost there, how far the price went and came since the open, and how much traded.
 *
 * They are for markets whose order book nobody kept. Where a book is there, the variables of the book are a minute
 * younger. Nobody states the age of the bars: none of these is made.
 */
import { feePerContract } from "../fees"
import type { Liquidity } from "../fees"
import { logit } from "../learning/odds"
import type { PriceBand } from "../market"
import { snapDown, tickUp } from "../ticks"
import { CONTRACT, PRICE_ONE } from "../units"
import type { Price } from "../units"
import { whileOpen } from "./contract-variables"
import type { MarketFacts, MinuteBar } from "./events"
import type { Variable } from "./registry"
import type { VariableSettings } from "./settings"

const PRICE = "1/10,000 dollar"

/** Both sides of the book at the end of a minute. Null while one is empty. */
function sidesOf({ bid, ask }: MinuteBar) {
  return bid === null || ask === null
    ? null
    : { bid, ask, middle: (bid + ask) / 2, spread: ask - bid }
}

const middleOf = (bar: MinuteBar): number | null => sidesOf(bar)?.middle ?? null

/** The valid prices around `price` and how far apart they are. Null at the ends of the scale. */
function stepAt(price: number, bands: readonly PriceBand[]): number | null {
  const below = snapDown(price, bands)
  const above = below === null ? null : tickUp(below, bands)
  return below === null || above === null ? null : above - below
}

/** How many steps of price the ask is above the bid. */
export function stepsBetween(
  bid: Price,
  ask: Price,
  bands: readonly PriceBand[]
): number {
  let steps = 0
  for (
    let price = tickUp(bid, bands);
    price !== null && price <= ask;
    price = tickUp(price, bands)
  )
    steps += 1
  return steps
}

export function minutesOf({
  ageSeconds,
  minuteSpans = [],
}: VariableSettings): Variable[] {
  const { minutes: age, facts: factsAge } = ageSeconds
  if (age === undefined) return []
  const base = { version: 1, of: "market", unit: "itself" } as const

  const newest = (
    name: string,
    rawUnit: string,
    meaning: string,
    read: (bar: MinuteBar) => number | null,
    unit: Variable["unit"] = "itself"
  ): Variable => ({
    ...base,
    name,
    rawUnit,
    unit,
    meaning,
    inputs: { minutes: age },
    raw(view) {
      const bar = view.minute(age)
      return bar && read(bar)
    },
  })
  const AT = "at the end of the newest minute. Null while a side is empty"

  const prices = [
    newest(
      "minute_bid",
      PRICE,
      "The best bid at the end of the newest minute. Null without one.",
      ({ bid }) => bid
    ),
    newest(
      "minute_ask",
      PRICE,
      "The best ask at the end of the newest minute. Null without one.",
      ({ ask }) => ask
    ),
    newest("minute_middle", PRICE, `Halfway between both, ${AT}.`, middleOf),
    newest(
      "minute_log_odds",
      "log-odds",
      `The middle price as log-odds, ${AT}: a cent near 0 or 100 counts for more than one at 50.`,
      (bar) => {
        const middle = middleOf(bar)
        return middle === null ? null : logit(middle / PRICE_ONE)
      }
    ),
    newest(
      "minute_from_half",
      PRICE,
      `How far the middle price is from 50 cents, either way, ${AT}. 50 cents less this is its distance from the nearer of 0 and 100.`,
      (bar) => {
        const middle = middleOf(bar)
        return middle === null ? null : Math.abs(middle - PRICE_ONE / 2)
      }
    ),
    newest(
      "minute_spread",
      PRICE,
      `Best ask less best bid, ${AT}.`,
      (bar) => sidesOf(bar)?.spread ?? null
    ),
    newest(
      "minute_spread_share",
      "share",
      `The same as a share of the middle price, ${AT}.`,
      (bar) => {
        const sides = sidesOf(bar)
        return sides && sides.spread / sides.middle
      }
    ),
    newest(
      "minute_last_price",
      PRICE,
      "The price of the last trade of the newest minute. Null when nobody traded in it.",
      ({ price }) => price?.close ?? null
    ),
    newest(
      "open_interest",
      "contracts",
      "How many contracts are open at the end of the newest minute. Null when its bar does not say.",
      ({ openInterest }) =>
        openInterest === null ? null : openInterest / CONTRACT,
      "usual"
    ),
  ]

  /** The bar of the newest minute and those of so many before it. */
  const barsFrom = (back: number) => ({ minutes: { ago: age + back * 60 } })
  const spans = minuteSpans.flatMap((span): Variable[] => [
    {
      ...base,
      name: `minute_move_${span}m`,
      readsFrom: barsFrom(span),
      rawUnit: PRICE,
      meaning: `How far the middle price moved over the last ${span} min, up to the end of the newest one. Null when a bar at either end is missing or has an empty side.`,
      inputs: { minutes: age },
      raw(view) {
        const [before, now] = [view.minute(age, span), view.minute(age)]
        const [from, to] = [before && middleOf(before), now && middleOf(now)]
        return from === null || to === null ? null : to - from
      },
    },
    {
      ...base,
      name: `minute_contracts_${span}m`,
      readsFrom: barsFrom(span - 1),
      rawUnit: "contracts",
      unit: "usual",
      meaning: `Contracts that traded in the last ${span} whole min. Null when the bar of one of them is missing.`,
      inputs: { minutes: age },
      raw(view) {
        const qty = view.minuteQty(age, span)
        return qty === null ? null : qty / CONTRACT
      },
    },
    {
      ...base,
      name: `open_interest_change_${span}m`,
      readsFrom: barsFrom(span),
      rawUnit: "contracts",
      unit: "usual",
      meaning: `How many more contracts are open than ${span} min before. Null when a bar at either end is missing or does not say.`,
      inputs: { minutes: age },
      raw(view) {
        const before = view.minute(age, span)?.openInterest ?? null
        const now = view.minute(age)?.openInterest ?? null
        return before === null || now === null
          ? null
          : (now - before) / CONTRACT
      },
    },
  ])

  // The rest needs to know which prices the contract has, what it costs, or when it opened.
  if (factsAge === undefined) return [...prices, ...spans]

  const withFacts = (
    name: string,
    rawUnit: string,
    meaning: string,
    read: (bar: MinuteBar, facts: MarketFacts) => number | null
  ): Variable => ({
    ...base,
    name,
    rawUnit,
    meaning,
    inputs: { minutes: age, facts: factsAge },
    raw(view) {
      const [bar, facts] = [view.minute(age), view.facts(factsAge)]
      return bar && facts && read(bar, facts)
    },
  })
  const fee = (
    name: string,
    meaning: string,
    side: "bid" | "ask",
    liquidity: Liquidity
  ): Variable =>
    withFacts(
      name,
      PRICE,
      `${meaning}, before Kalshi rounds it up. Null without that price, and for a series with a fee of its own for each market.`,
      (bar, { fees }) => {
        const price = bar[side]
        return price === null || fees.kind === "flat"
          ? null
          : feePerContract(price, fees, liquidity)
      }
    )
  const soFar = (
    name: string,
    meaning: string,
    read: (range: { high: Price; low: Price }) => number
  ): Variable => ({
    ...base,
    name,
    rawUnit: PRICE,
    meaning: `${meaning} since the open, by whole minutes. Null before the first one, when a bar since the open is missing, and outside the contract's own time.`,
    inputs: { minutes: age, facts: factsAge, clock: 0 },
    readsFrom: { minutes: { since: "open" } },
    raw(view) {
      const facts = whileOpen(view, factsAge)
      const range = facts && view.minuteRange(age, facts.openTs)
      return range && read(range)
    },
  })

  return [
    ...prices,
    ...spans,
    withFacts(
      "price_step",
      PRICE,
      `How far apart the prices are that the contract can trade at, around the middle price ${AT}.`,
      (bar, { bands }) => {
        const middle = middleOf(bar)
        return middle === null ? null : stepAt(middle, bands)
      }
    ),
    withFacts(
      "minute_spread_steps",
      "steps",
      `How many steps of price the best ask is above the best bid, ${AT}. 1: no order fits between them.`,
      (bar, { bands }) => {
        const sides = sidesOf(bar)
        return sides && stepsBetween(sides.bid, sides.ask, bands)
      }
    ),
    fee(
      "taker_fee_yes",
      "The fee on a contract for who buys YES at the best ask of the newest minute",
      "ask",
      "taker"
    ),
    fee(
      "taker_fee_no",
      "The fee on a contract for who buys NO from the best bid of the newest minute",
      "bid",
      "taker"
    ),
    fee(
      "maker_fee_yes",
      "The fee on a contract for who waits with others at the best bid of the newest minute",
      "bid",
      "maker"
    ),
    fee(
      "maker_fee_no",
      "The fee on a contract for who waits with others at the best ask of the newest minute",
      "ask",
      "maker"
    ),
    soFar("high_so_far", "The highest price of a trade", ({ high }) => high),
    soFar("low_so_far", "The lowest price of a trade", ({ low }) => low),
    soFar(
      "range_so_far",
      "The highest price of a trade less the lowest",
      ({ high, low }) => high - low
    ),
  ]
}
