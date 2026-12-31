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
 *   It has to be a true limit. A surplus above it counts all the same: a round that is
 *   dropped for its result leaves the worse ones, and their evidence rises while nothing
 *   has changed. The bets stay fair up to twice this limit, because the largest stakes
 *   half. Beyond that a bet stops at 0 and is expected to gain while nothing has changed,
 *   so the detector can ring many times as often as its run length says.
 * @returns Null when the surplus is no number, or `most` is not above zero.
 */
export function shortfallEvidence(
  surplus: number,
  most: number
): number[] | null {
  if (!Number.isFinite(surplus) || !(most > 0)) return null
  return BET_FRACTIONS.map((fraction) =>
    Math.max(0, 1 - (fraction * surplus) / most)
  )
}

/**
 * Evidence that a stream earns more than its line: `shortfallEvidence` turned around,
 * for the test of a candidate (candidate.ts). `surplus` is the value of a round minus
 * its line, and `least` says how far below its line a round can fall at most. Fair
 * while the stream is expected to earn its line or less in every round, given everything
 * before it. Null for a round that fell further than `least`: then `least` was wrong. The
 * caller ends the test there (`evidenceOfRound` in candidate-judge.ts). A test that left
 * the round out and went on would keep the better ones.
 */
export const earnEvidence = (
  surplus: number,
  least: number
): number[] | null =>
  -surplus > least ? null : shortfallEvidence(-surplus, least)

/**
 * Evidence that our odds say more than the results hold: that the truth lies part of
 * the way from our odds to other odds, such as the market's price.
 *
 * Each part bets that the truth lies a fraction of the way from our odds to theirs,
 * from all of the way down to 1/128 of it. Fair while our odds are right, given
 * everything that was known when they were made.
 *
 * It does not say that their odds fit the results better than ours. It rings as surely
 * while ours are by far the nearer of the two, only later, and it never rings while
 * the truth is our odds or lies beyond them. So feed it the odds that the rule trades
 * on. Fed a model's own odds for a rule that trades on learned ones, it rings on the
 * distance between those two, whatever the edge.
 *
 * What says "theirs fit better" is another stream: the squared error of their odds
 * minus that of ours, with the line 0, for `shortfallEvidence`. It rings only while
 * theirs are the nearer, and it takes four to seven times as many rounds: four with
 * the largest surplus of each round as its limit, more with a limit of 1.
 * evidence.test.ts shows each of these.
 *
 * @param ours Our chance that it happens, above 0 and below 1. The odds that the rule trades on.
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

/** Our odds and theirs for one round, each as a chance. */
export interface OddsPair {
  ours: number
  theirs: number
}

/** What one result tells when the truth is `theirs` and we say `ours`: the Kullback-Leibler distance. */
const toldByOneResult = ({ ours, theirs }: OddsPair): number =>
  (theirs > 0 ? theirs * Math.log(theirs / ours) : 0) +
  (theirs < 1 ? (1 - theirs) * Math.log((1 - theirs) / (1 - ours)) : 0)

/**
 * About how many rounds pass before a detector on `oddsEvidence` rings when the results
 * follow their odds from now on: ln(run length) divided by what one result tells on
 * average. It reads no result, so it is known before the first one.
 *
 * This is how soon results can show that an edge is gone, and not only for this
 * detector: with one result a round and the same rate of false alarms, none is much
 * sooner (Lorden, "Procedures for reacting to a change in distribution", 1971, for the
 * worst case and a long run length). A shorter run length buys little, because only its
 * logarithm counts. So where the rule's odds lie close to the price, results guard
 * against a break, and only a sign that needs no result can tell a fade in time.
 *
 * Near even odds one result tells (ours - theirs)² / (2 × theirs × (1 - theirs)), which
 * makes this `roundsToSee` with the distance between the odds as the drop.
 *
 * @param pairs The odds of rounds like the ones to come, such as those of the last weeks. A pair that `oddsEvidence` refuses is left out.
 * @returns Infinity when no pair is left, when ours and theirs never differ, or when the run length is not above 1.
 */
export function oddsRoundsToSee(
  pairs: readonly OddsPair[],
  runLength: number
): number {
  let told = 0
  let counted = 0
  for (const pair of pairs) {
    if (!(pair.ours > 0 && pair.ours < 1)) continue
    if (!(pair.theirs >= 0 && pair.theirs <= 1)) continue
    told += toldByOneResult(pair)
    counted++
  }
  if (!(told > 0) || !(runLength > 1)) return Number.POSITIVE_INFINITY
  return Math.ceil((Math.log(runLength) * counted) / told)
}

/**
 * About how many rounds pass before a detector rings after a stream has dropped by
 * `drop`, when one round scatters by `spread` around its average: 2 × spread² ×
 * ln(run length) / drop². It is a rule of thumb for a small drop, good to say "weeks"
 * or "years", not to count days.
 *
 * @param spread The standard deviation of one round, in the unit of `drop`.
 * @returns Infinity without a drop, and when the run length is not above 1.
 */
export const roundsToSee = (
  drop: number,
  spread: number,
  runLength: number
): number =>
  drop > 0 && runLength > 1
    ? Math.ceil((2 * spread ** 2 * Math.log(runLength)) / drop ** 2)
    : Number.POSITIVE_INFINITY
