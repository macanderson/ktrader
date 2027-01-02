/**
 * What rules have to do with each other: which are near-copies, how their profits move
 * together, and what one more of them adds to those that are there.
 *
 * THE ORDER OF CHOICE, written down before the first search. A rule first passes the bar
 * of its tier by its own edge. Only then does this file give the places, and it can only
 * order rules that have passed. Places go one after the other to the rule that adds most:
 *
 *   adds = ½ × max(0, own − r × set)² / (1 − r²)
 *
 * `own` is the rule's average profit of a day divided by how much its days vary, `set` is
 * the same for everything that is there, each at equal risk, and r is how they move
 * together. It is the growth of a day that the rule adds to an account which already trades
 * the set at its best size. r is taken at the upper end of its margin, never below zero,
 * and at `UNKNOWN` when too few days have trades of both: what nobody can tell never looks
 * independent. Search days only.
 */
import { createRandom } from "../math/random"
import { countBits, countShared } from "./bits"
import type { Bits } from "./bits"

/** Rules that share at least this much of the trades of the smaller one are one idea. */
export const COPY_SHARE = 0.7
/** Days with trades of both, below which nobody can say how two rules move together. */
export const FEWEST_SHARED_DAYS = 20
/** r for a pair of which that cannot be said. */
export const UNKNOWN = 0.95

/** What a rule did, kept for comparing it. */
export interface Track {
  /** Market and side of each trade: `boughtBits`. */
  bought: Bits
  /** By day: profit as growth at a fixed stake, and zero on a day without a trade. */
  growth: Float64Array
  /** By day: whether it traded. */
  traded: Uint8Array
  /** By market: the most that its trade there can lose for one contract, in cents, for YES and NO as the result. Only markets with a trade. */
  atRisk: ReadonlyMap<number, readonly [number, number]>
}

export const overlapOf = (a: Bits, b: Bits): number => {
  const least = Math.min(countBits(a), countBits(b))
  return least === 0 ? 0 : countShared(a, b) / least
}

/** Puts near-copies together. The first of each group is the one that came first in the list. */
export function groupsOf<T extends { bought: Bits }>(
  ranked: readonly T[]
): T[][] {
  const groups: T[][] = []
  for (const one of ranked) {
    const same = groups.find(
      ([first]) => first && overlapOf(first.bought, one.bought) >= COPY_SHARE
    )
    if (same) same.push(one)
    else groups.push([one])
  }
  return groups
}

/** A figure with the range that it can lie in, 95 times in 100. Null when nobody can say. */
export type Ranged = { value: number; low: number; high: number } | null

export interface PairFigures {
  /** The share of the smaller rule's trades that both made: same market, same side. */
  overlap: { value: number; low: number; high: number }
  /** How the profits of a day move together, from −1 to 1. */
  daily: Ranged
  /** The same on the tenth of days that were worst for the two together. */
  worstDays: Ranged
  /** The most that both together can lose in one market that both bought, in cents for a contract of each. Exact for the days seen. */
  worstWindow: number
  sharedDays: number
}

/** Fisher's range of a correlation. */
export function rangeOf(r: number, count: number): Ranged {
  if (count < 4 || !Number.isFinite(r)) return null
  const z = Math.atanh(Math.max(-0.999999, Math.min(0.999999, r)))
  const error = 1.959964 / Math.sqrt(count - 3)
  return { value: r, low: Math.tanh(z - error), high: Math.tanh(z + error) }
}

export function correlationOf(
  a: readonly number[],
  b: readonly number[]
): number {
  const count = a.length
  const meanOf = (list: readonly number[]): number =>
    list.reduce((sum, one) => sum + one, 0) / count
  const [meanA, meanB] = [meanOf(a), meanOf(b)]
  let [ab, aa, bb] = [0, 0, 0]
  for (let at = 0; at < count; at++) {
    const [x, y] = [(a[at] ?? 0) - meanA, (b[at] ?? 0) - meanB]
    ab += x * y
    aa += x * x
    bb += y * y
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : NaN
}

/** Days on which both traded. */
const sharedDays = (a: Track, b: Track): number[] =>
  [...a.traded.keys()].filter((day) => a.traded[day] && b.traded[day])

export function pairOf(a: Track, b: Track): PairFigures {
  const days = sharedDays(a, b)
  const on = (track: Track, some: readonly number[]): number[] =>
    some.map((day) => track.growth[day] ?? 0)
  const isKnown = days.length >= FEWEST_SHARED_DAYS
  const both = (day: number): number =>
    (a.growth[day] ?? 0) + (b.growth[day] ?? 0)
  const worst = days
    .toSorted((x, y) => both(x) - both(y))
    .slice(0, Math.ceil(days.length / 10))
  let worstWindow = 0
  for (const [market, [yes, no]] of a.atRisk) {
    const other = b.atRisk.get(market)
    if (other)
      worstWindow = Math.max(worstWindow, yes + other[0], no + other[1])
  }
  const least = Math.min(countBits(a.bought), countBits(b.bought))
  const share = overlapOf(a.bought, b.bought)
  const error =
    least === 0 ? 1 : 1.96 * Math.sqrt((share * (1 - share)) / least)
  return {
    overlap: {
      value: share,
      low: Math.max(0, share - error),
      high: Math.min(1, share + error),
    },
    daily: isKnown
      ? rangeOf(correlationOf(on(a, days), on(b, days)), days.length)
      : null,
    // Ten days say nothing about how two rules move together either.
    worstDays:
      worst.length >= 10
        ? rangeOf(correlationOf(on(a, worst), on(b, worst)), worst.length)
        : null,
    worstWindow,
    sharedDays: days.length,
  }
}

/** The average of a day divided by how much the days vary. */
function steadyOf(growth: ArrayLike<number>): number {
  const days = Array.from(growth)
  const mean = days.reduce((sum, one) => sum + one, 0) / days.length
  const spread = Math.sqrt(
    days.reduce((sum, one) => sum + (one - mean) ** 2, 0) / days.length
  )
  return spread > 0 ? mean / spread : 0
}

/** All rules of a set as one, each at equal risk. Null for an empty set. */
function setOf(tracks: readonly Track[]): Track | null {
  const [first] = tracks
  if (!first) return null
  const growth = new Float64Array(first.growth.length)
  const traded = new Uint8Array(first.traded.length)
  for (const track of tracks) {
    const spread = Math.sqrt(
      track.growth.reduce((sum, one) => sum + one * one, 0)
    )
    if (spread === 0) continue
    for (let day = 0; day < growth.length; day++) {
      growth[day] = (growth[day] ?? 0) + (track.growth[day] ?? 0) / spread
      if (track.traded[day]) traded[day] = 1
    }
  }
  return { bought: new Uint32Array(0), growth, traded, atRisk: new Map() }
}

/** What a rule adds to the set that is there: the formula at the head of this file. */
export function addsTo(rule: Track, there: readonly Track[]): number {
  const own = steadyOf(rule.growth)
  const set = setOf(there)
  if (!set) return Math.max(0, own) ** 2 / 2
  const days = sharedDays(rule, set)
  const figures =
    days.length >= FEWEST_SHARED_DAYS
      ? rangeOf(
          correlationOf(
            days.map((day) => rule.growth[day] ?? 0),
            days.map((day) => set.growth[day] ?? 0)
          ),
          days.length
        )
      : null
  const r = Math.min(UNKNOWN, Math.max(0, figures?.high ?? UNKNOWN))
  const more = Math.max(0, own - r * Math.max(0, steadyOf(set.growth)))
  return more ** 2 / (1 - r * r) / 2
}

/** Gives `places` to the rules that add most, one after the other. */
export function chosen<T extends { track: Track }>(
  passed: readonly T[],
  there: readonly Track[],
  places: number
): { one: T; adds: number }[] {
  const left = [...passed]
  const taken: { one: T; adds: number }[] = []
  while (taken.length < places && left.length > 0) {
    const set = [...there, ...taken.map(({ one }) => one.track)]
    let best = { at: 0, adds: -1 }
    left.forEach((one, at) => {
      const adds = addsTo(one.track, set)
      if (adds > best.adds) best = { at, adds }
    })
    const [one] = left.splice(best.at, 1)
    if (one) taken.push({ one, adds: best.adds })
  }
  return taken
}

/**
 * How many independent edges some rules are worth: n² / sum of r² over all pairs, a rule
 * with itself among them, where r is how the profits of a day move together. Ten copies are 1 and ten strangers are 10. A pair that nobody can judge counts as `UNKNOWN`.
 * The range comes from drawing whole days again.
 */
export function independentEdges(
  tracks: readonly Pick<Track, "growth" | "traded">[],
  seed: number,
  draws = 200
): Ranged {
  const [first] = tracks
  if (!first) return null
  const days = first.growth.length
  const worth = (drawn: readonly number[]): number => {
    let sum = 0
    for (const a of tracks)
      for (const b of tracks) {
        if (a === b) {
          sum += 1
          continue
        }
        const shared = drawn.filter((day) => a.traded[day] && b.traded[day])
        const r =
          shared.length < FEWEST_SHARED_DAYS
            ? UNKNOWN
            : correlationOf(
                shared.map((day) => a.growth[day] ?? 0),
                shared.map((day) => b.growth[day] ?? 0)
              )
        sum += (Number.isFinite(r) ? r : UNKNOWN) ** 2
      }
    return tracks.length ** 2 / sum
  }
  const random = createRandom(seed)
  const all = Array.from({ length: draws }, () =>
    worth(
      Array.from({ length: days }, () => Math.floor(random.uniform() * days))
    )
  ).sort((a, b) => a - b)
  return {
    value: worth(Array.from({ length: days }, (_, day) => day)),
    low: all[Math.floor(draws * 0.025)] ?? NaN,
    high: all[Math.ceil(draws * 0.975) - 1] ?? NaN,
  }
}
