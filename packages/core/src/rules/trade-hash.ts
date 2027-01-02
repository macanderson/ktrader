/**
 * Two names for what a rule trades, rather than for how it was typed.
 *
 * - `tradeHash`: what the bot trades. The measured edge of a rule goes by it.
 * - `backtestHash`: what a test on saved data trades. The one look at the locked weeks
 *   goes by it. It leaves out what only the bot can do.
 *
 * A rule gets one look at the locked weeks. A change that moves no trade must not
 * buy a second one, so numbers are rounded to the unit the engine uses, and a
 * setting without effect gets a fixed value, before a name is made.
 */
import type { IgnoredInput } from "../backtest"
import type {
  Entry,
  ExitPlan,
  Filters,
  OrderStyle,
  Rule,
  Sizing,
} from "../rule"
import { FEWEST_A_MINUTE, turnPause } from "../rule"
import { priceFromCents, priceToCents } from "../units"
import { hashOf } from "./hash"
import { kellyMoney } from "./size"

/** To the engine's unit of a price: 1/100 of a cent. */
const cents = (value: number): number => priceToCents(priceFromCents(value))
/** For dollars, standard deviations and hundredths of a percent. The engine has no unit for them, and nobody means less than this. */
const hundredths = (value: number): number => Math.round(value * 100) / 100
const share = (value: number): number => Math.round(value * 10_000) / 10_000
/** Only takes away what multiplying adds behind the last digit. */
const micros = (value: number): number =>
  Math.round(value * 1_000_000) / 1_000_000

/** Rules with the same name trade alike, in the bot and in every backtest. */
export const tradeHash = (rule: Rule): string => hashOf(plainRule(rule))

/**
 * Rules with the same name make the same trades in a backtest. The bot can still tell
 * them apart. `ignored` names what the data cannot answer for: rules that differ in
 * nothing else are the same rule there.
 */
export const backtestHash = (
  rule: Rule,
  ignored: readonly IgnoredInput[] = []
): string => hashOf(plainRule(asTested(rule, ignored)))

/** The rule without what no backtest does (`waitsForMinute`), and without what this data cannot answer for. */
function asTested(rule: Rule, ignored: readonly IgnoredInput[]): Rule {
  const { entry, filters, pace } = rule
  return {
    ...rule,
    // Nothing counts orders there, so another cap is no other test.
    ...(pace && { pace: { ...pace, perMinute: FEWEST_A_MINUTE } }),
    entry: entry.kind === "edge" ? withoutWait(entry) : entry,
    filters: {
      ...filters,
      skipNews: filters.skipNews && !ignored.includes("skipNews"),
    },
  }
}

/** Saved data has the minute at every turn, so nothing there waits for it. */
function withoutWait({
  waitsForMinute: _,
  ...entry
}: Extract<Entry, { kind: "edge" }>): Entry {
  return entry
}

/**
 * The rule with everything taken out that moves no trade. `maxEntries` is then the most
 * entries that one market leaves room for, whatever the rule allows: the judge of the
 * candidates goes by it (`mostOrdersOf` in watch/candidate-day.ts).
 */
export function plainRule(rule: Rule): Rule {
  const filters = plainFilters(rule.filters)
  const exit = plainExit(rule.exit, filters)
  const turns = plainTurns(rule, filters)
  const maxEntries = mostEntries({ ...rule, ...turns, exit })
  return {
    ...rule,
    ...turns,
    entry: plainEntry(rule.entry),
    order: plainOrder(rule.order, filters),
    exit,
    size: plainSize(rule.size),
    maxEntries,
    // There is no pause after the only trade.
    cooldown: maxEntries === 1 ? 0 : plainPause({ ...rule, ...turns }),
  }
}

/** A rule that buys in turns pauses for whole turns, and a pause that leaves none out is none. */
function plainPause({ every, cooldown }: Rule): number {
  if (every === undefined) return cooldown
  const pause = turnPause(every, cooldown)
  return pause === every ? 0 : pause
}

/**
 * A rule that buys in turns does nothing between them, so its times count from the
 * first turn to the last. With one turn left, the time between two says nothing. One that
 * buys at every change has every second in its window, so there both stay as they are.
 */
function plainTurns(
  { every, pace }: Rule,
  filters: Filters
): Pick<Rule, "filters" | "every"> {
  if (every === undefined) return { filters }
  if (pace?.entries === "change") return { filters, every }
  const { min, max } = filters.secondsLeft
  const first = Math.floor(max / every) * every
  // There is no turn at the close itself.
  const last = Math.max(1, Math.ceil(min / every)) * every
  return {
    filters: { ...filters, secondsLeft: { min: last, max: first } },
    every: first === last ? first : every,
  }
}

/** How many entries there can be, however many the rule allows. */
function mostEntries({
  entry,
  filters,
  exit,
  maxEntries,
  cooldown,
  every,
  pace,
}: Rule): number {
  const { min, max } = filters.secondsLeft
  if (every !== undefined) {
    // At every change a part of a turn at either end of the window can buy as well.
    const turns = pace?.entries === "change" ? 2 : 1
    const pauses = Math.floor((max - min) / turnPause(every, cooldown))
    return Math.min(maxEntries, Math.max(1, pauses + turns))
  }
  // Two quotes can end a trade without any plan to get out, and start the next one.
  if (entry.kind === "always" && entry.side === "both") return maxEntries
  const pause = shortestTrade(exit) + cooldown
  if (pause === 0) return maxEntries
  // A trade never ends at the look that began it, so the next one starts later than a pause after it.
  return Math.min(maxEntries, Math.max(1, Math.ceil((max - min) / pause)))
}

/**
 * How many seconds a trade lasts at least, if the rule could still buy after it.
 * The time to sell before the close does not count: a valid rule has stopped
 * buying by then, so no trade follows one that ends there.
 */
function shortestTrade({ target, stop, after, onReversal }: ExitPlan): number {
  if (target !== null || stop !== null || onReversal) return 0
  return after ?? Infinity
}

function plainEntry(entry: Entry): Entry {
  switch (entry.kind) {
    case "edge":
      return {
        ...entry,
        minEdge: cents(entry.minEdge),
        ...(entry.maxEdge !== undefined && { maxEdge: cents(entry.maxEdge) }),
      }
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
      maxSlippage:
        order.upTo === undefined
          ? // It never pays more than the highest price, however far it may go.
            Math.min(cents(order.maxSlippage), cents(price.max - price.min))
          : // The edge sets the limit, and nobody looks at these cents.
            0,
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

const plainExit = (exit: ExitPlan, { secondsLeft }: Filters): ExitPlan => ({
  ...exit,
  // By then even the earliest trade has ended, at the close or shortly before it.
  after:
    exit.after !== null &&
    exit.after >= secondsLeft.max - (exit.beforeClose ?? 0)
      ? null
      : exit.after,
  target: exit.target === null ? null : cents(exit.target),
  stop: exit.stop === null ? null : cents(exit.stop),
  ...(exit.stopLine !== undefined && { stopLine: cents(exit.stopLine) }),
  targetStyle: exit.target === null ? "wait" : exit.targetStyle,
})

function plainSize(size: Sizing): Sizing {
  if (size.kind === "contracts") return size
  if (size.kind === "dollars")
    return { ...size, dollars: hundredths(size.dollars) }
  const money = kellyMoney(size)
  // The stake is a share of the two multiplied, so 0.25 of $100 is 0.5 of $50.
  const most = micros(share(size.fraction) * hundredths(money.bankroll))
  const cap = money.cap === null ? null : hundredths(money.cap)
  return {
    kind: "kelly",
    fraction: 1,
    bankroll: most,
    // The stake is never more than that, so a higher cap stops nothing.
    cap: cap !== null && cap >= most ? null : cap,
  }
}
