/**
 * Follows the strategy versions of the catalog on Kalshi's real prices, day by day,
 * so that the Strategies page can say what each one would have made. Every version
 * trades one contract at a time, as the bot would, whether or not a bot trades it.
 *
 * The prices here are one a minute. A version whose rule they cannot answer is not
 * followed: the replay would trade it on another signal than the bot's.
 *
 * All it knows follows from the past. If its document is lost or damaged, it reads
 * the last weeks again. A version that is new in the catalog gets those weeks too, and
 * the others keep what was counted before them.
 *
 * Versions whose rule goes by the nightly numbers have a document of their own, because
 * the trust in those odds is another one. So neither side ever waits for the other.
 */
import type { MarketBars, RuleMarket } from "@ktrader/core"
import { newYorkDay, newYorkDayStart } from "@ktrader/core"
import { trustOn } from "@ktrader/core/learning/trust"
import { type Numbers, numbersOf } from "@ktrader/core/pricing/nightly"
import { modelOf } from "@ktrader/core/pricing/volatility-coins"
import { isLadder } from "@ktrader/core/rules/ladder"
import { savedDaysProblem } from "@ktrader/core/sim/backtest"
import { withWindowStrikes } from "@ktrader/core/sim/ladder-hour"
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
import { tenantFolder } from "@ktrader/db/tenant-documents"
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
import { BITCOIN_15M, coinOfTicker, UPDOWN_SERIES } from "@ktrader/kalshi/coins"

import {
  type BarsLoader,
  goOnFrom,
  type NextBars,
  nextBars,
  type PastSeries,
  RESULT_WAIT_MS,
  stepOf,
} from "./bars"
import { dayOfClose } from "./jobs/saved-days"
import { type Caller, sealedAfter } from "./jobs/seal"
import { type QuietTimes, readQuietTimes } from "./news-days"
import { readTrust, type TrustState } from "./trust"

/** Raise this when the same prices would lead to other results than before. */
export const CALCULATION = 1

const SERIES: Record<RuleMarket, readonly PastSeries[]> = {
  updown: UPDOWN_SERIES.map(({ series }) => series),
  above: ["KXBTCD"],
  // The levels of an hour together: `rules/ladder.ts` in the core.
  ladder: ["KXBTCD"],
  // Nobody loads the past of ranges.
  range: [],
}

/**
 * The series that a rule for this kind of market is tested and followed on, each by itself:
 * a rule for up-or-down contracts on those of every coin, Bitcoin's first.
 */
export const seriesOfMarket = (market: RuleMarket): readonly PastSeries[] =>
  SERIES[market]

export type FollowedVersion = Pick<CatalogVersion, "hash" | "rule">

/** Whether one price a minute can answer a rule. */
const isAnswerable = ({ rule }: FollowedVersion): boolean =>
  savedDaysProblem(rule) === null

/** Versions of the catalog that are not followed. A document that was saved before can hold them. */
const UNANSWERED: ReadonlySet<string> = new Set(
  STRATEGY_VERSIONS.filter((one) => !isAnswerable(one)).map(({ hash }) => hash)
)

/**
 * Whether the days of a version are followed on a series: the one answer, for the job that does it
 * and for the pages. When it is false, no time and no later run brings a test there. True says
 * nothing about a test that is there already.
 */
export const isVersionFollowed = (
  version: FollowedVersion,
  series: string
): boolean =>
  isAnswerable(version) &&
  seriesOfMarket(version.rule.market).includes(series) &&
  // A coin without numbers of its own never gets a night (`NIGHTLY_COINS` in jobs/nights.ts).
  (numbersOf(version.rule) === undefined ||
    modelOf(coinOfTicker(series)?.id ?? "") !== null)

/**
 * Why no test of the last weeks ever comes for a version, in words for its owner: nothing follows
 * it on any series. Null when it is followed somewhere, also while that test is still to come.
 */
export const neverFollowedProblem = (
  version: FollowedVersion
): string | null =>
  seriesOfMarket(version.rule.market).some((series) =>
    isVersionFollowed(version, series)
  )
    ? null
    : (savedDaysProblem(version.rule) ??
      "Nobody saves the days of this kind of contract.")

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

/** What `tallyDays` makes of a day. Three documents hold such days. */
export const isDayTally = shape<DayTally>({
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

const isSaved = shape<Saved>({
  calculation: isCount,
  through: isMoment,
  versions: listOf(
    shape<VersionRecord>({
      hash: isId,
      from: isMoment,
      days: listOf(isDayTally),
    })
  ),
})

/** Where the results on one series are kept, for the versions whose rule goes by these numbers. */
export const documentOf = (
  viewer: Viewer,
  series: PastSeries,
  numbers?: Numbers
): JsonDocument<Saved> => {
  const folder = `${tenantFolder("strategies", viewer)}${numbers === "nightly" ? "nightly/" : ""}`
  return jsonDocument(`${folder}${series}.json`, (saved) =>
    isSaved(saved) && saved.calculation === CALCULATION ? saved : null
  )
}

/**
 * A version without the days that hold sealed markets. A day here is one of New York, so
 * the one in which the seal begins goes too.
 */
function beforeSeal(version: VersionRecord, sealed: number): VersionRecord {
  const first = newYorkDay(sealed)
  return {
    ...version,
    from: Math.min(version.from, newYorkDayStart(sealed)),
    days: version.days.filter(({ day }) => day < first),
  }
}

/**
 * What is known by now about the versions whose rule goes by these numbers. Null when
 * that is nothing. A version that is new in the catalog is not in it yet.
 *
 * @param caller An agent gets the days before the sealed weeks alone (`jobs/seal.ts`).
 */
export async function readStrategies(
  store: DocumentStore,
  viewer: Viewer,
  series: PastSeries,
  caller: Caller,
  numbers?: Numbers
): Promise<StrategiesRecord | null> {
  const { value } = await documentOf(viewer, series, numbers).load(store)
  if (!value) return null
  const { through } = value
  const versions = value.versions.filter(({ hash }) => !UNANSWERED.has(hash))
  const sealed = sealedAfter(series, caller)
  return through <= sealed
    ? { through, versions }
    : {
        through: newYorkDayStart(sealed),
        versions: versions.map((one) => beforeSeal(one, sealed)),
      }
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
    (one) => isVersionFollowed(one, series) && numbersOf(one.rule) === numbers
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
    await goOnFrom(load, series, reached, now, signal, numbers)
  )
  const until = Math.min(now, trust.through)
  const finished = await nextBars(load, series, through, until, signal, numbers)
  const next =
    finished && followed.some(({ rule }) => isLadder(rule))
      ? await withStrikes(finished, stepOf(series), load, now, signal)
      : finished
  if (!next) return false

  const rules = followed.map(({ hash, rule }) => ({ id: hash, rule }))
  /** By UTC day. A day that nobody kept has none, and then no version stays out. */
  const quietTimes = new Map<number, QuietTimes | undefined>()
  const traded = new Map<string, DayTally[]>()
  for (const markets of byClose(next.bars)) {
    const { openTs, closeTs } = markets[0] ?? { openTs: 0, closeTs: 0 }
    const day = dayOfClose(closeTs)
    if (!quietTimes.has(day))
      quietTimes.set(day, (await readQuietTimes(store, day)) ?? undefined)
    const window = playEvent(
      markets,
      rules,
      () => trustOn(trust.nights, openTs),
      quietTimes.get(day)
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
 * The same hours with the strikes that a ladder rule goes by: those of the 15-minute
 * windows that close with them. While the result of such a window is still to come, its
 * hour waits with it, and so does everything after. Null when nothing comes before that.
 *
 * @param step The time from one hour to the next.
 */
async function withStrikes(
  hours: NextBars,
  step: number,
  load: BarsLoader,
  now: number,
  signal?: AbortSignal
): Promise<NextBars | null> {
  const [first, last] = [hours.bars[0], hours.bars.at(-1)]
  if (!first || !last) return hours
  const asked = {
    series: BITCOIN_15M.series,
    from: first.closeTs,
    to: last.closeTs,
  }
  const saved = await load.saved?.(asked)
  const windows =
    saved?.to === asked.to ? saved.bars : await load(asked, signal)
  const bars = withWindowStrikes(hours.bars, windows)
  const waiting = bars.find(
    ({ closeTs, windowStrike }) =>
      windowStrike === undefined && now - closeTs < RESULT_WAIT_MS
  )?.closeTs
  if (waiting === undefined) return { ...hours, bars }
  const before = bars.filter(({ closeTs }) => closeTs < waiting)
  return before.length === 0
    ? null
    : { bars: before, through: waiting - step, isBehind: false }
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
