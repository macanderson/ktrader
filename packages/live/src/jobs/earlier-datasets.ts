/**
 * Reads the days from before each dataset began, so that a backtest can go back as far as
 * the series does: one day at a time, the newest first. The history job has its time left
 * for this in nearly every run.
 *
 * All of these days are in Kalshi's archive, where every market costs a request of its own.
 * So nothing is read here that somebody else is going to read: a series that learning goes
 * back through (`earlier-days.ts`) is left to it, and only the days behind it that it did
 * not keep are read. What is left are the coins that learning does not go back through, and
 * the hourly levels. The newest missing day of all datasets is next, so the one that
 * reaches back least catches up first.
 *
 * It is as patient as learning's earlier days: it takes the lease only when nobody has it
 * or waits, gives it back after a turn (`TURN_MS`), and leaves it alone for a minute. A day
 * is read in parts that are saved, so a day may take longer than a run.
 *
 * "jobs/earlier-datasets.json" has the day that is next (`FilledDay`). The days that are
 * done are in the datasets themselves.
 */
import type { ModelNight } from "@ktrader/core/pricing/nightly"
import { modelOf } from "@ktrader/core/pricing/volatility-coins"
import type { DocumentStore } from "@ktrader/db"
import { loadDataset, loadEarlierDataset } from "@ktrader/db"
import { coinOfTicker, upDownOf } from "@ktrader/kalshi/coins"
import type { Coin } from "@ktrader/kalshi/coins"

import { isClosedDay } from "../bars"
import type { BarsLoader, PastSeries } from "../bars"
import {
  forgetFilledDay,
  isAtTheStart,
  readEarlierDays,
  readFilledDays,
  rememberFilledDay,
} from "../earlier-days"
import type { EarlierDays } from "../earlier-days"
import { saveIndexDay } from "../index-days"
import type { ReadIndexDay } from "../index-days"
import { EARLIER_SERIES } from "./earlier-days"
import type { EarlierDaysRequest } from "./earlier-days"
import { DATASETS } from "./history"
import type { DatasetPlan, HistoryDid } from "./history"
import {
  beginningOfDataset,
  daysIn,
  isBeforeTheSeries,
  keepEarlierDay,
  type DayKept,
} from "./kept-days"
import { sentenceOf } from "./learn"
import { KALSHI_LEASE, takeLease, TURN_MS } from "./lease"
import type { Lease } from "./lease"
import { missingDays, nightsFrom } from "./nights"
import type { JobReport, JobTools } from "./report"
import { abortAt, problemOf, sleep } from "./report"
import { datasetOf, forgetParts, withSavedBars } from "./saved-bars"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const DAY = 24 * 60 * MINUTE
/** Nothing is asked for with less time than this: the longest part of a day is two hours of price levels, about five minutes in the archive. */
const LONGEST_PART_MS = 360 * SECOND
const END_MARGIN_MS = 15 * SECOND
const LEASE_MARGIN_MS = 30 * SECOND
/** Between two turns nobody has the lease for this long: learning asks for it once a minute. */
const PAUSE_MS = MINUTE
/** How often to look whether the lease is free. */
const LOOK_AGAIN_MS = 10 * SECOND
/** Runs in which a day may fail, as for learning's earlier days: six hours of them. Then it is tried without the source of the index that fails, without nightly odds when there is no index at all, and kept as a day that could not be read when that does not help. */
const PATIENCE = 24

/** The folder of a series' parts. The history job removes the parts of older days from its own. */
const partsOf = (series: PastSeries): string => `earlier-${datasetOf(series)}`

export interface EarlierDatasetsRequest
  extends JobTools, Pick<EarlierDaysRequest, "openIndex" | "openBars"> {
  datasets?: readonly DatasetPlan[]
}

export interface EarlierDatasetsDid extends HistoryDid {
  /** Days from before the dataset began that were added, by dataset. */
  earlier: Record<string, number>
}

interface Next {
  plan: DatasetPlan
  dayEnd: number
}

/** The run has no time for another part. The next one goes on. */
class OutOfTime extends Error {}

/** Whether learning is still to read this day of a series, and keeps it then. */
function isLeftToLearning(
  { series }: DatasetPlan,
  dayEnd: number,
  reached: Readonly<Record<string, EarlierDays>>
): boolean {
  if (!EARLIER_SERIES.some((one) => one.series === series)) return false
  const learned = reached[series]
  return !learned || (!isAtTheStart(learned) && dayEnd <= learned.from)
}

/** The newest day before a dataset that is not in it yet. Null when there is none, or when it is not for this job. */
async function nextDayOf(
  store: DocumentStore,
  plan: DatasetPlan,
  reached: Readonly<Record<string, EarlierDays>>
): Promise<number | null> {
  const own = await loadDataset(store, plan.id)
  if (!own) return null
  const days = daysIn(await loadEarlierDataset(store, plan.id))
  const before: DayKept[] = []
  let dayEnd = beginningOfDataset(own)
  for (let day = days.get(dayEnd); day; day = days.get(dayEnd)) {
    before.push(day)
    if (isBeforeTheSeries(before)) return null
    dayEnd -= DAY
  }
  if (isLeftToLearning(plan, dayEnd, reached)) return null
  return (await hasWindows(store, plan, dayEnd)) ? dayEnd : null
}

/** Price levels get the strikes of the 15-minute windows when they are saved and never after that, so the windows of the day come first. */
async function hasWindows(
  store: DocumentStore,
  { windows }: DatasetPlan,
  dayEnd: number
): Promise<boolean> {
  if (windows === undefined) return true
  const [own, earlier] = await Promise.all([
    loadDataset(store, windows),
    loadEarlierDataset(store, windows),
  ])
  if (!own) return false
  const days = daysIn(earlier)
  if (dayEnd > beginningOfDataset(own) || days.has(dayEnd)) return true
  // Before the first window there is nothing to wait for. A day that is missing between two others is still to come.
  const newestFirst = [...days].sort(([a], [b]) => b - a)
  const oldest = newestFirst.at(-1)?.[0] ?? Infinity
  return dayEnd < oldest && isBeforeTheSeries(newestFirst.map(([, day]) => day))
}

/** Goes on with the earlier days in the time that is left, and adds that to the report of the history job. */
export async function fillEarlierDatasets(
  request: EarlierDatasetsRequest,
  report: JobReport<HistoryDid>
): Promise<JobReport<EarlierDatasetsDid>> {
  const { store, clock, openIndex, openBars, datasets = DATASETS } = request
  const end = request.deadline - END_MARGIN_MS
  const earlier: Record<string, number> = {}
  // What the bots learn from comes first: the newest days, and whoever has the lease now.
  // A dataset that Kalshi refuses holds up its own earlier days and no others.
  const { state, unread } = report.did
  const isLate = state === "behind" && unread.length === 0
  if (store.kind === "memory" || isLate || state === "busy")
    return { ...report, did: { ...report.did, earlier } }

  const { signal, cancel } = abortAt(clock, end, request.signal)
  const failed = new Map<string, string>()
  const hasTime = (): boolean =>
    !signal.aborted && end - clock.now() >= LONGEST_PART_MS

  let lease: Lease | null = null
  let began = 0
  /** Call it before everything that is read from Kalshi and saved by itself. Throws `OutOfTime`. */
  const takeTurn = async (): Promise<void> => {
    if (!hasTime()) throw new OutOfTime()
    if (lease && clock.now() - began < TURN_MS) return
    if (lease) {
      await lease.release()
      lease = null
      await sleep(clock, PAUSE_MS)
    }
    while (hasTime()) {
      const now = clock.now()
      lease = await takeLease(store, KALSHI_LEASE, now, end + LEASE_MARGIN_MS)
      if (lease) {
        began = now
        return
      }
      await sleep(clock, LOOK_AGAIN_MS)
    }
    throw new OutOfTime()
  }

  let nights: readonly ModelNight[] = []
  const load: BarsLoader = withSavedBars(
    () => store,
    openBars(() => Promise.resolve(nights)),
    () => clock.now(),
    partsOf
  )
  const readers = new Map<Coin, ReadIndexDay>()
  const readerOf = (coin: Coin): ReadIndexDay => {
    const reader = readers.get(coin) ?? openIndex(coin)
    readers.set(coin, reader)
    return reader
  }

  /** The newest day of all datasets, the levels last on the same day. Null when nothing is left for this run. */
  const findNext = async (): Promise<Next | null> => {
    const reached = await readEarlierDays(store)
    const open: Next[] = []
    for (const plan of datasets) {
      if (failed.has(plan.id) || unread.includes(plan.id)) continue
      const dayEnd = await nextDayOf(store, plan, reached)
      if (dayEnd !== null) open.push({ plan, dayEnd })
      else await forgetFilledDay(store, plan.id)
    }
    const isLevels = ({ plan }: Next): number =>
      upDownOf(plan.series) === null ? 1 : 0
    return (
      open.toSorted(
        (a, b) => b.dayEnd - a.dayEnd || isLevels(a) - isLevels(b)
      )[0] ?? null
    )
  }

  /** The nights that the odds of a day go by, learned from the days of the index before it. */
  const nightsOfDay = async (
    coin: Coin,
    from: number,
    isPatient: boolean
  ): Promise<ModelNight[]> => {
    if (modelOf(coin.id) === null) return []
    // The first window opens in the night before.
    const first = from - DAY
    for (const to of await missingDays(store, coin, first, from)) {
      await takeTurn()
      const day = await readerOf(coin)(to, clock.now(), isPatient)
      if (!day) throw new Error(`${coin.name}'s index is not there yet.`)
      await saveIndexDay(store, coin.id, day)
    }
    return nightsFrom(store, coin, first, from)
  }

  const goThrough = async ({ plan, dayEnd }: Next): Promise<void> => {
    const { id, series } = plan
    const coin = coinOfTicker(series)
    if (!coin) throw new Error(`The dataset ${id} is about no coin.`)
    const saved = (await readFilledDays(store))[id]
    const failures = saved?.to === dayEnd ? saved.failures : 0
    const isPatient = failures < PATIENCE
    const remember = (count: number): Promise<void> =>
      rememberFilledDay(store, id, {
        coin: coin.id,
        to: dayEnd,
        failures: count,
      })
    const keep = async (
      bars: Awaited<ReturnType<BarsLoader>> | null
    ): Promise<void> => {
      if (await keepEarlierDay(store, id, dayEnd, bars))
        earlier[id] = (earlier[id] ?? 0) + 1
      else failed.set(id, "The dataset has changed. The next run goes on.")
      await forgetParts(store, partsOf(series), dayEnd)
    }
    // From now on the nights job keeps the days of the index that this rests on.
    await remember(failures)
    if (isClosedDay(series, dayEnd)) return keep([])
    try {
      const from = dayEnd - DAY
      try {
        nights = await nightsOfDay(coin, from, isPatient)
      } catch (error) {
        // The index can begin after the contracts: then no night has ever been known for them.
        if (isPatient || signal.aborted || error instanceof OutOfTime)
          throw error
        nights = []
      }
      const day = { series, from: from + MINUTE, to: dayEnd }
      const numbers = nights.length > 0 ? ("nightly" as const) : undefined
      await keep(await load({ ...day, numbers }, signal, undefined, takeTurn))
    } catch (error) {
      if (signal.aborted || error instanceof OutOfTime) throw error
      failed.set(id, sentenceOf(error))
      if (isPatient) await remember(failures + 1)
      else await keep(null)
    }
  }

  let isLeft = true
  let problem: string | null = null
  try {
    for (;;) {
      const next = await findNext()
      isLeft = next !== null
      if (!next || !hasTime()) break
      await goThrough(next)
    }
  } catch (error) {
    if (!signal.aborted && !(error instanceof OutOfTime))
      problem = sentenceOf(error)
  } finally {
    cancel()
    await (lease as Lease | null)?.release().catch(() => undefined)
  }
  problem ??= problemOf(failed, Object.keys(earlier).length > 0)
  return {
    ...report,
    tookMs: clock.now() - report.startedTs,
    did: { ...report.did, problem: report.did.problem ?? problem, earlier },
    left:
      report.left ??
      (isLeft || failed.size > 0
        ? "There are earlier days left to add to the datasets. The next run carries on."
        : null),
  }
}
