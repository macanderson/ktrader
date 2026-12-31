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
 */
import { type KScores, profitPoints } from "../account"
import { createRandom } from "../math/random"
import type { Micros } from "../units"
import { drawDays, PATHS } from "./account"
import type { DayOutcome } from "./account"

export const KSCORE_DAYS = 90
/** An account with one of this many parts of its start left is dead. */
const DEAD_PART = 100
/** Mixed into the run's seed, so that these draws move no number that the range draws. */
const SEED_MARK = 0x4b53_434f

const score = (points: number): number =>
  Math.min(100, Math.max(1, Math.round(points)))

/** What this share of the values, sorted from small to large, is at or below. */
const at = (sorted: Float64Array, share: number): number =>
  sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] ?? 0

/**
 * The scores of a test whose days make `days` of an account that starts with
 * `start`. The same seed gives the same scores.
 */
export function kScoresOf(
  start: Micros,
  days: readonly DayOutcome[],
  seed: number,
  paths = PATHS
): KScores {
  const random = createRandom((seed ^ SEED_MARK) >>> 0)
  const ends = new Float64Array(paths)
  const falls = new Float64Array(paths)
  let [profitable, dead] = [0, 0]
  for (let path = 0; path < paths; path++) {
    const test = drawDays(days.length, random)
    let worth: number = start
    let peak: number = start
    let [fall, died] = [0, false]
    for (const i of drawDays(test.length, random, KSCORE_DAYS)) {
      worth = days[test[i] ?? 0]?.(worth) ?? worth
      peak = Math.max(peak, worth)
      if (peak > 0) fall = Math.max(fall, (peak - worth) / peak)
      died ||= worth * DEAD_PART <= start
    }
    ends[path] = Math.round(worth)
    falls[path] = fall
    if (worth > start) profitable++
    if (died) dead++
  }
  ends.sort()
  falls.sort()
  const middle = at(ends, 0.5)
  const fall = at(falls, 0.5)
  return {
    profit: score(profitPoints({ start, middle })),
    safety: score(100 * (profitable / paths) * (1 - fall)),
    days: KSCORE_DAYS,
    paths,
    start,
    low: at(ends, 0.05),
    middle,
    high: at(ends, 0.95),
    profitable: profitable / paths,
    dead: dead / paths,
    fall,
  }
}
