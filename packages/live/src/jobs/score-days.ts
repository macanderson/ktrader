/**
 * What the scores job does the same way for one strategy (`score-strategies.ts`) and for
 * a set of them (`score-sets.ts`): it says when a test is due, reads the saved days, and
 * picks the markets that a rule can be tested on.
 */
import type { MarketBars, Rule, TestMarket } from "@ktrader/core"
import { hasNightlyOdds, numbersOf } from "@ktrader/core/pricing/nightly"
import { backtestProblem, marketsFor } from "@ktrader/core/sim/backtest"
import type { DatasetManifest, DatasetShard, DocumentStore } from "@ktrader/db"
import { readShard, unpackBars } from "@ktrader/db"

/** Raise this when the same days would give a strategy other results than before. */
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

/** Where saved days are read from. */
export interface SavedDays {
  store: DocumentStore
  manifest: DatasetManifest
  signal: AbortSignal
}

/** The newest days with up to `maxMarkets` markets together, and the newest one always. */
export function newestDays(
  { shards }: Pick<DatasetManifest, "shards">,
  maxMarkets: number
): DatasetShard[] {
  let first = shards.length
  for (let held = 0; first > 0; first--) {
    held += shards[first - 1]?.markets ?? 0
    if (held > maxMarkets && first < shards.length) break
  }
  return shards.slice(first)
}

/** What `keep` makes of each of these days, in their order. A few are read at a time. */
async function readDays<Kept>(
  { store, manifest, signal }: SavedDays,
  days: readonly DatasetShard[],
  keep: (day: MarketBars[]) => Kept
): Promise<Kept[]> {
  const kept = new Array<Kept>(days.length)
  let next = 0
  const read = async (): Promise<void> => {
    for (let at = next++; at < days.length; at = next++) {
      const day = days[at]
      if (!day) return
      signal.throwIfAborted()
      const packed = await readShard(store, manifest, day)
      if (!packed)
        throw new Error(
          "A saved day of the data is missing or damaged. The next run reads it again."
        )
      kept[at] = keep(unpackBars(packed))
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, read))
  return kept
}

/** The markets of these days, oldest first. */
export const marketsOf = async (
  saved: SavedDays,
  days: readonly DatasetShard[]
): Promise<MarketBars[]> => (await readDays(saved, days, (day) => day)).flat()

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
 * The same for a ladder rule, on days of saved levels. An hour has dozens of levels and the
 * rule looks at a few of them, so only the hours that it is tested on stay in memory.
 */
export async function testableHours(
  rule: Rule,
  saved: SavedDays,
  days: readonly DatasetShard[]
): Promise<Testable<TestMarket>> {
  const read = await readDays(saved, days, (day) => {
    const { markets, problem } = testable(rule, day)
    return { hours: problem === null ? marketsFor(rule, markets) : [], problem }
  })
  const markets = read.flatMap(({ hours }) => hours)
  return {
    markets,
    problem: markets.length > 0 ? null : (read.at(-1)?.problem ?? null),
  }
}
