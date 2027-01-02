/**
 * The bars between the tiers, all in one place. They were written down before the first
 * search. To change one is to start another search: raise `TIERS_VERSION`, say why, and run
 * the made-up days again (`trial.ts`) before the loop goes on.
 *
 * 1. SCORED. Every rule counts, with the ones that lose. A rule passes when its average
 *    profit on the search days is so many standard errors above zero that the best of all
 *    rules ever scored gets there by luck one time in twenty (`luck.ts`), and when enough
 *    trades and days stand behind it.
 * 2. REPLAYED, 50 a round at most, one for each group of near-copies: one that a
 *    bot can trade as it is (`toRule`) before one that somebody would have to write first. It passes when half
 *    of the rules half a step beside it earn after fees too, when both halves of the search days
 *    made money, when it still earns with one order in four late (`withLate`), and when it
 *    still earns with every fill one step of the price worse. What is left with every order
 *    late, and with every fill a whole cent worse, is shown and is no bar: the first is the
 *    far end of what bars allow, and near 99 cents a cent is ten steps. A rule whose orders
 *    wait never gets here: it is scored and counted, and needs recorded books to go on.
 * 3. CHECKED, 10 a round and 200 in all on the days of one dataset at most, each idea once,
 *    on days that chose nothing. It passes when luck alone does as well in one of twenty rounds: the 5% are
 *    shared out over the rules that the round checks. Older research has seen these days, and
 *    every round wears them out a little. So this is a filter and no proof.
 * 4. CANDIDATE, 5 in any 7 days at most. Only markets that open after it was written down
 *    judge it, with a paper account of its own (`watch/candidate.ts`).
 *
 * Nothing here touches real money.
 */
import { studentCdf } from "../math/student"
import type { BacktestStats } from "../backtest"
import { MIN_DAYS, MIN_TRADES } from "../sim/stats"
import type { Confirmed } from "./confirm"
import { barOfTries, effectiveTries, heightOf, LUCK_CHANCE } from "./luck"

/**
 * 2: near-copies are spoken for by one that a bot can trade, where one passed the bar. And a rule too thin to pass the first bar is counted and goes no further. In 1 it could take a place among the sets that are tried in every way, and blow up the luck of that part.
 */
export const TIERS_VERSION = 2

export const MOST_REPLAYS = 50
export const MOST_CHECKS = 10
export const MOST_CHECKS_EVER = 200
export const MOST_CANDIDATES = 5
export const CANDIDATE_DAYS = 7
/** How often a round without any edge may send a rule past the check. The loop stays off above it. */
export const NO_EDGE_LEVEL = 0.05
/** The share of neighbours (`neighboursOf`) that has to earn after fees. At the border of an edge half of them are outside. */
export const BROAD = 0.5
/** Trades on the check days, below which nothing is said. */
export const FEWEST_CHECK_TRADES = 30

/** The first bar of a round, with what it was worked out from. */
export interface Bar {
  /** Standard errors above zero. */
  t: number
  /** Independent tries that this round was worth, and all rounds so far with it. */
  effective: number
  effectiveEver: number
}

/** The highest t-values of each drawing (`luckMeter`), in the three parts of a round. */
export interface RoundLuck {
  /** All sets of conditions, bought plainly. */
  maxima: readonly number[]
  /** The sets that were tried in every way, bought plainly, and in those ways. */
  plainMaxima: readonly number[]
  waysMaxima: readonly number[]
}

/**
 * The ways to trade are tried only for the sets that looked best, and in another drawing
 * others would have looked best. So their number of tries cannot be read off the few that
 * were tried. What can be read off is how many times more one set is worth once it is tried
 * in every way, and all sets of the round are counted as often.
 *
 * @param before Independent tries of all rounds before.
 */
export function barOf(
  { maxima, plainMaxima, waysMaxima }: RoundLuck,
  before: number
): Bar {
  const plain = effectiveTries(heightOf(plainMaxima))
  const both = effectiveTries(
    heightOf(
      plainMaxima.map((one, draw) => Math.max(one, waysMaxima[draw] ?? 0))
    )
  )
  const effective = effectiveTries(heightOf(maxima)) * (both / plain)
  const effectiveEver = before + effective
  return { t: barOfTries(effectiveEver), effective, effectiveEver }
}

/** Whether enough stands behind a rule for the first bar to say anything. */
export const isThick = (one: { trades: number; days: number }): boolean =>
  one.trades >= MIN_TRADES && one.days >= MIN_DAYS

export const isScoredWell = (
  one: { net: number; t: number; trades: number; days: number },
  bar: Bar
): boolean => one.net > 0 && one.t >= bar.t && isThick(one)

/**
 * The share of orders that come after every move of the minute that follows. Bars say that
 * a price moved and not when. An order is on its way for a second at most, so one in sixty
 * would be even odds, and moves crowd behind the moment at which everybody looks.
 */
export const LATE_SHARE = 0.25

/** What a rule makes in all with that share of its orders late. */
export const withLate = (
  plain: Pick<BacktestStats, "pnl">,
  late: Pick<BacktestStats, "pnl">
): number => (1 - LATE_SHARE) * plain.pnl + LATE_SHARE * late.pnl

/** Why a rule stops at the replay, in one sentence. Null when it goes on. */
export function replayProblem(
  { plain, late, stepWorse, halves }: Confirmed,
  counted: { trades: number; pnl: number }
): string | null {
  if (plain.trades !== counted.trades || plain.pnl !== counted.pnl)
    return `The backtest made ${plain.trades} trades and the search counted ${counted.trades}, or their profit differs.`
  if (!(withLate(plain, late) > 0))
    return "It earns nothing with one order in four late."
  if (!(stepWorse.net > 0))
    return "It earns nothing when every fill is a step of the price worse."
  if (halves.some(({ net }) => !(net > 0)))
    return "One half of the search days made nothing."
  return null
}

/** How likely a rule that earns nothing does at least as well on these days. */
export const chanceOf = ({ t, days }: BacktestStats): number =>
  // `studentCdf` counts in standard deviations of its own curve, which is wider than one.
  days < 5
    ? 1
    : 1 - studentCdf(t * Math.sqrt((days - 3) / (days - 1)), days - 1)

/**
 * Why a rule stops at the check. Null when it goes on.
 *
 * @param together How many rules this round checks. It is known before the first of them is.
 */
export function checkProblem(
  plain: BacktestStats,
  late: BacktestStats,
  together: number
): string | null {
  if (plain.trades < FEWEST_CHECK_TRADES || plain.days < MIN_DAYS)
    return `It made ${plain.trades} trades on ${plain.days} days there, too few to say.`
  const most = LUCK_CHANCE / together
  const chance = chanceOf(plain)
  if (chance > most)
    return `Luck alone does as well ${percent(chance)} of the time there, and ${percent(most)} is the most.`
  return withLate(plain, late) > 0
    ? null
    : "It earns nothing there with one order in four late."
}

const percent = (share: number): string => `${(100 * share).toPrecision(2)}%`
