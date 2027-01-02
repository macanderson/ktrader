/** How many legs of the bench luck alone would put above zero (`isAboveZero`). */

/**
 * The chance that a leg without an edge stands above zero, by the days on which it traded: the
 * row with the most days that it has.
 *
 * From a simulation, as `luck.test.ts` has it, with the real `summarizeDays`: 8,000 legs (3,000
 * in the last row) at each of 11 prices from 10 to 98 cents with each of 2, 5, 10, 20 and 40
 * trades a day, every trade independent of the others and held to a result that is worth its
 * price and its fee. A row is the mean over all 55, and the comment beside it how far those lie
 * apart. Dear contracts and few trades a day are at the low end of it.
 *
 * It is not the 2.5% that `errorsFor95` leaves above its margin. `summarizeDays` counts the
 * losses that would even out a profit as still ahead (`lossesAhead`), which widens the margin of
 * every leg in profit, and most where it has few days.
 */
const ABOVE_ZERO_BY_LUCK: readonly (readonly [days: number, chance: number])[] =
  [
    // One day has a margin that no average passes.
    [1, 0],
    [2, 0], // None of 440,000.
    [3, 0.001], // 0 to 1.4%
    [4, 0.004], // 0 to 1.9%
    [5, 0.005], // 0 to 1.7%
    [6, 0.007], // 0 to 1.9%
    [8, 0.008], // 0 to 1.8%
    [10, 0.0095], // 0 to 1.8%
    [14, 0.012], // 0 to 2.4%
    [20, 0.014], // 0 to 2.3%
    [30, 0.015], // 0 to 2.5%
    [60, 0.018], // 0 to 2.5%
    [150, 0.02], // 0.3 to 2.8%
  ]

/** The chance that a leg without an edge that traded on `days` days stands above zero. A rough number. */
export const aboveZeroByLuck = (days: number): number =>
  ABOVE_ZERO_BY_LUCK.findLast(([from]) => days >= from)?.[1] ?? 0

/**
 * About how many of these legs would stand above zero by luck alone, on average, if none had an
 * edge and every trade were independent of the others. It is rough, and no limit: where the
 * trades of one leg go together, more can. That two legs make the same trades does not change
 * the average, only how far it can be off.
 */
export const benchLuck = (traded: readonly { days: number }[]): number =>
  Math.round(
    traded.reduce((sum, { days }) => sum + aboveZeroByLuck(days), 0) * 1_000
  ) / 1_000
