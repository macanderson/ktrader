/**
 * How good the best of many worthless rules looks, so that the search finds no winner by
 * luck. Every rule that is scored counts, whatever becomes of it.
 *
 * ONE ROUND. Whole New York days are drawn again, many times, the same days for every rule.
 * In each drawing every rule is first set to earn nothing on average, and what is kept is
 * the highest t-value among all rules of the round. So rules that trade the same moments
 * count as what they are, nearly one try, and a day on which everything won stays one day
 * for all of them. The t-value is worked out as the bar measures it, with the losses that
 * may still be ahead (`strengthOf`), on the real sizes of wins and losses: a rule that
 * buys at 98 cents and rarely loses has longer tails than a normal curve, and those are
 * in the drawings.
 *
 * ALL ROUNDS. The height that one round in twenty of worthless rules reaches says how many
 * independent tries the round was worth (`effectiveTries`): that many draws of a normal
 * curve reach it as often. The bar of a round is what the sum of these numbers over every
 * round so far asks for, this one included. It only rises. A round of 50,000 near-copies
 * adds little, and one of 50,000 different rules adds nearly 50,000.
 */
import { normCdf, normInv } from "../math/normal"
import { createRandom } from "../math/random"
import { lossAhead } from "./score"
import type { Score } from "./score"

/** How often a whole search without any edge may send a rule past the first bar. */
export const LUCK_CHANCE = 0.05
/** Drawings of a round. The height of one in twenty then rests on the 20 highest. */
export const LUCK_DRAWS = 400

export interface LuckMeter {
  /** Counts a rule in: what it would have shown in each drawing, had it earned nothing. */
  add(score: Score): void
  /** The highest t-value of each drawing so far. */
  maxima(): number[]
}

/**
 * @param days The days of the search, as places in `Looks.days`.
 * @param seed The same for every part of a round, or the parts would draw other days.
 * @param before What an earlier part of the round left: `maxima`.
 */
export function luckMeter(
  days: { from: number; to: number },
  seed: number,
  before: readonly number[] = []
): LuckMeter {
  const count = days.to - days.from
  const draws = LUCK_DRAWS
  const highest = Float64Array.from(
    { length: draws },
    (_, at) => before[at] ?? 0
  )
  const random = createRandom(seed)
  /** How often each day is in each drawing, day after day. */
  const times = new Float64Array(draws * count)
  for (let draw = 0; draw < draws; draw++)
    for (let one = 0; one < count; one++) {
      const day = Math.floor(random.uniform() * count)
      times[day * draws + draw] = (times[day * draws + draw] ?? 0) + 1
    }
  const sums = new Float64Array(draws)
  const squares = new Float64Array(draws)
  return {
    add(score) {
      const { pnlOf, qtyOf, pnl, qty, days: active } = score
      if (qty === 0 || active < 2) return
      const net = pnl / qty
      sums.fill(0)
      squares.fill(0)
      for (let day = 0; day < count; day++) {
        const size = qtyOf[days.from + day] ?? 0
        if (size === 0) continue
        const off = (pnlOf[days.from + day] ?? 0) - net * size
        const square = off * off
        const at = day * draws
        for (let draw = 0; draw < draws; draw++) {
          const drawn = times[at + draw] ?? 0
          sums[draw] = (sums[draw] ?? 0) + drawn * off
          squares[draw] = (squares[draw] ?? 0) + drawn * square
        }
      }
      const spread = active / (active - 1)
      const ahead = lossAhead(score)
      for (let draw = 0; draw < draws; draw++) {
        const sum = sums[draw] ?? 0
        if (sum <= 0) continue
        const t = sum / Math.sqrt((squares[draw] ?? 0) * spread + sum * ahead)
        if (t > (highest[draw] ?? 0)) highest[draw] = t
      }
    },
    maxima: () => [...highest],
  }
}

/** The height that only a share `chance` of the drawings reach. */
export function heightOf(
  maxima: readonly number[],
  chance = LUCK_CHANCE
): number {
  const sorted = maxima.toSorted((a, b) => b - a)
  return sorted[Math.max(0, Math.ceil(sorted.length * chance) - 1)] ?? 0
}

/**
 * How many independent tries of a normal curve reach this height as often. It can be more
 * than the rules that were scored, where wins and losses have long tails.
 */
export const effectiveTries = (
  height: number,
  chance = LUCK_CHANCE
): number =>
  Math.max(1, Math.log1p(-chance) / Math.log(Math.min(1 - 1e-15, normCdf(height))))

/** The t-value that the best of so many independent worthless tries passes with this chance. */
export const barOfTries = (tries: number, chance = LUCK_CHANCE): number =>
  normInv((1 - chance) ** (1 / Math.max(1, tries)))
