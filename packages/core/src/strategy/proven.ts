/**
 * The bar that a strategy has to pass to be listed and offered (the owner's decision of
 * 30 December 2026): its test made something, and its K Profit Score is within a tenth of
 * the best one for the same contracts.
 *
 * There are two ways to pass, and one is enough:
 *
 * - **alone**: against every other strategy on the same series of contracts.
 * - **in a setup**: the strategy is a part of a setup that passes against the other setups
 *   of the same class. A setup is tested as one account, so it is judged as one. A part
 *   can be worth its place there and still be far behind the best strategy by itself.
 *
 * Only what can be listed and picked hangs on this. A bot goes on with what it trades, and
 * the versions stay in the catalog, because runs, orders and tests name them.
 */
import type { KScores } from "../account"

/** A K Profit Score of 1 is a test whose middle replay won nothing. */
export const MADE_NOTHING = 1
/** How many tenths of the best score are enough. */
const TENTHS_OF_BEST = 9

type Profit = KScores["profit"]

/** The test of one strategy on one series. */
export interface VersionScore {
  /** `bodyHash` of its rule. */
  hash: string
  series: string
  /** The K Profit Score. Null when there is none: too few days, or it cannot be tested there. */
  profit: Profit | null
}

/** The test of one setup, in one account. */
export interface SetupScore {
  name: string
  /** Setups are held against those with the same one: the class of their contracts. */
  group: string
  profit: Profit | null
  parts: readonly { hash: string; series: string }[]
}

export type Standing =
  /** It passes by itself. `setups` are those that pass with it too. */
  | { kind: "alone"; setups: readonly string[] }
  | { kind: "in_setup"; setups: readonly string[] }
  /**
   * It made something, but less than nine tenths of `best`, the score of the strategy
   * `bestHash`. That one can be retired: then nothing that is listed has the best score,
   * and whoever reads this has to be told which one does.
   */
  | { kind: "behind"; best: Profit; bestHash: string }
  | { kind: "made_nothing" }
  | { kind: "no_score" }

export const isProven = ({ kind }: Standing): boolean =>
  kind === "alone" || kind === "in_setup"

/** The best of these scores. Null when none of them made anything: then nothing passes. */
export function bestProfit(scores: Iterable<Profit | null>): Profit | null {
  let best = MADE_NOTHING
  for (const one of scores) best = Math.max(best, one ?? 0)
  return best > MADE_NOTHING ? best : null
}

/** Whether a score made something and is at least nine tenths of the best. */
export const passesBar = (
  profit: Profit | null,
  best: Profit | null
): boolean =>
  profit !== null &&
  best !== null &&
  profit > MADE_NOTHING &&
  // In whole numbers, so that exactly nine tenths passes.
  profit * 10 >= best * TENTHS_OF_BEST

/** The best score of each group. */
function bestOfEach<T extends { profit: Profit | null }>(
  all: readonly T[],
  groupOf: (one: T) => string
): Map<string, Profit | null> {
  const scores = new Map<string, (Profit | null)[]>()
  for (const one of all) {
    const known = scores.get(groupOf(one))
    if (known) known.push(one.profit)
    else scores.set(groupOf(one), [one.profit])
  }
  return new Map(
    Array.from(scores, ([group, those]) => [group, bestProfit(those)])
  )
}

const keyOf = (hash: string, series: string): string => `${series} ${hash}`

/**
 * How every strategy stands on every series that it was tested on or that a setup trades
 * it on. The answer is asked with the `bodyHash` and the series. Whatever it was not told
 * about has no score.
 */
export function standingsOf(
  versions: readonly VersionScore[],
  setups: readonly SetupScore[]
): (hash: string, series: string) => Standing {
  const bestSetup = bestOfEach(setups, ({ group }) => group)
  const inSetups = new Map<string, string[]>()
  for (const { name, group, profit, parts } of setups)
    if (passesBar(profit, bestSetup.get(group) ?? null))
      for (const { hash, series } of parts) {
        const key = keyOf(hash, series)
        const names = inSetups.get(key) ?? []
        // A setup is tested once for each engine, under one name.
        if (!names.includes(name)) inSetups.set(key, [...names, name])
      }
  const best = bestOfEach(versions, ({ series }) => series)
  const profits = new Map(
    versions.map(({ hash, series, profit }) => [keyOf(hash, series), profit])
  )
  return (hash, series) => {
    const names = inSetups.get(keyOf(hash, series)) ?? []
    const profit = profits.get(keyOf(hash, series)) ?? null
    const top = best.get(series) ?? null
    if (passesBar(profit, top)) return { kind: "alone", setups: names }
    if (names.length > 0) return { kind: "in_setup", setups: names }
    if (profit === null) return { kind: "no_score" }
    const first = versions.find(
      (one) => one.series === series && one.profit === top
    )
    return profit <= MADE_NOTHING || top === null || first === undefined
      ? { kind: "made_nothing" }
      : { kind: "behind", best: top, bestHash: first.hash }
  }
}
