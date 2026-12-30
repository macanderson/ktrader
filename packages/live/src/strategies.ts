/**
 * Follows every strategy version of the catalog on Kalshi's real prices, day by day,
 * so that the Strategies page can say what each one would have made. Every version
 * trades one contract at a time, as the bot would, whether or not a bot trades it.
 *
 * All it knows follows from the past. If its document is lost or damaged, it reads
 * the last weeks again. A version that is new in the catalog gets those weeks too, and
 * the others keep what was counted before them.
 *
 * Versions whose rule goes by the nightly numbers have a document of their own, because
 * the trust in those odds is another one. So neither side ever waits for the other.
 */
import type { MarketBars, RuleMarket } from "@ktrader/core"
import { newYorkDay } from "@ktrader/core"
import { trustOn } from "@ktrader/core/learning/trust"
import { type Numbers, numbersOf } from "@ktrader/core/pricing/nightly"
import { type DayTally, joinDays, tallyDays } from "@ktrader/core/sim/stats"
import {
  type CatalogVersion,
  STRATEGY_VERSIONS,
} from "@ktrader/core/strategy/catalog"
import { playEvent } from "@ktrader/core/strategy/window"
import {
  type DocumentStore,
  type JsonDocument,
  jsonDocument,
  type Viewer,
} from "@ktrader/db"
import {
  isAmount,
  isCount,
  isId,
  isInteger,
  isMoment,
  isText,
  listOf,
  shape,
} from "@ktrader/db/check"
import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"

import { type BarsLoader, goOnFrom, nextBars, type PastSeries } from "./bars"
import { readTrust, type TrustState } from "./trust"

/** Raise this when the same prices would lead to other results than before. */
export const CALCULATION = 1

/**
 * The series that a rule for this kind of market is followed on, each by itself:
 * a rule for up-or-down contracts on those of every coin, Bitcoin's first.
 * Nobody loads the past of ranges, and no test takes the strikes of an hour as one market.
 */
export const seriesOfMarket = (market: RuleMarket): readonly PastSeries[] =>
  market === "updown"
    ? UPDOWN_SERIES.map(({ series }) => series)
    : market === "above"
      ? ["KXBTCD"]
      : []

export type FollowedVersion = Pick<CatalogVersion, "hash" | "rule">

/** What one version did with one contract at a time. */
export interface VersionRecord {
  /** `bodyHash` of its rule. */
  hash: string
  /** Everything that closed after this moment and until `StrategiesRecord.through` has been counted. */
  from: number
  /** The days it traded on, the first one first. */
  days: DayTally[]
}

export interface StrategiesRecord {
  through: number
  versions: VersionRecord[]
}

export interface Saved extends StrategiesRecord {
  calculation: number
}

const isSaved = shape<Saved>({
  calculation: isCount,
  through: isMoment,
  versions: listOf(
    shape<VersionRecord>({
      hash: isId,
      from: isMoment,
      days: listOf(
        shape<DayTally>({
          day: isText,
          trades: isCount,
          markets: isCount,
          wins: isCount,
          losses: isCount,
          qty: isCount,
          squares: isAmount,
          worstLoss: isAmount,
          paid: isAmount,
          fees: isAmount,
          pnl: isInteger,
        })
      ),
    })
  ),
})

/** Where the results on one series are kept, for the versions whose rule goes by these numbers. */
export const documentOf = (
  { userId }: Viewer,
  series: PastSeries,
  numbers?: Numbers
): JsonDocument<Saved> => {
  const folder = `strategies/${userId}/${numbers === "nightly" ? "nightly/" : ""}`
  return jsonDocument(`${folder}${series}.json`, (saved) =>
    isSaved(saved) && saved.calculation === CALCULATION ? saved : null
  )
}

/**
 * What is known by now about the versions whose rule goes by these numbers. Null when
 * that is nothing. A version that is new in the catalog is not in it yet.
 */
export async function readStrategies(
  store: DocumentStore,
  viewer: Viewer,
  series: PastSeries,
  numbers?: Numbers
): Promise<StrategiesRecord | null> {
  const { value } = await documentOf(viewer, series, numbers).load(store)
  return value && { through: value.through, versions: value.versions }
}

/**
 * Adds what has finished since the last time, a day of it at most, for the versions of
 * the catalog whose rule goes by these numbers. True while there is
 * more to do: call it again. Of two calls at once, one has worked in vain and leaves
 * the rest to the other.
 *
 * It never gets ahead of `advanceTrust`, because a rule may go by the trust that our
 * own odds had at the time.
 */
export async function advanceStrategies(
  store: DocumentStore,
  viewer: Viewer,
  series: PastSeries,
  load: BarsLoader,
  now: number,
  signal?: AbortSignal,
  catalog: readonly FollowedVersion[] = STRATEGY_VERSIONS,
  numbers?: Numbers
): Promise<boolean> {
  const followed = catalog.filter(
    ({ rule }) =>
      numbersOf(rule) === numbers &&
      seriesOfMarket(rule.market).includes(series)
  )
  if (followed.length === 0) return false
  const document = documentOf(viewer, series, numbers)
  const [{ value, etag }, trust] = await Promise.all([
    document.load(store),
    readTrust(store, series, numbers),
  ])
  if (!trust) return false
  const begins = numbers === "nightly" ? firstTrusted(trust) : 0
  if (begins === null) return false
  const known = new Map(value?.versions.map((one) => [one.hash, one]))
  const isComplete = followed.every(({ hash }) => known.has(hash))
  const reached = value && isComplete ? value.through : null
  const through = Math.max(
    begins,
    await goOnFrom(load, series, reached, now, signal)
  )
  const until = Math.min(now, trust.through)
  const next = await nextBars(load, series, through, until, signal)
  if (!next) return false

  const rules = followed.map(({ hash, rule }) => ({ id: hash, rule }))
  const traded = new Map<string, DayTally[]>()
  for (const markets of byClose(next.bars)) {
    const openTs = markets[0]?.openTs ?? 0
    const window = playEvent(markets, rules, () =>
      trustOn(trust.nights, openTs)
    )
    if (!window) continue
    for (const [hash, trades] of window.trades)
      if (trades.length > 0)
        traded.set(hash, joinDays(traded.get(hash) ?? [], tallyDays(trades)))
  }
  const versions = followed.map(({ hash }): VersionRecord => {
    const before = known.get(hash) ?? { hash, from: through, days: [] }
    // Whoever starts over counts these weeks again, and keeps only what was before them.
    const kept = isComplete ? before : untilDay(before, through)
    return { ...kept, days: joinDays(kept.days, traded.get(hash) ?? []) }
  })
  const saved = await document.replace(
    store,
    { calculation: CALCULATION, through: next.through, versions },
    etag
  )
  return saved !== null && next.isBehind
}

/**
 * The midnight from which on the odds were trusted at all. The trust in the nightly odds
 * is young, and a version that needs it bought nothing before: those weeks would count
 * as quiet ones. Null while there is no such night.
 */
const firstTrusted = ({ nights }: TrustState): number | null =>
  nights.find(({ trust }) => trust.some(({ share }) => share !== 0))?.ts ?? null

function untilDay(
  { hash, from, days }: VersionRecord,
  ts: number
): VersionRecord {
  const day = newYorkDay(ts)
  const older = days.filter((one) => one.day < day)
  return { hash, from: older.length > 0 ? from : ts, days: older }
}

/** Everything that closed together, first to close first. */
function byClose(bars: readonly MarketBars[]): Iterable<MarketBars[]> {
  const events = new Map<number, MarketBars[]>()
  for (const one of bars) {
    const event = events.get(one.closeTs)
    if (event) event.push(one)
    else events.set(one.closeTs, [one])
  }
  return events.values()
}
