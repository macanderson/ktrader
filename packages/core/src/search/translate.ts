/**
 * Between the two forms of a rule: the one that the search scores (`rule.ts`) and the one
 * that the backtest, the paper accounts and the bots run (`Rule`). Both ways have to
 * trade the same, and `parity.test.ts` checks it on made-up days.
 *
 * Not every rule of the search has a `Rule`. One that looks at a value which no `Rule` can
 * ask for answers with a sentence that says which. It is then replayed through the
 * backtest's own hook for programs (`confirm.ts`), and before it can trade on paper
 * somebody writes it as a strategy of its own.
 */
import type { Entry, Filters, Rule } from "../rule"
import { parseRule } from "../rules/schema"
import type { Comparison, Condition, SearchExit, SearchRule } from "./rule"
import { canonicalRule, isHold } from "./rule"

const NOW = { kind: "now" } as const

const where = (
  variable: string,
  comparison: Comparison,
  threshold: number,
  lookback = 0
): Condition => ({ variable, lookback, transform: NOW, comparison, threshold })

const wholeMinutes = (seconds: number): boolean => seconds % 60 === 0

/** What a signal asks of the side that is bought, or why the search has no such condition. */
function signalOf(entry: Entry): Condition[] | string {
  switch (entry.kind) {
    case "edge": {
      // Without these it would be searched by the odds of the fixed numbers.
      if (entry.numbers === "package")
        return "Its odds come from a package of contract types."
      if (entry.numbers === "variables")
        return "Its odds come from a model over variables."
      if (entry.odds === "blended" && entry.numbers !== "nightly")
        return "It mixes the price with the odds of the fixed numbers."
      const variable =
        entry.odds === "blended"
          ? "edge-blended@1"
          : entry.numbers === "nightly"
            ? "edge@1"
            : "edge-fixed@1"
      return [
        where(variable, "at_least", entry.minEdge),
        ...(entry.maxEdge === undefined
          ? []
          : [where(variable, "below", entry.maxEdge)]),
      ]
    }
    case "price_move":
    case "bitcoin_move": {
      if (!wholeMinutes(entry.seconds))
        return "It looks back a part of a minute."
      const size = entry.kind === "price_move" ? entry.move : entry.bps
      const variable =
        entry.kind === "price_move" ? "price-move@1" : "index-move@1"
      const back = entry.seconds / 60
      return entry.stance === "follow"
        ? [
            where(variable, "at_least", size, back),
            where(variable, "above", 0, back),
          ]
        : [
            where(variable, "at_most", -size, back),
            where(variable, "below", 0, back),
          ]
    }
    case "leader":
      return [
        where("middle@1", entry.pick === "leader" ? "above" : "below", 50),
      ]
    case "last_window":
      return entry.stance === "follow"
        ? [
            where("last-window@1", "at_least", entry.sd),
            where("last-window@1", "above", 0),
          ]
        : [
            where("last-window@1", "at_most", -entry.sd),
            where("last-window@1", "below", 0),
          ]
    case "big_orders":
      return "Saved days have no size of single trades."
    case "always":
      return entry.side === "both"
        ? "It quotes both sides at once."
        : [
            where("side-yes@1", "at_least", entry.side === "yes" ? 1 : 0),
            where("side-yes@1", "at_most", entry.side === "yes" ? 1 : 0),
          ]
  }
}

/** A `Rule` as the search scores it, or why it cannot, in one sentence. */
export function fromRule(rule: Rule): SearchRule | string {
  const { entry, filters, order, exit, size, maxEntries, every } = rule
  if (rule.market !== "updown") return "It trades no up-or-down contract."
  if (rule.stakeModelVersion !== undefined)
    return "Its stake goes by a model over variables."
  if (size.kind !== "contracts") return "Its size depends on the price."
  const signal = signalOf(entry)
  if (typeof signal === "string") return signal
  if (filters.skipNews)
    return "It stays out around news, and the search has no calendar."
  if (exit.onReversal) return "It sells when its signal turns."
  if (exit.target !== null && exit.targetStyle === "wait")
    return "Its profit target waits."
  if (every !== undefined && every !== 60)
    return "It buys in turns of another length than a minute."
  const waits = order.kind === "wait"
  if (waits && (order.cancelOnMove !== null || order.cancelAfter !== 60))
    return "Its orders wait another time than a minute, or go when the underlying moves."
  if (waits && (order.offset !== 0 || entry.kind === "edge"))
    return "Its orders wait above the best bid, or go by the edge at their own price."
  if (every === undefined && maxEntries > 1)
    return "It makes one trade after the other in a market."
  const { secondsLeft, price, maxSpread, hours } = filters
  const when = [
    ...signal,
    // An order that waits needs some of the time that the filter leaves.
    where("minutes-left@1", waits ? "above" : "at_least", secondsLeft.min / 60),
    where("minutes-left@1", "at_most", secondsLeft.max / 60),
    where(waits ? "bid@1" : "price@1", "at_least", price.min),
    where(waits ? "bid@1" : "price@1", "at_most", price.max),
    where("spread@1", "at_most", maxSpread),
  ]
  if (hours !== null) {
    // Until 0 is until midnight.
    if (hours.from >= hours.to && hours.to !== 0)
      return "Its hours go past midnight."
    when.push(where("hour@1", "at_least", hours.from))
    if (hours.to !== 0) when.push(where("hour@1", "below", hours.to))
  }
  const found = canonicalRule({
    form: 1,
    when,
    order: waits ? { kind: "wait" } : { kind: "take" },
    exit: {
      target: exit.target,
      stop: exit.stop,
      stopLine: exit.stopLine ?? null,
      after: exit.after,
      beforeClose: exit.beforeClose,
    },
    most: maxEntries,
  })
  return found ?? "Its conditions shut each other out."
}

/** The bounds that conditions set on one column. */
interface Range {
  from: Condition | null
  to: Condition | null
}

const exitOf = ({ stopLine, ...exit }: SearchExit): Rule["exit"] => ({
  ...exit,
  ...(stopLine !== null && { stopLine }),
  onReversal: false,
  targetStyle: "take",
})

/** The smallest step of a price in cents, for the difference between "above" and "at least". */
const STEP = 0.1

/**
 * A rule of the search as a `Rule`, or why there is none, in one sentence. Every bound
 * that the search rule has is in it exactly, or there is none: a rule that trades nearly
 * the same is another rule.
 */
export function toRule(given: SearchRule, contracts = 1): Rule | string {
  const ranges = new Map<string, Range>()
  for (const one of given.when) {
    if (one.transform.kind !== "now")
      return `No strategy rule can ask for a ${one.transform.kind} of ${one.variable}.`
    const key = `${one.variable}/${one.lookback}`
    const range = ranges.get(key) ?? { from: null, to: null }
    if (one.comparison === "at_least" || one.comparison === "above")
      range.from = one
    else range.to = one
    ranges.set(key, range)
  }
  const take = (key: string): Range => {
    const range = ranges.get(key) ?? { from: null, to: null }
    ranges.delete(key)
    return range
  }
  const minutes = take("minutes-left@1/0")
  // The price filter of a strategy rule is about what its own order pays.
  const price = take(given.order.kind === "wait" ? "bid@1/0" : "price@1/0")
  const spread = take("spread@1/0")
  const hour = take("hour@1/0")
  if (spread.from) return "No strategy rule can ask for a wide spread."
  // Minutes and hours are whole at every look, so an open end moves to the next whole one.
  const from = (range: Range, least: number): number =>
    range.from
      ? range.from.comparison === "above"
        ? Math.floor(range.from.threshold) + 1
        : Math.ceil(range.from.threshold)
      : least
  const to = (range: Range, most: number): number =>
    range.to
      ? range.to.comparison === "below"
        ? Math.ceil(range.to.threshold) - 1
        : Math.floor(range.to.threshold)
      : most
  const waits = given.order.kind === "wait"
  const fewest = from(minutes, 1)
  const filters: Filters = {
    secondsLeft: {
      min: (waits ? fewest - 1 : fewest) * 60,
      max: to(minutes, 15) * 60,
    },
    // Every price is a whole number of tenths of a cent.
    price: {
      min: price.from
        ? tenths(price.from.threshold, price.from.comparison === "above", "up")
        : STEP,
      max: price.to
        ? tenths(price.to.threshold, price.to.comparison === "below", "down")
        : 100 - STEP,
    },
    maxSpread: spread.to
      ? tenths(spread.to.threshold, spread.to.comparison === "below", "down")
      : 100,
    hours: null,
    skipNews: false,
  }
  const [begin, end] = [from(hour, 0), to(hour, 23) + 1]
  if (begin >= end) return "No hour fits."
  // Until midnight is until 0 there, and all day is no bound at all.
  if (begin > 0 || end < 24) filters.hours = { from: begin, to: end % 24 }
  if (filters.secondsLeft.min > filters.secondsLeft.max)
    return "No look is left between its times."
  if (filters.price.min > filters.price.max) return "No price fits."
  if (filters.maxSpread < STEP) return "No spread fits."
  const entry = entryOf(given, ranges)
  if (typeof entry === "string") return entry
  // In turns of a minute the bot looks when the search looked, and not at every second between.
  const inTurns = !waits && isHold({ ...given.exit, stopLine: null })
  if (filters.secondsLeft.min === filters.secondsLeft.max)
    filters.secondsLeft.max += 30
  const made: Rule = {
    version: 1,
    market: "updown",
    entry,
    filters,
    order:
      given.order.kind === "wait"
        ? {
            kind: "wait",
            offset: 0,
            cancelAfter: 60,
            cancelOnMove: null,
          }
        : { kind: "take", maxSlippage: 0 },
    exit: exitOf(given.exit),
    size: { kind: "contracts", contracts },
    maxEntries: given.most,
    cooldown: 60,
    ...(inTurns && { every: 60 }),
  }
  const parsed = parseRule(made)
  return parsed.ok
    ? made
    : (parsed.problems[0]?.message ?? "It is no valid strategy rule.")
}

/** The nearest tenth of a cent on the side that the bound lets in. */
function tenths(cents: number, isOpen: boolean, way: "up" | "down"): number {
  const steps = Number((cents * 10).toFixed(6))
  const whole =
    way === "up"
      ? isOpen
        ? Math.floor(steps) + 1
        : Math.ceil(steps)
      : isOpen
        ? Math.ceil(steps) - 1
        : Math.floor(steps)
  return whole / 10
}

/** The one signal that is left once the filters are taken out. */
function entryOf(
  given: SearchRule,
  ranges: ReadonlyMap<string, Range>
): Entry | string {
  const left = [...ranges]
  const [only] = left
  if (!only)
    return "It has no signal of its own, and a strategy rule needs one."
  if (left.length > 1)
    return `It goes by ${left.length} signals at once (${left.map(([key]) => key).join(", ")}), and a strategy rule has one.`
  const [key, { from, to }] = only
  const [variable = "", lookback = "0"] = key.split("/")
  if (given.order.kind === "wait" && variable.startsWith("edge"))
    return "A strategy rule whose orders wait goes by the edge at its own price."
  const seconds = Number(lookback) * 60
  if (
    variable === "edge@1" ||
    variable === "edge-blended@1" ||
    variable === "edge-fixed@1"
  ) {
    if (from?.comparison !== "at_least")
      return "It sets no lowest edge, and a strategy rule needs one."
    if (to && to.comparison !== "below")
      return "Its highest edge is counted in, and that of a strategy rule is not."
    return {
      kind: "edge",
      minEdge: from.threshold,
      ...(to && { maxEdge: to.threshold }),
      odds: variable === "edge-blended@1" ? "blended" : "model",
      ...(variable !== "edge-fixed@1" && { numbers: "nightly" as const }),
    }
  }
  if (from && to) return `It bounds ${variable} on both ends.`
  const bound = from ?? to
  if (!bound) return `It sets no bound on ${variable}.`
  if (variable === "middle@1")
    return bound.threshold === 50 &&
      (bound.comparison === "above" || bound.comparison === "below")
      ? { kind: "leader", pick: from ? "leader" : "trailer" }
      : "It asks for a middle that is not 50¢."
  const isFollow = from !== null
  const size = isFollow ? bound.threshold : -bound.threshold
  if (
    !(size > 0) ||
    bound.comparison === "above" ||
    bound.comparison === "below"
  )
    return `It asks for a ${variable} of another kind than a strategy rule can.`
  const stance = isFollow ? "follow" : "fade"
  if (variable === "price-move@1")
    return { kind: "price_move", move: size, seconds, stance }
  if (variable === "index-move@1")
    return { kind: "bitcoin_move", bps: size, seconds, stance }
  if (variable === "last-window@1")
    return { kind: "last_window", sd: size, stance }
  return `No strategy rule can ask for ${variable}.`
}
