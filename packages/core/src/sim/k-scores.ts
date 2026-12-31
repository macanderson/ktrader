/**
 * The K Profit Score and the K Safety Score: how much a strategy made of an
 * account in its test, and how surely, as two numbers from 1 to 100. The K
 * Profit Score is what the bar for listing and offering a strategy measures
 * (`strategy/proven.ts`, "The bar" in `docs/strategies.md`). Neither score decides
 * what a bot trades, and nothing is locked because of them. The app shows them as a traffic
 * light (`scoreTone`), and once more before a bot gets a strategy.
 *
 * Each replay first draws the test's days again, as if the test had fallen on
 * other weeks, and then draws `KSCORE_DAYS` days out of those. So a short test
 * gives replays that lie far apart, and a lower K Safety Score. A replay falls from day
 * to day: what an account lost and won back within one day does not show.
 *
 * A replay looks ahead, so it takes nothing for granted that the newest days no longer show:
 * where a strategy traded less often in the last four weeks than in the whole test, that part
 * of the drawn days goes by without a trade. And the same draws are played again with a weaker
 * edge, because the strategy was chosen on the days that are drawn here.
 */
import { type KScores, profitPoints, RECENT_DAYS } from "../account"
import type { ReplayEnds, TestBasis } from "../account"
import type { BacktestTrade } from "../backtest"
import { createRandom } from "../math/random"
import type { Micros } from "../units"
import { drawDays, PATHS } from "./account"
import type { DayOutcome, Edge } from "./day-book"
import { summarize } from "./stats"

export const KSCORE_DAYS = 90
/** An account with one of this many parts of its start left is dead. */
const DEAD_PART = 100
/** Mixed into the run's seed, so that these draws move no number that the range draws. */
const SEED_MARK = 0x4b53_434f
const DAY = 86_400_000

const score = (points: number): number =>
  Math.min(100, Math.max(1, Math.round(points)))

/** What this share of the values, sorted from small to large, is at or below. */
const at = (sorted: Float64Array, share: number): number =>
  sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] ?? 0

/** What a test rests on. `looks` is for the account to say. */
export function basisOf(
  /** Every trade of the test at the size in the rules. Those of a set together. */
  trades: readonly BacktestTrade[],
  { from, to, isLocked }: Pick<TestBasis, "from" | "to" | "isLocked">
): Omit<TestBasis, "looks"> {
  const { net, margin, days } = summarize(trades)
  const long = Math.max(1, (to - from) / DAY)
  const recent = Math.min(long, RECENT_DAYS)
  const since = to - recent * DAY
  return {
    from,
    to,
    trades: trades.length,
    tradingDays: days,
    net,
    margin,
    tradesADay: trades.length / long,
    lately: trades.filter(({ entryTs }) => entryTs >= since).length / recent,
    isLocked,
  }
}

const endsOf = (start: Micros, sorted: Float64Array): ReplayEnds => ({
  low: at(sorted, 0.05),
  middle: at(sorted, 0.5),
  high: at(sorted, 0.95),
  profitable: sorted.filter((end) => end > start).length / sorted.length,
})

/**
 * The scores of a test whose days make `whole` of an account that starts with
 * `start`. The same seed gives the same scores.
 *
 * @param weaker The same days with less of the edge. Every replay draws the same days for each.
 */
export function kScoresOf(
  start: Micros,
  whole: readonly DayOutcome[],
  seed: number,
  {
    weaker,
    basis,
  }: {
    weaker?: Record<Exclude<Edge, "whole">, readonly DayOutcome[]>
    basis?: TestBasis
  } = {}
): KScores {
  const random = createRandom((seed ^ SEED_MARK) >>> 0)
  const paths = PATHS
  /** The part of the days on which the strategy still trades. */
  const pace =
    basis && basis.tradesADay > 0
      ? Math.min(1, basis.lately / basis.tradesADay)
      : 1
  const ends = new Float64Array(paths)
  const halfEnds = new Float64Array(paths)
  const noneEnds = new Float64Array(paths)
  const falls = new Float64Array(paths)
  let dead = 0
  for (let path = 0; path < paths; path++) {
    const test = drawDays(whole.length, random)
    let worth: number = start
    let half: number = start
    let none: number = start
    let peak: number = start
    let [fall, died] = [0, false]
    for (const i of drawDays(test.length, random, KSCORE_DAYS)) {
      if (pace < 1 && random.uniform() >= pace) continue
      const day = test[i] ?? 0
      worth = whole[day]?.(worth) ?? worth
      half = weaker?.half[day]?.(half) ?? half
      none = weaker?.none[day]?.(none) ?? none
      peak = Math.max(peak, worth)
      if (peak > 0) fall = Math.max(fall, (peak - worth) / peak)
      died ||= worth * DEAD_PART <= start
    }
    ends[path] = Math.round(worth)
    halfEnds[path] = Math.round(half)
    noneEnds[path] = Math.round(none)
    falls[path] = fall
    if (died) dead++
  }
  for (const sums of [ends, halfEnds, noneEnds, falls]) sums.sort()
  const fall = at(falls, 0.5)
  const { profitable, ...sums } = endsOf(start, ends)
  return {
    profit: score(profitPoints({ start, middle: sums.middle })),
    safety: score(100 * profitable * (1 - fall)),
    days: KSCORE_DAYS,
    paths,
    start,
    ...sums,
    profitable,
    dead: dead / paths,
    fall,
    ...(basis && { basis }),
    ...(weaker && {
      weaker: { half: endsOf(start, halfEnds), none: endsOf(start, noneEnds) },
    }),
  }
}
