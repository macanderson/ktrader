/**
 * One day of finished markets as the reading of a day sign (day-sign.ts): how far the
 * gap between our own odds and Kalshi's price spread on that day, and what kind of
 * day it was.
 *
 * Why this stream. A rule that trusts our odds earns where they differ from the
 * price: it moves the price toward our odds by a learned share of the gap
 * (learning/trust.ts). When the market takes in what our odds know, the gaps shrink,
 * and the rule finds fewer and smaller chances before any result can show it. So the
 * spread of a day's gaps is a sign that needs no result (docs/shepherd.md, section 2,
 * the row "Chances").
 *
 * The gaps are the ones that learning reads, `learningGaps`: every look of every
 * market, in log-odds, cut off, without the looks that have no price to learn from.
 * So the watch and the learner cannot come to read a market in two ways.
 *
 * Whose odds. A finished market carries two sets of our odds: those of the coin's
 * fixed numbers, and those of the numbers that are learned again each night
 * (pricing/nightly.ts). They give two gaps and two expected moves, so two series, and
 * a sign on one says nothing about a rule that trades on the other. Every function
 * here that takes markets takes `numbers` too and puts those odds in place with
 * `marketsWith`, as every test of a rule does. A market that lacks them gives no gap:
 * a day gets its nightly odds only after it was saved, and a day that is asked for
 * before that has no reading.
 *
 * The kind of a day is its weather: how far the coin was expected to move, as the
 * mean of `expectedMove` over the day's markets. A wild day has wider gaps than a
 * quiet one for a reason that is no gain, and a day sign compares a day only with
 * days of its kind. The two cut points between the kinds are fixed before the first
 * day that the sign scores: `gapDayCuts` takes them from the days that only fill the
 * sign's past, and they never change after that.
 *
 * In the order a job uses it: `gapDaysOf` measures the days, `gapDayCuts` fixes the
 * kinds once, `gapSignDays` gives the days that `addSignDay` takes.
 *
 * What the caller owes: the markets of one series, each one once, whole days, and one
 * `numbers` for a sign from its first day to its last. The
 * gaps of half a day come from other hours than a whole day's, so its spread is no
 * fair draw among whole days. This series is not the one that the first rehearsal of
 * the sign read: that one came from research tables. A sign on this one is written
 * down with its test before its first real day is read, as every sign is.
 */
import type { MarketBars } from "../backtest"
import { learningGaps } from "../learning/trust"
import { marketsWith } from "../pricing/nightly"
import type { Numbers } from "../pricing/nightly"
import type { DayReading, SignDay } from "./day-sign"

const DAY_MS = 86_400_000
/** The last day that a date can hold. A place beyond it is a time passed by mistake. */
const LAST_PLACE = 100_000_000
/** More days than this are not measured in one call: about 2,700 years. */
const MOST_DAYS = 1_000_000

export type GapDayKind = "quiet" | "middle" | "wild"

/** Where the kinds of day part, as shares of the price like `MarketBars.expectedMove`. */
export type GapDayCuts = readonly [quietBelow: number, wildFrom: number]

/** What a gap day is read with. Fixed before the first day that a sign scores. */
export interface GapDayRule {
  /** A day with fewer gaps has no reading. A whole number of 2 or more: a spread needs two. */
  leastGaps: number
  /**
   * A day whose mean expected move is below the first is quiet, one at or above the
   * second is wild, the rest are middle. Zero or more, and the first is not above the
   * second. Two equal ones leave no middle.
   */
  cuts: GapDayCuts
}

/** What the markets of one day measure. No rule goes into it. */
export interface GapDay {
  /** Markets that gave at least one gap. */
  markets: number
  /** Gaps that went in. */
  gaps: number
  /** How far they spread: their standard deviation, with one less than their number as the divisor. Null with fewer than two. */
  spread: number | null
  /** The mean expected move of the markets that had one. Null when none had. */
  move: number | null
}

const isLeastGaps = (leastGaps: number): boolean =>
  Number.isSafeInteger(leastGaps) && leastGaps >= 2

/** What is wrong with a rule, in one sentence. Null when it can be used. */
export function gapDayRuleProblem({
  leastGaps,
  cuts,
}: GapDayRule): string | null {
  if (!isLeastGaps(leastGaps))
    return "leastGaps has to be a whole number of 2 or more: a spread needs two gaps."
  const [quietBelow, wildFrom] = cuts
  if (!(quietBelow >= 0) || !Number.isFinite(wildFrom))
    return "cuts has to hold two numbers of zero or more."
  if (quietBelow > wildFrom)
    return "The first of cuts may not be above the second, or no day could be told quiet from wild."
  return null
}

/** The kind of a day whose markets were expected to move this far on average. */
export const gapDayKind = (
  move: number,
  [quietBelow, wildFrom]: GapDayCuts
): GapDayKind =>
  move >= wildFrom ? "wild" : move < quietBelow ? "quiet" : "middle"

/** The UTC day that a market opened on, in days since 1970: the `place` of its day. */
export const gapDayPlace = ({ openTs }: Pick<MarketBars, "openTs">): number =>
  Math.floor(openTs / DAY_MS)

/** Whether this is a day that a date can hold, and not a time in milliseconds or seconds passed by mistake. */
export const isGapDayPlace = (place: number): boolean =>
  Number.isSafeInteger(place) && Math.abs(place) <= LAST_PLACE

const meanOf = (values: readonly number[]): number =>
  values.reduce((sum, one) => sum + one, 0) / values.length

/**
 * What the markets of one day measure.
 *
 * @param markets All markets of one series that opened on one UTC day, each one once. Their order does not matter.
 * @param numbers Whose odds are read: "nightly", or undefined for the coin's fixed numbers.
 */
export function gapDayOf(
  markets: readonly MarketBars[],
  numbers: Numbers
): GapDay {
  // The same markets in another order give the same sums to the last digit.
  const inOrder = marketsWith(numbers, markets).sort(
    (a, b) =>
      a.openTs - b.openTs ||
      (a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0)
  )
  const perMarket = inOrder.map(learningGaps)
  const gaps = perMarket.flat()
  const moves = inOrder.flatMap(({ expectedMove }) =>
    expectedMove !== null && Number.isFinite(expectedMove) ? [expectedMove] : []
  )
  const mean = gaps.length > 0 ? meanOf(gaps) : 0
  return {
    markets: perMarket.filter((one) => one.length > 0).length,
    gaps: gaps.length,
    spread:
      gaps.length < 2
        ? null
        : Math.sqrt(
            gaps.reduce((sum, one) => sum + (one - mean) ** 2, 0) /
              (gaps.length - 1)
          ),
    move: moves.length > 0 ? meanOf(moves) : null,
  }
}

/** Zero or more, and no infinity: what a spread and an expected move are. */
const isMeasure = (value: number | null): value is number =>
  value !== null && Number.isFinite(value) && value >= 0

/**
 * The spread and the move of a day that has enough gaps and a move to tell its kind by.
 * Null for any other day, also for one with a number that no day can measure. Such a
 * day would give cut points that no rule accepts, and a sign that reads nothing from
 * then on without saying so.
 */
const readable = (
  { gaps, spread, move }: GapDay,
  leastGaps: number
): { spread: number; move: number } | null =>
  gaps >= leastGaps && isMeasure(spread) && isMeasure(move)
    ? { spread, move }
    : null

/**
 * Whether `gapDayReading` gives this day a reading, whatever the cut points are: a
 * `leastGaps` that can be used, enough gaps, and an expected move to tell its kind by.
 */
export const hasGapDayReading = (day: GapDay, leastGaps: number): boolean =>
  isLeastGaps(leastGaps) && readable(day, leastGaps) !== null

/**
 * A day as a day sign takes it. Null when the day cannot be read: a rule that cannot
 * be used, fewer gaps than `leastGaps`, or no expected move to tell its kind by.
 */
export function gapDayReading(
  day: GapDay,
  rule: GapDayRule
): DayReading | null {
  if (gapDayRuleProblem(rule) !== null) return null
  const seen = readable(day, rule.leastGaps)
  return seen && { value: seen.spread, kind: gapDayKind(seen.move, rule.cuts) }
}

/**
 * The two cut points that part these days into three kinds of about the same number,
 * by how far the coin was expected to move. A day that could not be read with
 * `leastGaps` does not count. Their order does not matter.
 *
 * Call it once, on the days that only fill the past of a sign (`fillDays` in
 * day-sign.ts), and keep the result with the sign's state. Cut points that follow the
 * days a sign scores would let a day pick the days it is compared with.
 *
 * @returns Null for a `leastGaps` that cannot be used, or with fewer than three days that can be read.
 */
export function gapDayCuts(
  days: readonly GapDay[],
  leastGaps: number
): GapDayCuts | null {
  if (!isLeastGaps(leastGaps)) return null
  const moves = days
    .flatMap((day) => readable(day, leastGaps)?.move ?? [])
    .sort((a, b) => a - b)
  const quietBelow = moves[Math.floor(moves.length / 3)]
  const wildFrom = moves[Math.floor((2 * moves.length) / 3)]
  return moves.length < 3 || quietBelow === undefined || wildFrom === undefined
    ? null
    : [quietBelow, wildFrom]
}

/**
 * What each UTC day from `fromPlace` to `toPlace` measures, both included, oldest
 * first. A day on which no market opened is there with no gaps.
 *
 * @param markets The markets of one series, each one once. Those that opened outside the days asked for are left out.
 * @param numbers Whose odds are read: "nightly", or undefined for the coin's fixed numbers.
 * @returns Nothing when a place is no day that a date can hold, such as a time in
 *   milliseconds or seconds, or when more than `MOST_DAYS` days are asked for.
 */
export function gapDaysOf(
  markets: readonly MarketBars[],
  numbers: Numbers,
  fromPlace: number,
  toPlace: number
): { place: number; day: GapDay }[] {
  if (!isGapDayPlace(fromPlace) || !isGapDayPlace(toPlace)) return []
  if (toPlace - fromPlace >= MOST_DAYS) return []
  const byPlace = new Map<number, MarketBars[]>()
  for (const market of markets) {
    const place = gapDayPlace(market)
    const day = byPlace.get(place)
    if (day) day.push(market)
    else byPlace.set(place, [market])
  }
  const days: { place: number; day: GapDay }[] = []
  for (let place = fromPlace; place <= toPlace; place++)
    days.push({ place, day: gapDayOf(byPlace.get(place) ?? [], numbers) })
  return days
}

/**
 * The days from `fromPlace` to `toPlace`, ready for `addSignDay`. A day that cannot be
 * read is there without a reading, so once its past is filled the sign counts it as
 * refused, and a feed that broke shows.
 */
export const gapSignDays = (
  markets: readonly MarketBars[],
  numbers: Numbers,
  rule: GapDayRule,
  fromPlace: number,
  toPlace: number
): SignDay[] =>
  gapDaysOf(markets, numbers, fromPlace, toPlace).map(({ place, day }) => ({
    place,
    reading: gapDayReading(day, rule),
  }))
