/**
 * What the scores job does the same way for one strategy (`score-strategies.ts`) and for
 * a set of them (`score-sets.ts`): it says when a test is due, reads the saved days, and
 * picks the markets that a rule can be tested on.
 */
import type { MarketBars, Rule, TestMarket } from "@ktrader/core"
import { hasNightlyOdds, numbersOf } from "@ktrader/core/pricing/nightly"
import { LOOKED_AT_STRIKES } from "@ktrader/core/rules/ladder"
import { backtestProblem, marketsFor } from "@ktrader/core/sim/backtest"
import type { DatasetManifest, DocumentStore } from "@ktrader/db"
import { readShard, unpackBars } from "@ktrader/db"

/** Raise this when the same days would give a strategy other results than before. */
export const SCORING = 1

const DAY = 86_400_000
const HOURS_A_DAY = 24
const STOOD_STILL_MS = 3_600_000
/** Days read at once. */
const AT_ONCE = 3

/** A dataset with saved days, and since when the job knows the version that it has now. */
export interface SeenDataset {
  manifest: DatasetManifest
  seenTs: number
}

/** The last test of a line, with the version that each of its datasets had. */
export interface LastTest {
  testedTs: number
  scoring: number
  versions: Readonly<Record<string, string>>
}

/**
 * Whether a test has to be made: there is none, the way of scoring has changed, or a
 * dataset has another version than it had (a new day, or new nightly odds in old days). A
 * version that changes again and again while old days get their odds is waited out: every
 * dataset must have stood still for an hour, or the last test be a day old.
 *
 * @param scoring `SCORING`, and for a set `SET_SCORING`.
 */
export function isDue(
  last: LastTest | null,
  datasets: readonly SeenDataset[],
  now: number,
  scoring: number = SCORING
): boolean {
  if (last?.scoring !== scoring) return true
  return (
    datasets.some(
      ({ manifest: { info } }) => last.versions[info.id] !== info.version
    ) &&
    (now - last.testedTs >= DAY ||
      datasets.every(({ seenTs }) => now - seenTs >= STOOD_STILL_MS))
  )
}

/** What the memory of a run can hold of a dataset. */
export interface ReadDays {
  store: DocumentStore
  manifest: DatasetManifest
  maxMarkets: number
  signal: AbortSignal
}

/**
 * What `keep` makes of each of the newest days, oldest first, read a few days at a time.
 *
 * @param most How many markets of a day `keep` leaves at most. The days end where these come to `maxMarkets`.
 */
async function newestDays<Kept>(
  { store, manifest, maxMarkets, signal }: ReadDays,
  most: (shard: DatasetManifest["shards"][number]) => number,
  keep: (day: MarketBars[]) => Kept
): Promise<Kept[]> {
  let first = manifest.shards.length
  for (let held = 0; first > 0; first--) {
    const shard = manifest.shards[first - 1]
    held += shard ? most(shard) : 0
    if (held > maxMarkets && first < manifest.shards.length) break
  }
  const shards = manifest.shards.slice(first)
  const byDay = new Array<Kept>(shards.length)
  let next = 0
  const read = async (): Promise<void> => {
    for (let at = next++; at < shards.length; at = next++) {
      const shard = shards[at]
      if (!shard) return
      signal.throwIfAborted()
      const packed = await readShard(store, manifest, shard)
      if (!packed)
        throw new Error(
          "A saved day of the data is missing or damaged. The next run reads it again."
        )
      byDay[at] = keep(unpackBars(packed))
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, read))
  return byDay
}

/** The markets of the newest days of a dataset, up to `maxMarkets`, oldest first. */
export const marketsOf = async (days: ReadDays): Promise<MarketBars[]> =>
  (
    await newestDays(
      days,
      ({ markets }) => markets,
      (day) => day
    )
  ).flat()

/** The markets that a rule is tested on, or in plain words why it cannot be. */
export interface Testable<Market extends TestMarket = MarketBars> {
  markets: readonly Market[]
  problem: string | null
}

/**
 * What a rule is tested on. A rule with nightly numbers takes the markets with such odds:
 * days before the first night do not count as days without a trade.
 */
export function testable(rule: Rule, all: readonly MarketBars[]): Testable {
  const isNightly = numbersOf(rule) === "nightly"
  const markets = isNightly ? all.filter(hasNightlyOdds) : all
  return {
    markets,
    problem:
      isNightly && markets.length === 0 && all.length > 0
        ? "No day of this data has the nightly numbers yet."
        : backtestProblem(rule, markets),
  }
}

/**
 * The same for a ladder rule on the newest days of saved levels, up to `maxMarkets`. An
 * hour has dozens of levels and the rule looks at a few of them, so only those are kept
 * and counted. As many markets then reach as far back as those of a 15-minute series,
 * which has four an hour too.
 */
export async function testableHours(
  rule: Rule,
  days: ReadDays
): Promise<Testable<TestMarket>> {
  const byDay = await newestDays(
    days,
    ({ markets }) => Math.min(markets, HOURS_A_DAY * LOOKED_AT_STRIKES),
    (day) => {
      const { markets, problem } = testable(rule, day)
      return {
        hours: problem === null ? marketsFor(rule, markets) : [],
        problem,
      }
    }
  )
  const markets = byDay.flatMap(({ hours }) => hours)
  return {
    markets,
    problem: markets.length > 0 ? null : (byDay.at(-1)?.problem ?? null),
  }
}
