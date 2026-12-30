/**
 * What the scores job does the same way for one strategy (`score-strategies.ts`) and for
 * a set of them (`score-sets.ts`): it says when a test is due, reads the saved days, and
 * picks the markets that a rule can be tested on.
 */
import type { MarketBars, Rule } from "@ktrader/core"
import { hasNightlyOdds, numbersOf } from "@ktrader/core/pricing/nightly"
import { backtestProblem } from "@ktrader/core/sim/backtest"
import type { DatasetManifest, DocumentStore } from "@ktrader/db"
import { readShard, unpackBars } from "@ktrader/db"

/** Raise this when the same days would give other results than before. */
export const SCORING = 1

const DAY = 86_400_000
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
 * Whether a test has to be made: there is none, `SCORING` has changed, or a dataset has
 * another version than it had (a new day, or new nightly odds in old days). A version
 * that changes again and again while old days get their odds is waited out: every
 * dataset must have stood still for an hour, or the last test be a day old.
 */
export function isDue(
  last: LastTest | null,
  datasets: readonly SeenDataset[],
  now: number
): boolean {
  if (last?.scoring !== SCORING) return true
  return (
    datasets.some(
      ({ manifest: { info } }) => last.versions[info.id] !== info.version
    ) &&
    (now - last.testedTs >= DAY ||
      datasets.every(({ seenTs }) => now - seenTs >= STOOD_STILL_MS))
  )
}

/** The markets of the newest days of a dataset, up to `maxMarkets`, oldest first. Read a few days at a time. */
export async function marketsOf(
  store: DocumentStore,
  manifest: DatasetManifest,
  maxMarkets: number,
  signal: AbortSignal
): Promise<MarketBars[]> {
  let first = manifest.shards.length
  for (let held = 0; first > 0; first--) {
    held += manifest.shards[first - 1]?.markets ?? 0
    if (held > maxMarkets && first < manifest.shards.length) break
  }
  const shards = manifest.shards.slice(first)
  const byDay = new Array<MarketBars[]>(shards.length)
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
      byDay[at] = unpackBars(packed)
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, read))
  return byDay.flat()
}

/**
 * The markets that a rule is tested on, or in plain words why it cannot be. A rule with
 * nightly numbers takes those with such odds: days before the first night do not count
 * as days without a trade.
 */
export function testable(
  rule: Rule,
  all: readonly MarketBars[]
): { markets: readonly MarketBars[]; problem: string | null } {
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
