/**
 * How far the result of a backtest can be trusted.
 *
 * A backtest says what a rule made. The questions that come after it are answered here:
 *
 * - Was it luck? The entries, held to their result, are settled again as fair bets, many times over.
 * - Was it the signal? The rule runs again on signals that know nothing about the market.
 * - Did it last? Month by month, and the newest days against all the days before.
 * - Does it need fast and cheap fills? The same run a moment later, where an order
 *   with no room for a move misses, and the same trades a cent worse.
 *
 * `runChecks` asks all of them at once. Nothing here reads a clock or a random
 * source: whoever calls brings a seed, or the numbers to draw from.
 */
import type {
  BacktestStats,
  BacktestTrade,
  CalendarDay,
  MarketBars,
  TestMarket,
} from "../backtest"
import { errorsFor95 } from "../learning/margins"
import { logit, sigmoid } from "../learning/odds"
import { trustOn } from "../learning/trust"
import type { Night } from "../learning/trust"
import { wasQuiet } from "../live/calendar"
import { impliedOdds, paidFor } from "../market"
import { createRandom } from "../math/random"
import type { Random } from "../math/random"
import type { KnownEvent } from "../news"
import type { BookSide } from "../orders"
import { feeOnFill } from "../risk/account"
import type { Rule } from "../rule"
import { newYorkDay } from "../time"
import { CENT, PRICE_ONE } from "../units"
import type { Micros, Price, Qty } from "../units"
import {
  backtestProblem,
  factsOf,
  marketsFor,
  replayRun,
  runSettings,
  startLearning,
  startReplays,
} from "./backtest"
import type {
  BacktestInput,
  BacktestRun,
  BacktestSetup,
  MarketFacts,
} from "./backtest"
import { offeredAt } from "./gone"
import { contractsOf } from "./ladder-hour"
import { replayMarket, startMarket } from "./replay"
import type { ReplaySettings } from "./replay"
import { joinDays, summarize, summarizeDays, tallyDays } from "./stats"
import type { DayTally } from "./stats"

const DAY = 86_400_000

/** Numbers between 0 and 1 to draw results from. `createRandom` gives the same ones for the same seed. */
export type Draws = Pick<Random, "uniform">

// ---------------------------------------------------------------------------
// Every trade of a run
// ---------------------------------------------------------------------------

/**
 * The run at the rule's own size. A sum of money changes no trade of the rule, and
 * what is wrong with a sum of money is not what is asked here, so the account of a
 * run is left out.
 */
const ownRun = (input: BacktestInput): BacktestRun =>
  replayRun({ ...input, account: undefined })

/**
 * Every trade of a run, in the order they ended: the very ones that `runBacktest`
 * sums up. Its result keeps only the newest of them. Throws in plain words when the
 * rule cannot be tested on this data.
 */
export const everyTrade = (input: BacktestInput): BacktestTrade[] =>
  ownRun(input).trades

/** Whether the side or the size of a trade depends on how far our own odds are trusted. */
const usesBlendedOdds = ({ entry, size }: Rule): boolean =>
  entry.kind === "edge" ? entry.odds === "blended" : size.kind === "kelly"

/** The events whose quiet time touches each market. None where no day of the calendar speaks for it. */
function eventsAround(
  calendar: readonly CalendarDay[],
  markets: readonly TestMarket[]
): (readonly KnownEvent[])[] {
  const all = calendar.flatMap(({ events }) => events)
  const found = new Map<string, readonly KnownEvent[]>()
  return markets.map(({ openTs, closeTs }) => {
    const key = `${openTs}-${closeTs}`
    const before = found.get(key)
    if (before) return before
    const isKnown = calendar.some(
      ({ from, to }) => from <= openTs && closeTs <= to
    )
    const events = isKnown
      ? all.filter(
          ({ quietFrom, quietTo }) => quietFrom < closeTs && quietTo > openTs
        )
      : []
    found.set(key, events)
    return events
  })
}

const compare = <T extends string | number>(a: T, b: T): number =>
  a < b ? -1 : a > b ? 1 : 0

/**
 * Trades other markets the way one run trades its own. With `missed` it is the
 * hard case of the replay, and the orders that bought nothing there are added to
 * `missed`: see `hardReplay`.
 */
type Replay = (
  markets: readonly TestMarket[],
  missed?: MissedOrders
) => BacktestTrade[]

/**
 * Everything of a run that does not depend on which markets are traded.
 *
 * @param nights How far our own odds were trusted, night by night: learned from the real
 * markets, and read each time one is replayed.
 */
function replayWith(input: BacktestSetup, nights: readonly Night[]): Replay {
  const { rule, reaction } = input
  if (!(reaction.delayMs >= 0 && reaction.delayMs < Infinity))
    throw new Error("The reaction time has to be zero or more.")

  // What the run sets alike in every market, said once by the run itself.
  const same = runSettings(input)
  return (others, missed) => {
    const markets = marketsFor(rule, others)
    const news = rule.filters.skipNews
      ? eventsAround(input.calendar ?? [], markets)
      : []
    return inOrder(
      markets.flatMap((market, i) => {
        const events = news[i] ?? []
        const settings: ReplaySettings = {
          ...same,
          trust: trustOn(nights, market.openTs),
          isQuiet: (ts) => wasQuiet(events, ts),
        }
        return missed
          ? hardReplay(market, settings, missed)
          : replayMarket(market, settings).trades
      })
    )
  }
}

/** Trades in the order they ended. */
const inOrder = (trades: BacktestTrade[]): BacktestTrade[] =>
  trades.sort(
    (a, b) =>
      a.exitTs - b.exitTs ||
      a.entryTs - b.entryTs ||
      compare(a.ticker, b.ticker)
  )

/** `replayWith` for a run whose markets are all at hand, and the run's own markets. */
function replayOf(input: BacktestInput): { own: TestMarket[]; on: Replay } {
  const { rule, dataset, locked } = input
  const known = marketsFor(rule, input.markets)
  const own = known.filter(
    ({ closeTs }) => closeTs > dataset.lockedFrom === locked
  )
  const problem = backtestProblem(rule, own)
  if (problem !== null) throw new Error(problem)
  const learning = startLearning()
  if (usesBlendedOdds(rule)) learning.add(known)
  return { own, on: replayWith(input, learning.nights) }
}

/**
 * Trades other markets in place of the run's own and gives every trade, in the
 * order they ended. All else stays as the run has it: the rule, the fees, the
 * reaction time, the quiet times, and the trust in our own odds, which is learned
 * on the run's real markets.
 *
 * `replayRun` learns that trust from the markets it is given. Signals that say
 * nothing would teach it to trust nothing, the rule would stop trading, and the
 * question whether its money comes from its signal would stay open. Given the run's
 * own markets this makes the trades of `replayRun`, and a test holds the two together.
 */
export const replayOn = (
  input: BacktestInput,
  markets: readonly TestMarket[]
): BacktestTrade[] => replayOf(input).on(markets)

// ---------------------------------------------------------------------------
// Luck: the same trades with made-up results
// ---------------------------------------------------------------------------

/** What a trade paid, as the price of YES. */
const yesPrice = ({ side, entryPrice }: BacktestTrade): Price =>
  side === "yes" ? entryPrice : PRICE_ONE - entryPrice

const NONE_SOLD: NonNullable<BacktestTrade["sold"]> = { qty: 0, received: 0 }

/** A trade that was held to the result, with this result. What it sold before stays sold. */
function settled(trade: BacktestTrade, yesWins: boolean): BacktestTrade {
  const { side, qty, entryPrice, fees, sold = NONE_SOLD } = trade
  const pays = yesWins === (side === "yes") ? PRICE_ONE : 0
  const received = sold.received + pays * (qty - sold.qty)
  return {
    ...trade,
    exitPrice: Math.round(received / qty),
    pnl: received - entryPrice * qty - fees,
  }
}

/** Whether a trade got out before its result, or sold a part before it. */
const leftEarly = ({ exit, sold }: BacktestTrade): boolean =>
  exit !== "result" || sold !== undefined

/**
 * Every entry as if it had been held to its market's real result: what was paid and
 * the fees stay, those of an early exit too, and the result pays for all of it.
 *
 * This is what the luck check may settle again. A stop leaves mostly winners to be
 * held, and a target mostly losers, so what a run holds to the end is no fair bet.
 * Every entry is one, because it was chosen before anything happened to it.
 */
export function heldToResult(
  trades: readonly BacktestTrade[],
  contracts: readonly Pick<MarketBars, "ticker" | "closeTs" | "result">[]
): BacktestTrade[] {
  const byTicker = new Map(contracts.map((one) => [one.ticker, one]))
  return trades.map((trade) => {
    if (!leftEarly(trade)) return trade
    const contract = byTicker.get(trade.ticker)
    if (!contract)
      throw new Error(`There is no result for the trade of ${trade.ticker}.`)
    const { sold: _, ...entry } = trade
    const { side, qty, entryPrice, fees } = entry
    const pays = paidFor(side, contract.result)
    return {
      ...entry,
      exit: "result",
      exitTs: contract.closeTs,
      exitPrice: pays,
      pnl: (pays - entryPrice) * qty - fees,
    }
  })
}

/**
 * The same trades with made-up results. Every trade that was held to the result is
 * settled as a fair bet at the price it paid: one that paid 60¢ wins 6 times in 10.
 * So it loses its fee on average and nothing else, and no rule has an edge here.
 *
 * Trades that got out earlier stay as they were: no result ever decided them. Such
 * a run has to be given to it as `heldToResult` sees it, or the trades that are left
 * to settle are picked by the way the price went.
 * Trades that ended at the same moment were decided by the same move, so one
 * draw decides them all.
 *
 * Giving each market the result of any other market would not do. A 5¢ contract
 * would then win half the time, and every rule that buys the cheap side would win.
 */
export function settledAgain(
  trades: readonly BacktestTrade[],
  random: Draws
): BacktestTrade[] {
  const draws = new Map<number, number>()
  return trades.map((trade) => {
    if (trade.exit !== "result") return trade
    const draw = draws.get(trade.exitTs) ?? random.uniform()
    draws.set(trade.exitTs, draw)
    return settled(trade, draw * PRICE_ONE < yesPrice(trade))
  })
}

/** Where one result stands among made-up ones. */
export interface Standing {
  /** How many made-up results there are. */
  runs: number
  /** Its place among them, 1 for the best. A made-up result that is just as good counts as better. */
  rank: number
  /** The share of them that it beat, from 0 to 1. */
  beaten: number
}

export function standingAmong(
  real: number,
  madeUp: readonly number[]
): Standing {
  const runs = madeUp.length
  const beaten = madeUp.filter((one) => one < real).length
  return { runs, rank: runs - beaten + 1, beaten: runs > 0 ? beaten / runs : 0 }
}

/** One result in this many may be wrong, both ways counted: the chance that `errorsForTries` shares out over the tries. */
const ONE_IN = 20
const WAYS = 2
/** The runs on luck alone that one try takes, and the most that many tries get. */
const RUNS = 1_000
const MOST_RUNS = 20_000
/** Runs for every try: with this many, five runs may still do as well and the result is more than luck. */
const RUNS_A_TRY = 200

/**
 * How many runs on luck alone it takes after `tries` tries on the same data. The
 * bar rises with every try, and only more runs can show a result that clears it.
 */
export const luckRuns = (tries: number): number =>
  Math.min(MOST_RUNS, Math.max(RUNS, RUNS_A_TRY * tries))

/**
 * How many of `runs` runs on luck alone a result has to beat to be more than luck
 * after `tries` tries on the same data. Whoever tries many rules finds one that
 * beats most runs by luck, so the one chance in twenty is shared out over all the
 * tries, as `errorsForTries` does for the bar of the result itself: 976 of 1,000
 * for one try, 989 for two, all 1,000 for 25.
 *
 * The real result counts as one more run, so no result is surer than the runs can
 * tell. Null when even a result that beats every run is not sure enough: that
 * takes more runs. Throws when `tries` is not a whole number from one up.
 */
export function luckBar(tries: number, runs: number): number | null {
  if (!Number.isInteger(tries) || tries < 1)
    throw new RangeError(
      "The number of tries has to be a whole number, and at least one."
    )
  // As many runs may do as well or better, the real one among them.
  const asGood = Math.floor((runs + 1) / (ONE_IN * WAYS * tries))
  return asGood >= 1 ? runs - (asGood - 1) : null
}

/** What luck alone makes of a rule's trades. */
export interface Luck extends Standing {
  /** Rules tried on this data so far, this one included. */
  tries: number
  /** How many of the runs a result has to beat after that many tries: `luckBar`. Null when the runs cannot tell. */
  needed: number | null
  /**
   * The trades that got out or sold before the result. The check reads them as held to
   * it (`heldToResult`), so with any of them `real` is not what the rule made.
   */
  early: number
  /** The contracts in all the trades, for saying the sums below per contract. */
  qty: Qty
  /** What the trades made that were handed in: what these entries made at the real results. */
  real: Micros
  /** What the made-up runs made: the worst twentieth, the middle and the best twentieth. */
  low: Micros
  middle: Micros
  high: Micros
}

/** The entry this share of the others lie below, in a list in rising order. */
const shareOf = (rising: readonly number[], share: number): number =>
  rising[Math.round(share * (rising.length - 1))] ?? 0

/**
 * Settles the trades again `runs` times, as `settledAgain` does, and says where
 * the real profit stands among those runs. A rule with no edge lands anywhere
 * among them. A rule that beats nearly all of them made more than luck does:
 * `needed` says how many that is after `tries` tries on the same data.
 */
export function luckOf(
  trades: readonly BacktestTrade[],
  random: Draws,
  runs = RUNS,
  tries = 1
): Luck {
  const moments = new Map<number, number>()
  let rest = 0
  let qty = 0
  const bets: { moment: number; yes: number; ifYes: Micros; ifNo: Micros }[] =
    []
  for (const trade of trades) {
    qty += trade.qty
    if (trade.exit !== "result") {
      rest += trade.pnl
      continue
    }
    const moment = moments.get(trade.exitTs) ?? moments.size
    moments.set(trade.exitTs, moment)
    bets.push({
      moment,
      yes: yesPrice(trade) / PRICE_ONE,
      ifYes: settled(trade, true).pnl,
      ifNo: settled(trade, false).pnl,
    })
  }

  const draws = new Float64Array(moments.size)
  const made = Array.from({ length: runs }, () => {
    for (let moment = 0; moment < draws.length; moment++)
      draws[moment] = random.uniform()
    let pnl = rest
    for (const bet of bets)
      pnl += (draws[bet.moment] ?? 0) < bet.yes ? bet.ifYes : bet.ifNo
    return pnl
  }).sort(compare)

  const real = trades.reduce((sum, { pnl }) => sum + pnl, 0)
  return {
    ...standingAmong(real, made),
    tries,
    needed: luckBar(tries, runs),
    early: trades.filter(leftEarly).length,
    qty,
    real,
    low: shareOf(made, 0.05),
    middle: shareOf(made, 0.5),
    high: shareOf(made, 0.95),
  }
}

// ---------------------------------------------------------------------------
// The signal: markets whose signals know nothing about them
// ---------------------------------------------------------------------------

/**
 * Whether a rule reads anything besides Kalshi's prices: our own odds, the coin's
 * moves, the window before or large orders. A rule that does not has no signal
 * that could be replaced.
 */
export const readsSignals = ({ entry, size, order }: Rule): boolean =>
  entry.kind === "edge" ||
  entry.kind === "bitcoin_move" ||
  entry.kind === "last_window" ||
  entry.kind === "big_orders" ||
  size.kind === "kelly" ||
  (order.kind === "wait" && order.cancelOnMove !== null)

/** Markets that are open over the same time and are read at the same pace. */
const momentOf = (
  { kind, stepMs, odds, openTs }: MarketBars,
  earlier: number
): string => `${kind}/${stepMs}/${odds.length}/${openTs - earlier}`

const priceAt = (column: Uint16Array, bar: number): Price | null =>
  column[bar] || null

/**
 * Our odds for a bar of `market`, made from what we thought of `old` at that bar:
 * as far from the price as they stood there, in log-odds. 0 when either price or
 * the old odds are missing.
 */
export function movedOdds(
  market: MarketBars,
  old: MarketBars,
  bar: number
): number {
  const mine = impliedOdds({
    bid: priceAt(market.bid, bar),
    ask: priceAt(market.ask, bar),
  })
  const theirs = impliedOdds({
    bid: priceAt(old.bid, bar),
    ask: priceAt(old.ask, bar),
  })
  const then = (old.odds[bar] ?? 0) / PRICE_ONE
  if (mine === null || theirs === null || then === 0) return 0
  const moved = sigmoid(logit(mine) + logit(then) - logit(theirs))
  return Math.min(PRICE_ONE - 1, Math.max(1, Math.round(moved * PRICE_ONE)))
}

/**
 * The same markets with signals that know nothing about them. Each one keeps its
 * prices and its result. What a rule reads besides them comes from the market that
 * was open `days` days earlier, at the same time of day: the coin's moves, the large
 * orders, the window before, and how far our own odds stood from the price.
 *
 * Our odds themselves would not do. The coin stood elsewhere on that day, so they
 * would lie far from today's price and a rule would buy at every look. Moved to
 * today's price they disagree with it as often and as much as the real ones do,
 * and say nothing about what comes.
 *
 * A rule that still makes money here does not make it with its signal. Markets
 * with nothing that early get no signal at all. `known` is everything at hand,
 * these markets included.
 */
export function withOldSignals(
  markets: readonly MarketBars[],
  days = 1,
  known: readonly MarketBars[] = markets
): MarketBars[] {
  // Signals from later days would be read across the lock of a dataset.
  if (!(days >= 0 && days < Infinity))
    throw new Error("Old signals are zero or more days old.")
  const moments = new Map<string, MarketBars[]>()
  for (const one of known) {
    const key = momentOf(one, 0)
    const moment = moments.get(key)
    if (moment) moment.push(one)
    else moments.set(key, [one])
  }
  // Price levels of one hour, or several coins: the first goes with the first of that day.
  for (const moment of moments.values())
    moment.sort(
      (a, b) =>
        compare(a.floorStrike, b.floorStrike) || compare(a.ticker, b.ticker)
    )

  return markets.map((one) => {
    // Odds from other numbers would say what the market's own signal said that day.
    const { nightly: _, ...market } = one
    const place = moments.get(momentOf(market, 0))?.indexOf(one) ?? -1
    const then = moments.get(momentOf(market, days * DAY)) ?? []
    const old = then[Math.max(0, place) % Math.max(1, then.length)]
    const bars = market.odds.length
    return old
      ? {
          ...market,
          odds: Uint16Array.from({ length: bars }, (_, bar) =>
            movedOdds(market, old, bar)
          ),
          bigNet: old.bigNet,
          index: old.index,
          history: old.history,
          expectedMove: old.expectedMove,
          lastWindowSd: old.lastWindowSd,
        }
      : {
          ...market,
          odds: new Uint16Array(bars),
          bigNet: new Float32Array(bars),
          index: new Float64Array(bars),
          history: new Float64Array(market.history.length),
          expectedMove: null,
          lastWindowSd: null,
        }
  })
}

/**
 * `withOldSignals` for the markets of a test. The strikes of an hour get those of the
 * strikes at the same places in the hour of the earlier day, the lowest from the lowest.
 */
function marketsWithOldSignals(
  markets: readonly TestMarket[],
  days: number,
  known: readonly TestMarket[]
): TestMarket[] {
  const old = withOldSignals(contractsOf(markets), days, contractsOf(known))
  let done = 0
  return markets.flatMap((market): TestMarket[] => {
    const from = done
    done += market.kind === "ladder" ? market.strikes.length : 1
    const contracts = old.slice(from, done)
    return market.kind === "ladder"
      ? [{ ...market, strikes: contracts }]
      : contracts
  })
}

// ---------------------------------------------------------------------------
// Over time: block by block, and the newest days against the rest
// ---------------------------------------------------------------------------

/** With fewer days with a trade than this on one side, two stretches of time cannot be compared. */
export const FEWEST_DAYS = 5

/** Days since 1970 for a day like "2026-12-29", and back. */
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / DAY
const dayNamed = (number: number): string =>
  new Date(number * DAY).toISOString().slice(0, 10)

/** One stretch of days against the one before it. Averages are per contract, in price units, after fees. */
export interface Comparison {
  /** How much less a contract made in the later stretch. Below 0 it made more. */
  drop: number
  /** How far off that can be, to be 95% sure. A day counts as one observation. */
  margin: number
}

/** What a contract made, and the variance of that average with a day as one observation. */
function averageOf(days: readonly DayTally[]): { net: number; spread: number } {
  const qty = days.reduce((sum, day) => sum + day.qty, 0)
  const pnl = days.reduce((sum, day) => sum + day.pnl, 0)
  const net = qty > 0 ? pnl / qty : 0
  const count = days.length
  const squares = days.reduce(
    (sum, day) => sum + (day.pnl - net * day.qty) ** 2,
    0
  )
  return {
    net,
    spread:
      count < 2 || qty === 0
        ? Infinity
        : (squares * count) / (count - 1) / qty ** 2,
  }
}

function comparisonOf(
  earlier: readonly DayTally[],
  later: readonly DayTally[]
): Comparison {
  const [a, b] = [averageOf(earlier), averageOf(later)]
  const drop = a.net - b.net
  const spread = a.spread + b.spread
  // Nobody can be off by more than a whole contract on either side.
  const most = 2 * PRICE_ONE
  if (!(spread < Infinity)) return { drop, margin: most }
  if (spread === 0) return { drop, margin: 0 }
  // Two stretches that differ in length and in spread have fewer days to speak for
  // them than both together (Welch).
  const freedom =
    spread ** 2 /
    (a.spread ** 2 / (earlier.length - 1) + b.spread ** 2 / (later.length - 1))
  const errors = errorsFor95(Math.floor(freedom) + 1)
  return { drop, margin: Math.min(most, errors * Math.sqrt(spread)) }
}

/** A month, or so many days in a row. */
export interface WalkBlock {
  /** The first and the last day with a trade, as "2026-12-29". */
  from: string
  to: string
  stats: BacktestStats
}

/** A run cut into blocks of time, each one on its own. */
export interface WalkForward {
  /** In order of time. A block without a trade is left out. */
  blocks: WalkBlock[]
  /** The share of the blocks that made money, from 0 to 1. */
  profitable: number
  /** The block that made the least. Null without a trade. */
  worst: WalkBlock | null
  /** The first half of the days with a trade and the rest. */
  earlier: BacktestStats
  later: BacktestStats
  /** How much less a contract made in the later half. */
  halves: Comparison
  /**
   * Whether the later half made what the earlier half did. "no": it lost money.
   * "weaker": it made money, but less by more than chance allows.
   */
  holds: "yes" | "weaker" | "no" | "too_few"
}

/**
 * The result of each New York month on its own, or of each block of so many days
 * counted from the first day with a trade. A rule that made all its money in one
 * block shows here.
 */
export function walkForward(
  tallies: readonly DayTally[],
  block: "month" | number = "month"
): WalkForward {
  if (block !== "month" && !(Number.isInteger(block) && block >= 1))
    throw new Error("A block is a month or a whole number of days.")
  const days = joinDays([], tallies)
  const first = dayNumber(days[0]?.day ?? "1970-01-01")
  const keyOf = (day: string): string =>
    block === "month"
      ? day.slice(0, "2026-12".length)
      : `${Math.floor((dayNumber(day) - first) / block)}`

  const groups = new Map<string, DayTally[]>()
  for (const day of days) {
    const key = keyOf(day.day)
    const group = groups.get(key)
    if (group) group.push(day)
    else groups.set(key, [day])
  }
  const blocks = Array.from(groups.values(), (group): WalkBlock => ({
    from: group[0]?.day ?? "",
    to: group.at(-1)?.day ?? "",
    stats: summarizeDays(group),
  }))

  const half = Math.floor(days.length / 2)
  const [early, late] = [days.slice(0, half), days.slice(half)]
  const later = summarizeDays(late)
  const halves = comparisonOf(early, late)
  return {
    blocks,
    profitable:
      blocks.length > 0
        ? blocks.filter(({ stats }) => stats.pnl > 0).length / blocks.length
        : 0,
    worst: blocks.reduce<WalkBlock | null>(
      (worst, one) =>
        worst === null || one.stats.pnl < worst.stats.pnl ? one : worst,
      null
    ),
    earlier: summarizeDays(early),
    later,
    halves,
    holds:
      Math.min(early.length, late.length) < FEWEST_DAYS
        ? "too_few"
        : later.net <= 0
          ? "no"
          : halves.drop > halves.margin
            ? "weaker"
            : "yes",
  }
}

/** What a contract made over the days up to one day. */
export interface EdgePoint {
  /** The last day of the window, as "2026-12-29". */
  day: string
  /** The average per contract after fees, and how far off it can be. Price units. */
  net: number
  margin: number
  trades: number
  /** The days with a trade in the window. */
  days: number
  pnl: Micros
}

/** The edge as it moved through the days of the data. */
export interface EdgeOverTime {
  /** Oldest first. `edgeOverTime` says which days have a point. */
  points: EdgePoint[]
  /** The point of the last day of the data. Null when that day has none. */
  now: EdgePoint | null
  /** The point where a contract made the most, the newest of them if there are several. */
  best: EdgePoint | null
}

/**
 * The edge as it moved: what a contract made over the `window` days that end with each
 * day of the calendar. `data` is the first and the last day of the data, or else of
 * the trades.
 *
 * A day has a point only when its whole window lies in the data and `FEWEST_DAYS` of
 * those days have a trade. With fewer, one lucky day at the start would be the best
 * that the rule ever was.
 */
export function edgeOverTime(
  tallies: readonly DayTally[],
  window = 30,
  data?: { from: string; until: string }
): EdgeOverTime {
  const days = joinDays([], tallies)
  const numbers = days.map(({ day }) => dayNumber(day))
  const first = data ? dayNumber(data.from) : (numbers[0] ?? Infinity)
  const last = data ? dayNumber(data.until) : (numbers.at(-1) ?? -Infinity)
  const points: EdgePoint[] = []
  let [from, to] = [0, 0]
  for (let day = first + window - 1; day <= last; day++) {
    while ((numbers[from] ?? Infinity) <= day - window) from++
    while ((numbers[to] ?? Infinity) <= day) to++
    if (to - from < FEWEST_DAYS) continue
    const stats = summarizeDays(days.slice(from, to))
    points.push({
      day: dayNamed(day),
      net: stats.net,
      margin: stats.margin,
      trades: stats.trades,
      days: stats.days,
      pnl: stats.pnl,
    })
  }
  const newest = points.at(-1)
  return {
    points,
    now: newest && dayNumber(newest.day) === last ? newest : null,
    best: points.reduce<EdgePoint | null>(
      (best, one) => (best && best.net > one.net ? best : one),
      null
    ),
  }
}

/** Whether the newest days made less than the days before them. */
export interface Fading extends Comparison {
  /**
   * "fading": the newest days made less per contract by more than chance allows.
   * "holding": they did not. "too_few": one side has too few days with a trade to say.
   */
  answer: "fading" | "holding" | "too_few"
  /** The newest days, and all the days before them. */
  recent: BacktestStats
  before: BacktestStats
}

/**
 * The newest `window` days against all the days before them. They end with `until`,
 * the last day of the data, or else with the last day that has a trade.
 */
export function fadingOf(
  tallies: readonly DayTally[],
  window = 30,
  until?: string
): Fading {
  const days = joinDays([], tallies)
  const end = until ?? days.at(-1)?.day
  const last = end === undefined ? 0 : dayNumber(end) - window
  const before = days.filter(({ day }) => dayNumber(day) <= last)
  const recent = days.filter(({ day }) => dayNumber(day) > last)
  const { drop, margin } = comparisonOf(before, recent)
  return {
    answer:
      Math.min(before.length, recent.length) < FEWEST_DAYS
        ? "too_few"
        : drop > margin
          ? "fading"
          : "holding",
    recent: summarizeDays(recent),
    before: summarizeDays(before),
    drop,
    margin,
  }
}

// ---------------------------------------------------------------------------
// Fills: later, and worse
// ---------------------------------------------------------------------------

/** The same run with every order reaching the exchange later. A second if not said otherwise. */
export const withLaterFills = <Input extends BacktestSetup>(
  input: Input,
  laterMs = 1_000
): Input => ({
  ...input,
  reaction: {
    ...input.reaction,
    delayMs: input.reaction.delayMs + laterMs,
  },
})

/** Orders to get in at the very price they saw that bought nothing, because that price was gone. */
export interface MissedOrders {
  orders: number
  qty: Qty
  /** What they would have made at the price they saw, held to the result, after the fee. */
  paper: Micros
}

/** An order to get in at the very price it saw, as it went out. */
interface AtPriceSeen {
  contract: MarketBars
  /** The name the replay knows it by. */
  id: string
  book: BookSide
  limit: Price
  qty: Qty
}

/**
 * One market in the hard case of the replay, and what it missed there.
 *
 * Bars show that a price moved, not when. Inside a bar the replay lets no order
 * miss for its price, so an order at the price it saw looks better there than it
 * is. `gone: "by the next bar"` of the replay is the other end: such an order buys
 * nothing where the next price of the bars is beyond it, or where nobody is left on
 * that side (`priceIsGone`), as if every move had come before the order. What it
 * would have bought can be the best of a rule's trades.
 *
 * The replay alone decides which order trades. The order goes out and misses, as
 * the bot's order does: for a rule that buys in turns it was one of the buys, and
 * the rule hears of it at its next look. This only keeps books. It writes down
 * every order to get in at the price it saw as it goes out, and adds the ones that
 * the replay never let trade to `missed`, with what they would have made at that
 * price. Orders that wait, orders with room and orders that get out of a trade are
 * not counted: with room an order pays the price that the bars show.
 */
function hardReplay(
  market: TestMarket,
  settings: ReplaySettings,
  missed: MissedOrders
): BacktestTrade[] {
  const { openTs, stepMs } = market
  const contracts = contractsOf([market])
  const out: AtPriceSeen[] = []
  const steps = startMarket(market, {
    ...settings,
    gone: "by the next bar",
    fit: (order, ts, held) => {
      const { clientId: id, book, price: limit, qty, postOnly } = order
      const getsOut = book === "bid" ? held.qty < 0 : held.qty > 0
      // The last bar that had ended when the rule decided.
      const bar = Math.floor((ts - openTs) / stepMs) - 1
      const contract = contracts.find(({ ticker }) => ticker === order.ticker)
      if (contract && !postOnly && !getsOut)
        if (limit === offeredAt(contract, book, bar))
          out.push({ contract, id, book, limit, qty })
      return qty
    },
  })
  while (steps.nextTs() !== null) steps.step()

  const traded = new Set(steps.traded())
  for (const { contract, id, book, limit, qty } of out) {
    if (traded.has(id)) continue
    const buysYes = book === "bid"
    const paid = buysYes ? limit : PRICE_ONE - limit
    const got = paidFor(buysYes ? "yes" : "no", contract.result)
    missed.orders += 1
    missed.qty += qty
    missed.paper +=
      (got - paid) * qty - feeOnFill(book, limit, qty, settings.fees, "taker")
  }
  return steps.result().trades
}

/** A run in which every order is on its way for longer, and what it missed. */
export interface LaterFills {
  /** Every trade, in the order they ended. */
  trades: BacktestTrade[]
  missed: MissedOrders
}

/**
 * The same run with every order reaching the exchange later, a second if not said
 * otherwise, in the hard case of the replay: an order to get in that allows no more
 * than the price it saw buys nothing where that price was gone by the next bar
 * (`hardReplay`). The run as it is stands at the other end, because bars show that
 * a price moved and not when. An order with room fills at the price that the bars show.
 * The money of a run is left out, as in every check.
 */
export function laterFills(input: BacktestInput, laterMs = 1_000): LaterFills {
  const { own, on } = replayOf(
    withLaterFills({ ...input, account: undefined }, laterMs)
  )
  const missed: MissedOrders = { orders: 0, qty: 0, paper: 0 }
  const trades = on(own, missed)
  return { trades, missed }
}

/**
 * The same trades with every fill a cent worse, or by what is given: more paid to
 * get in, and less got for getting out before the result. The rule decided on the
 * price it saw, so the trades are the same ones. Fees stay as they were charged.
 */
export function withWorseFills(
  trades: readonly BacktestTrade[],
  by: Price = CENT
): BacktestTrade[] {
  return trades.map((trade) => {
    const { qty, exit, sold } = trade
    const entryPrice = Math.min(PRICE_ONE, trade.entryPrice + by)
    const more = (entryPrice - trade.entryPrice) * qty
    if (exit !== "result") {
      const exitPrice = Math.max(0, trade.exitPrice - by)
      const less = (trade.exitPrice - exitPrice) * qty
      return { ...trade, entryPrice, exitPrice, pnl: trade.pnl - more - less }
    }
    if (sold === undefined)
      return { ...trade, entryPrice, pnl: trade.pnl - more }
    // The result pays what it pays. Only the part that was sold before it gets less.
    const less = Math.min(sold.received, by * sold.qty)
    return {
      ...trade,
      entryPrice,
      exitPrice: Math.round(trade.exitPrice - less / qty),
      pnl: trade.pnl - more - less,
      sold: { ...sold, received: sold.received - less },
    }
  })
}

// ---------------------------------------------------------------------------
// All of it
// ---------------------------------------------------------------------------

export interface CheckSettings {
  /** Where the made-up results start from. The same seed gives the same checks. */
  seed?: number
  /**
   * How many times the trades are settled again. Left out, as many as the tries
   * on this data ask for (`luckRuns`): 1,000 for the first five, 20,000 at most.
   */
  runs?: number
  /**
   * How many days old the made-up signals are. The rule runs once for each entry,
   * and each run takes as long as the backtest itself.
   */
  daysBack?: readonly number[]
  /** The days in the window that the edge is followed over. */
  window?: number
  /** How much later every fill comes, in milliseconds, and how much worse it is, in price units. */
  laterMs?: number
  worseBy?: Price
}

/** A run on signals that are some days old. */
export interface OldSignals {
  days: number
  stats: BacktestStats
}

/** Everything that says how far the result of a backtest can be trusted. Plain data. */
export interface Checks {
  /** The run itself with every trade in it: what `runBacktest` says of all of them. */
  real: BacktestStats
  /** Whether luck alone could have made it: every entry held to its market's result. */
  luck: Luck
  /** The rule on signals that know nothing about the market. Null for a rule that reads only Kalshi's prices. */
  oldSignals: OldSignals[] | null
  /** Month by month. */
  months: WalkForward
  /**
   * The days in the window that the edge is followed over. Then what the window
   * made up to each day, and whether the newest window fell behind the days before it.
   * `edge.now` and `fading.recent` are the same days, so they give the same numbers.
   */
  window: number
  edge: EdgeOverTime
  fading: Fading
  /**
   * The same rule with every order later: what it made then, and the orders with no
   * room for a move that found their price gone and bought nothing.
   */
  later: { ms: number; stats: BacktestStats; missed: MissedOrders }
  /** The same trades with every fill worse. */
  worse: { by: Price; stats: BacktestStats }
}

/**
 * Asks every question of this file about one run. It replays the markets three
 * times if nothing else is said: as they are, a second later, and on signals a day
 * old. So it takes about three times as long as `runBacktest` on the same input.
 * Throws what `runBacktest` throws when the rule cannot be tested on this data.
 */
export function runChecks(
  { markets, ...input }: BacktestInput,
  settings?: CheckSettings
): Checks {
  const checks = startChecks(input, factsOf(input, markets), settings)
  checks.add(markets)
  return checks.end()
}

/** `runChecks` for markets that come day by day, in the order that `startBacktest` asks for. */
export function startChecks(
  given: BacktestSetup,
  facts: MarketFacts,
  {
    seed = 1,
    runs = luckRuns(given.tried),
    daysBack = [1],
    window = 30,
    laterMs = 1_000,
    worseBy = CENT,
  }: CheckSettings = {}
): { add: (markets: readonly TestMarket[]) => void; end: () => Checks } {
  // The money of a run is left out, as in `ownRun`.
  const input: BacktestSetup = { ...given, account: undefined }
  const { rule, dataset, locked } = input
  const own = startReplays(input, facts)
  const learning = startLearning()
  const onOthers = readsSignals(rule)
    ? replayWith(input, learning.nights)
    : null
  const onLater = replayWith(withLaterFills(input, laterMs), learning.nights)
  const furthest = Math.max(0, ...daysBack) * DAY

  /** The contracts behind the trades. */
  const results = new Map<
    string,
    Pick<MarketBars, "ticker" | "closeTs" | "result">
  >()
  const later: BacktestTrade[] = []
  const missed: MissedOrders = { orders: 0, qty: 0, paper: 0 }
  const old = daysBack.map((days) => ({ days, trades: [] as BacktestTrade[] }))
  /** The newest markets, for as long as one that comes can need their signals. */
  let recent: TestMarket[] = []
  let [start, end] = [Infinity, 0]
  return {
    add(some) {
      const known = marketsFor(rule, some)
      if (usesBlendedOdds(rule)) learning.add(known)
      // Every check trades these markets, the very same objects.
      const markets = known.filter(
        ({ closeTs }) => closeTs > dataset.lockedFrom === locked
      )
      for (const { closeTs } of markets) {
        start = Math.min(start, closeTs)
        end = Math.max(end, closeTs)
      }
      const traded = new Set(own.add(known).trades.map(({ ticker }) => ticker))
      for (const { ticker, closeTs, result } of contractsOf(markets))
        if (traded.has(ticker)) results.set(ticker, { ticker, closeTs, result })
      for (const trade of onLater(markets, missed)) later.push(trade)
      if (!onOthers) return
      const since =
        known.reduce((ts, one) => Math.min(ts, one.openTs), Infinity) - furthest
      recent = [...recent.filter(({ openTs }) => openTs >= since), ...known]
      for (const { days, trades } of old)
        for (const trade of onOthers(
          marketsWithOldSignals(markets, days, recent)
        ))
          trades.push(trade)
    },
    end() {
      const { trades } = own.end()
      const days = tallyDays(trades)
      // A market that closes at midnight belongs to the day before.
      const data = { from: newYorkDay(start - 1), until: newYorkDay(end - 1) }
      return {
        real: summarize(trades),
        luck: {
          ...luckOf(
            heldToResult(trades, [...results.values()]),
            createRandom(seed),
            runs,
            input.tried
          ),
          early: trades.filter(leftEarly).length,
        },
        oldSignals:
          onOthers &&
          old.map(({ days, trades }) => ({
            days,
            stats: summarize(inOrder(trades)),
          })),
        months: walkForward(days, "month"),
        window,
        edge: edgeOverTime(days, window, data),
        fading: fadingOf(days, window, data.until),
        later: { ms: laterMs, stats: summarize(inOrder(later)), missed },
        worse: {
          by: worseBy,
          stats: summarize(withWorseFills(trades, worseBy)),
        },
      }
    },
  }
}
