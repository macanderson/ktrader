/**
 * Fair evidence, for an e-detector (e-detector.ts), that a series no longer looks like
 * its own past: the chances a day, the gap between our odds and the price, the cost of
 * an order above the price seen, the age of a price.
 *
 * No threshold is set in the unit of the series. Each new value is only ranked among
 * all values so far. While the order of the values is a matter of chance (they are
 * exchangeable), every rank is equally likely and says nothing about the next one,
 * whatever the values look like. `shiftEvidence` bets against that.
 *
 * What it assumes is exactly that: a series with a weekly rhythm or a slow drift is not
 * exchangeable, and the detector will say so. Feed it values that have no rhythm of
 * their own: one a day, or the difference from the same hour a week before.
 *
 * Sources: Vovk, Nouretdinov and Gammerman, "Testing exchangeability on-line", 2003.
 * The bet is the average of the bets k × p^(k-1) over all k from 0 to 1, from Vovk and
 * Wang, "E-values: calibration, combination and applications", 2021.
 */

export interface RankHistory {
  /** Values that differ by less than this count as the same. */
  step: number
  /** How often each value came, from the lowest to the highest. A value is the number of steps from zero. */
  counts: readonly (readonly [steps: number, count: number])[]
  /** Values that went in. */
  seen: number
}

/**
 * A history without values.
 *
 * @param step The smallest difference that matters, above zero: 1 for a count, a tenth of a cent for a price. The history holds one entry for each value that differs by it, so a coarse step keeps it small.
 */
export const startRanks = (step: number): RankHistory => ({
  step,
  counts: [],
  seen: 0,
})

/**
 * Adds a value and says where it stands: the share of the history, this value
 * included, that is higher. 0 is the highest so far and 1 the lowest. Values that are
 * the same share their places by `tie`.
 *
 * @param tie A random number above 0 and below 1 that has nothing to do with the series. `tieBreak` makes one.
 * @returns Null for a value or a tie that cannot be used. The history is then as before.
 */
export function rankAmong(
  history: RankHistory,
  value: number,
  tie: number
): { history: RankHistory; high: number } | null {
  const { step, counts, seen } = history
  if (!Number.isFinite(value) || !(step > 0) || !(tie > 0 && tie < 1))
    return null
  const steps = Math.round(value / step)
  let higher = 0
  let same = 1
  const next: [number, number][] = []
  let placed = false
  for (const [at, count] of counts) {
    if (at > steps) {
      higher += count
      if (!placed) {
        next.push([steps, 1])
        placed = true
      }
      next.push([at, count])
    } else if (at === steps) {
      same += count
      next.push([at, count + 1])
      placed = true
    } else next.push([at, count])
  }
  if (!placed) next.push([steps, 1])
  return {
    history: { step, counts: next, seen: seen + 1 },
    high: (higher + tie * same) / (seen + 1),
  }
}

/**
 * A number above 0 and below 1 for sharing places among equal values. It is the same
 * for the same series and place, so a replay rings at the same moment.
 *
 * @param seed Any whole number that stands for the series.
 * @param place The place of the value in the series, counted from 0.
 */
export function tieBreak(seed: number, place: number): number {
  // One step of mulberry32, as in testing/random.ts, started from the series and the place.
  let x =
    (Math.imul(seed | 0, 0x9e3779b1) + Math.imul(place | 0, 0x85ebca6b)) | 0
  x = (x + 0x6d2b79f5) | 0
  let mixed = Math.imul(x ^ (x >>> 15), x | 1)
  mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
  return (((mixed ^ (mixed >>> 14)) >>> 0) + 0.5) / 4_294_967_296
}

/**
 * What the bet pays when a share `p` comes out: large when it is near 0, and never
 * less than half. Over all `p` from 0 to 1 it averages 1, which makes it fair.
 */
function lowShareBet(p: number): number {
  if (!(p > 0)) return Number.POSITIVE_INFINITY
  if (p >= 1) return 0.5
  const log = Math.log(p)
  // Close to 1 the formula below is zero divided by zero. There the series in the
  // logarithm is exact enough: (1/2 + log/3 + log²/8 + log³/30 + log⁴/144) / p.
  if (log > -0.01)
    return (1 / 2 + log / 3 + log ** 2 / 8 + log ** 3 / 30 + log ** 4 / 144) / p
  return (1 - p + p * log) / (p * log ** 2)
}

/**
 * Evidence that the series has moved, from where a new value stands in its history.
 * One part, so the detector has one.
 *
 * @param high What `rankAmong` returned.
 * @param side `up` looks for values that are higher than before, `down` for lower ones, `both` for either.
 */
export function shiftEvidence(
  high: number,
  side: "up" | "down" | "both"
): number[] | null {
  if (!(high > 0 && high < 1)) return null
  if (side === "up") return [lowShareBet(high)]
  if (side === "down") return [lowShareBet(1 - high)]
  return [(lowShareBet(high) + lowShareBet(1 - high)) / 2]
}
