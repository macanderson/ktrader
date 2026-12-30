/**
 * Fair evidence for an e-detector (e-detector.ts) from two kinds of streams: a number
 * that has an upper limit, and odds beside a result. And the first kind turned around,
 * for the test of a candidate (candidate.ts).
 *
 * Evidence is fair when it is zero or more and expected to be at most 1 while nothing
 * has changed. Both kinds here are bets: each part stakes a fraction of what it has on
 * the change. No part knows the size of the change, so there is one for each fraction,
 * and the detector averages them.
 *
 * What results alone can show is limited by their noise, not by the method. One
 * contract pays a dollar or nothing, which is far more than the few cents of an edge,
 * so a lost edge takes thousands of settled orders to show in the results. `roundsToSee`
 * says how many. A stream with less noise shows a change sooner through the same
 * detector: the price a few minutes after an order, for one.
 *
 * Source for the bets: Waudby-Smith and Ramdas, "Estimating means of bounded random
 * variables by betting", 2020.
 */

/** The fraction that each part stakes on the change. */
export const BET_FRACTIONS: readonly number[] = [
  1 / 2,
  1 / 4,
  1 / 8,
  1 / 16,
  1 / 32,
  1 / 64,
  1 / 128,
  1 / 256,
]

/** How many parts a detector for this evidence has. */
export const BET_PARTS = BET_FRACTIONS.length

/**
 * Evidence that a stream has fallen below its line.
 *
 * Fair while the stream is expected to be at or above the line, given everything that
 * was known before: for an order, given what was known when it was sent. Nothing else
 * is assumed about the stream.
 *
 * @param surplus The value minus its line. For an order: what one contract made after fees, minus what it had to make.
 * @param most The largest surplus there can be. A contract pays at most a dollar, so with a line of zero or more it is one dollar.
 * @returns Null when the surplus is above `most` or no number. Then the limit was wrong, and the round does not count.
 */
export function shortfallEvidence(
  surplus: number,
  most: number
): number[] | null {
  if (!Number.isFinite(surplus) || !(most > 0) || surplus > most) return null
  return BET_FRACTIONS.map((fraction) => 1 - (fraction * surplus) / most)
}

/**
 * Evidence that a stream earns more than its line: `shortfallEvidence` turned around,
 * for the test of a candidate (candidate.ts). `surplus` is the value of a round minus
 * its line, and `least` says how far below its line a round can fall at most. Fair
 * while the stream earns its line or less on average. Null for a round that fell
 * further than `least`: then `least` was wrong, and the test would not be fair.
 */
export const earnEvidence = (surplus: number, least: number): number[] | null =>
  shortfallEvidence(-surplus, least)

/**
 * Evidence that other odds fit the results better than ours: the market's price
 * against the model.
 *
 * Each part bets that the truth lies a fraction of the way from our odds to theirs.
 * Fair while our odds are right, given everything that was known when they were made.
 *
 * @param ours Our chance that it happens, above 0 and below 1.
 * @param theirs Their chance, from 0 to 1.
 * @returns Null when one of the two is not such a chance.
 */
export function oddsEvidence(
  ours: number,
  theirs: number,
  happened: boolean
): number[] | null {
  if (!(ours > 0 && ours < 1) || !(theirs >= 0 && theirs <= 1)) return null
  const ratio = happened ? theirs / ours : (1 - theirs) / (1 - ours)
  // The largest fraction here is 1: all of the stake on their odds.
  return BET_FRACTIONS.map((fraction) => 1 + 2 * fraction * (ratio - 1))
}

/**
 * About how many rounds pass before a detector rings after a stream has dropped by
 * `drop`, when one round scatters by `spread` around its average: 2 × spread² ×
 * ln(run length) / drop². It is a rule of thumb for a small drop, good to say "weeks"
 * or "years", not to count days.
 *
 * @param spread The standard deviation of one round, in the unit of `drop`.
 */
export const roundsToSee = (
  drop: number,
  spread: number,
  runLength: number
): number =>
  drop > 0
    ? Math.ceil((2 * spread ** 2 * Math.log(runLength)) / drop ** 2)
    : Number.POSITIVE_INFINITY
