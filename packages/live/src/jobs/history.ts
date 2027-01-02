/**
 * Builds the data that backtests run on: finished markets, minute by minute, from
 * Kalshi's public API into private storage. One dataset for the up-or-down
 * contracts of every coin that is followed, and one for Bitcoin's hourly levels.
 *
 * One shard per dataset and UTC day, saved once the day is over and its results
 * are in. A day is never changed afterwards, so a browser can keep its shard for
 * good. Events without a result are left out, and their number is saved with the
 * day. A day for which nothing at all came back is asked for again until the next
 * one is due. Such a day, and one on which the price of the contracts is not made, gets
 * a line of its own in the list of saved days (`EmptyDay`). The newest four weeks are
 * locked: a rule may look at them once, after its owner has committed to it.
 *
 * With the day goes the scheduled news that touches it, as the bots' calendar had it
 * (`news-days.ts`), unless nobody kept that for the whole day.
 *
 * Three things a day can get later. They stand beside everything else in it.
 * - The odds of the nightly numbers, when its coin had no night for it yet
 *   (`nightly-days.ts`). The trust in them begins with these days.
 * - For the hourly levels the strike of the 15-minute window that closes with each hour,
 *   when that window was not saved yet (`window-strikes.ts`).
 * - The scheduled news, when the calendar of the day became known only after it was saved.
 *
 * "jobs/history.json" remembers how far each dataset has come.
 */
import type { DatasetInfo } from "@ktrader/core"
import type { DatasetManifest, DocumentStore, EmptyDay } from "@ktrader/db"
import {
  jsonDocument,
  listDatasets,
  loadDataset,
  publishDataset,
  saveShard,
  updateDocument,
} from "@ktrader/db"
import { isMoment, isText, orMissing, recordOf, shape } from "@ktrader/db/check"
import {
  BITCOIN,
  BITCOIN_15M,
  coinOfTicker,
  UPDOWN_SERIES,
} from "@ktrader/kalshi/coins"
import type { Coin, UpDownSeries } from "@ktrader/kalshi/coins"

import type { BarsLoader, PastSeries } from "../bars"
import {
  countBetween,
  eventsIn,
  goOnFrom,
  isClosedDay,
  RESULT_WAIT_MS,
  startFor,
} from "../bars"
import { listNewsDays, readKnownEvents } from "../news-days"
import { readNightsState } from "../nights"
import { beginNightlyTrust } from "../trust"
import { KALSHI_LEASE, takeTurns, TurnLost } from "./lease"
import type { Turns } from "./lease"
import { sentenceOf } from "./learn"
import { addNightlyOdds } from "./nightly-days"
import type { JobReport, JobTools } from "./report"
import { abortAt, problemOf, reportOf } from "./report"
import { datasetOf, forgetParts } from "./saved-bars"
import { type ChangedDays, dayOfClose, savedDays } from "./saved-days"
import { sealedFrom } from "./seal"
import { addWindowStrikes, withStrikesOfDay } from "./window-strikes"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEK = 7 * DAY
/**
 * A second day only starts with this much time left. That is enough for a part of it at
 * least, and the next run goes on after the last part (`saved-bars.ts`).
 */
const LONGEST_STEP_MS = 120 * SECOND
const END_MARGIN_MS = 15 * SECOND
/** Publishing a dataset, and beginning the trust from its days, is not started with less time than this. */
const PUBLISH_MARGIN_MS = 60 * SECOND
const LEASE_MARGIN_MS = 30 * SECOND
const LOCKED_WEEKS = 4
/**
 * How long after its end a day without a single market is asked for again. By then
 * the next day is due, so an outage at Kalshi never holds up the days after it.
 */
export const EMPTY_WAIT_MS = RESULT_WAIT_MS + DAY

export interface DatasetPlan extends Pick<
  DatasetInfo,
  "id" | "title" | "kind" | "source"
> {
  series: PastSeries
  /**
   * Whether a day in Kalshi's archive can be read in one run. There every contract
   * costs a request of its own: four and a half minutes for the windows of a day,
   * more than half an hour for its hourly contracts.
   */
  readsArchive: boolean
  /** For hourly levels: the id of the dataset with the 15-minute windows of the same coin. It comes before this one in `DATASETS`. */
  windows?: string
}

const sourceOf = (coin: string): string =>
  `Kalshi's minute candles: the best bid and ask at the end of every minute, and the highest and lowest trade. ${coin} is Kalshi's chart of the official index.`

/** The dataset of one series of up-or-down contracts. Its id never changes: runs and saved days are filed under it. */
const upDownPlan = ({
  series,
  coin,
  minutes,
  dataset,
}: UpDownSeries): DatasetPlan => ({
  id: dataset,
  title: `${coin.name}, ${minutes} minutes`,
  kind: "updown",
  series,
  readsArchive: true,
  source: sourceOf(coin.name),
})

/** Bitcoin's two first, then one for every other series of up-or-down contracts. */
export const DATASETS: readonly DatasetPlan[] = [
  upDownPlan(BITCOIN_15M),
  {
    id: datasetOf("KXBTCD"),
    title: "Bitcoin, hourly levels",
    kind: "above",
    series: "KXBTCD",
    readsArchive: false,
    windows: BITCOIN_15M.dataset,
    source: sourceOf(BITCOIN.name),
  },
  ...UPDOWN_SERIES.filter((one) => one !== BITCOIN_15M).map(upDownPlan),
]

/** "jobs/history.json" */
export interface HistoryState {
  /** By dataset: every UTC day that ended by then is in, or had nothing to keep. */
  through: Record<string, number>
  /** By dataset: where the locked weeks began when it was last published. */
  lockedFrom: Record<string, number>
  /** By dataset: every saved day that ended by then has the odds of the nightly numbers, or can never get them. */
  nightly?: Record<string, number>
  /** The same for the strikes of the 15-minute windows, by dataset of hourly levels. */
  strikes?: Record<string, number>
  /** `NewsDaysListed.version` of the finished days when the saved days last got their news from them. */
  news?: string
}

const isState = shape<HistoryState>({
  through: recordOf(isMoment),
  lockedFrom: recordOf(isMoment),
  nightly: orMissing(recordOf(isMoment)),
  strikes: orMissing(recordOf(isMoment)),
  news: orMissing(isText),
})
const document = jsonDocument<HistoryState>("jobs/history.json", (saved) =>
  isState(saved) ? saved : null
)

export const readHistoryState = async (
  store: DocumentStore
): Promise<HistoryState> =>
  (await document.load(store)).value ?? { through: {}, lockedFrom: {} }

function coinOfPlan({ id, series }: DatasetPlan): Coin {
  const coin = coinOfTicker(series)
  if (!coin) throw new Error(`The dataset ${id} is about no coin.`)
  return coin
}

const dayStart = (ts: number): number => Math.floor(ts / DAY) * DAY

/** Monday, midnight UTC. 1 January 1970 was a Thursday. */
const weekStart = (ts: number): number =>
  Math.floor((ts - 4 * DAY) / WEEK) * WEEK + 4 * DAY

/** Markets that close after this are locked: the newest four weeks, counted from the start of this week. */
export const lockedFromAt = (now: number): number =>
  weekStart(now) - LOCKED_WEEKS * WEEK

/**
 * The end of the last day that can be saved now. The sealed weeks stay out of
 * every dataset, locked or not, until they are opened. After that the
 * job catches up with them like with any other day.
 */
export const newestDay = ({ series }: DatasetPlan, now: number): number =>
  Math.min(newestFullDay(now), sealedFrom(series, now, "job"))

/**
 * Whether a dataset has days to come. One that has not begun does, wherever it begins. The
 * trust in the nightly numbers begins only from one that has none: learning would have to
 * read those days from Kalshi once more.
 */
export const isDatasetBehind = (
  { through }: HistoryState,
  plan: DatasetPlan,
  now: number
): boolean => (through[plan.id] ?? 0) < newestDay(plan, now)

/** The end of the last day whose results are in, for whoever saves whole days. */
export const newestFullDay = (now: number): number =>
  dayStart(now - RESULT_WAIT_MS)

/** Where a dataset goes on that has every day until `through`. A new one begins with the first whole day: nothing older is read, as for learning. */
async function nextStart(
  { series, readsArchive }: DatasetPlan,
  through: number | undefined,
  load: BarsLoader,
  now: number,
  signal: AbortSignal
): Promise<number> {
  const from = readsArchive
    ? (through ?? startFor(series, now))
    : await goOnFrom(load, series, through ?? null, now, signal)
  return Math.ceil(from / DAY) * DAY
}

export interface HistoryRequest extends JobTools {
  /** Finished markets. Keep one: it remembers the charts it has read. */
  load: BarsLoader
}

export interface HistoryDid {
  /** `waiting`: all that is left is a day that nothing came back for yet. */
  state: "up_to_date" | "waiting" | "behind" | "busy" | "no_file_storage"
  /** Days added, by dataset. */
  days: Record<string, number>
  markets: number
  /** Events that are missing from those days, because Kalshi still had no result for them. */
  unsettled: number
  /** Markets in those days that were settled at a value between yes and no. A backtest counts what they paid. */
  between: number
  /** Datasets whose locked weeks moved on. */
  relocked: string[]
  /** Saved days that got the odds of the nightly numbers, by dataset. */
  nightly: Record<string, number>
  /** Saved days that got the strikes of the 15-minute windows, by dataset. */
  strikes: Record<string, number>
  /** Saved days that got their scheduled news after they were saved, by dataset. */
  news: Record<string, number>
  /** Datasets that could not be read in this run. `earlier-datasets.ts` leaves them alone. */
  unread: string[]
  /**
   * What went wrong. A dataset that could not be read waits for the next run, and
   * the others go on without it: the sentence then names the dataset.
   */
  problem: string | null
}

export async function runHistory(
  request: HistoryRequest
): Promise<JobReport<HistoryDid>> {
  const { store, clock, load } = request
  const startedTs = clock.now()
  const end = request.deadline - END_MARGIN_MS
  const did: HistoryDid = {
    state: "up_to_date",
    days: {},
    markets: 0,
    unsettled: 0,
    between: 0,
    relocked: [],
    nightly: {},
    strikes: {},
    news: {},
    unread: [],
    problem: null,
  }
  const done = (left: string | null = null) =>
    reportOf("history", request, startedTs, {
      did,
      left,
      failed:
        did.problem !== null && Object.keys(did.days).length === 0
          ? `Nothing was added to the datasets. ${did.problem}`
          : null,
    })
  if (store.kind === "memory") {
    did.state = "no_file_storage"
    return done("The datasets need file storage. Nothing was read.")
  }

  const lockedFrom = lockedFromAt(startedTs)
  const { signal, cancel } = abortAt(clock, end, request.signal)
  let turns: Turns | null = null
  /** Datasets whose series could not be read from Kalshi in this run, each with what went wrong. */
  const failed = new Map<string, string>()
  let hasWorked = false
  /**
   * Reads from Kalshi for one dataset. What goes wrong there is that dataset's
   * alone: null, and the dataset waits for the next run. Out of time is nobody's
   * fault, and a store that fails is everybody's: both end the run.
   */
  const reading = async <T>(
    plan: DatasetPlan,
    read: () => Promise<T>
  ): Promise<{ value: T } | null> => {
    try {
      return { value: await read() }
    } catch (error) {
      if (signal.aborted || error instanceof TurnLost) throw error
      failed.set(plan.id, sentenceOf(error))
      return null
    }
  }
  try {
    let state = await readHistoryState(store)
    const through = (plan: DatasetPlan): number => state.through[plan.id] ?? 0
    const isBehind = (plan: DatasetPlan): boolean =>
      isDatasetBehind(state, plan, clock.now())
    const isStale = (plan: DatasetPlan): boolean =>
      state.lockedFrom[plan.id] !== undefined &&
      state.lockedFrom[plan.id] !== lockedFrom
    const { nights } = await readNightsState(store)
    /**
     * Until when the saved days of a dataset can get the odds of the nightly numbers: a
     * coin's index is there up to its newest night. A dataset that has not begun has no days.
     */
    const nightlyUntil = (plan: DatasetPlan): number =>
      state.lockedFrom[plan.id] === undefined
        ? 0
        : Math.min(through(plan), nights[coinOfPlan(plan).id] ?? 0)
    const lacksNightly = (plan: DatasetPlan): boolean =>
      (state.nightly?.[plan.id] ?? 0) < nightlyUntil(plan)
    /** Until when both days are saved, that of the levels and that of their windows. */
    const strikesUntil = ({ id, windows }: DatasetPlan): number =>
      windows === undefined || state.lockedFrom[id] === undefined
        ? 0
        : Math.min(state.through[id] ?? 0, state.through[windows] ?? 0)
    const lacksStrikes = (plan: DatasetPlan): boolean =>
      (state.strikes?.[plan.id] ?? 0) < strikesUntil(plan)
    const hasWork = (plan: DatasetPlan): boolean =>
      isBehind(plan) ||
      isStale(plan) ||
      lacksNightly(plan) ||
      lacksStrikes(plan)
    // Listed before any day is saved: a calendar that changes after this is seen by the next run.
    const newsDays = await listNewsDays(store, dayStart(startedTs) / DAY)
    const lacksNews = (): boolean => (state.news ?? "") !== newsDays.version
    if (!DATASETS.some(hasWork) && !lacksNews()) return done()

    const held = await takeTurns({
      store,
      job: KALSHI_LEASE,
      name: "history",
      clock,
      until: end + LEASE_MARGIN_MS,
      signal,
    })
    turns = held
    if (!held) {
      did.state = "busy"
      return done(
        "Another job is reading Kalshi's past right now. The next run tries again."
      )
    }
    // Whoever had the lease until now may have been another run of this job.
    state = await readHistoryState(store)
    for (const plan of DATASETS) {
      const start = await reading(plan, () =>
        nextStart(plan, state.through[plan.id], load, startedTs, signal)
      )
      if (start) state.through[plan.id] = start.value
    }

    const remember = async (plan: DatasetPlan, dayEnd: number) => {
      await updateDocument(store, document, (saved) => {
        const before = saved ?? { through: {}, lockedFrom: {} }
        const reached = Math.max(dayEnd, before.through[plan.id] ?? 0)
        return {
          ...before,
          through: { ...before.through, [plan.id]: reached },
          lockedFrom: { ...before.lockedFrom, [plan.id]: lockedFrom },
        }
      })
      state.through[plan.id] = dayEnd
      state.lockedFrom[plan.id] = lockedFrom
    }
    const publish = (
      plan: DatasetPlan,
      shards: DatasetManifest["shards"],
      emptyDays: readonly EmptyDay[]
    ) =>
      publishDataset(
        store,
        {
          id: plan.id,
          title: plan.title,
          kind: plan.kind,
          stepMs: MINUTE,
          lockedFrom,
          source: plan.source,
        },
        shards,
        emptyDays
      )

    /** What is saved of a dataset beside this day. A day that was saved before a crash is replaced, not added twice. */
    const besides = async (plan: DatasetPlan, from: number, dayEnd: number) => {
      const saved = await loadDataset(store, plan.id)
      const isOther = ({ to }: { to: number }) => to <= from || to > dayEnd
      return {
        shards: (saved?.shards ?? []).filter(isOther),
        emptyDays: (saved?.emptyDays ?? []).filter(isOther),
      }
    }
    /**
     * Writes a day down as one without markets. Whoever reads the saved days tells it by
     * this line from a day that was lost (`readCandidateSeriesDay`). Before the first day
     * with markets there is no dataset yet, so nothing is missing from it.
     */
    const addEmptyDay = async (plan: DatasetPlan, day: EmptyDay) => {
      const { shards, emptyDays } = await besides(plan, day.from, day.to)
      if (shards.length > 0) await publish(plan, shards, [...emptyDays, day])
    }

    /** The saved windows that close with the hours of a dataset of levels. */
    const windowsFor = async ({ windows }: DatasetPlan) =>
      windows === undefined ? null : loadDataset(store, windows)

    let hasRead = false
    for (const plan of DATASETS) {
      while (!failed.has(plan.id) && isBehind(plan)) {
        const isShort = hasRead && end - clock.now() < LONGEST_STEP_MS
        if (signal.aborted || isShort) {
          did.state = "behind"
          break
        }
        hasRead = true
        const from = through(plan)
        const dayEnd = from + DAY
        const unsettled = new Set<number>()
        const day = { series: plan.series, from: from + MINUTE, to: dayEnd }
        // A weekend or a holiday of a price that has them: nothing is waited for, and nothing is missing.
        if (isClosedDay(plan.series, dayEnd)) {
          await addEmptyDay(plan, { from, to: dayEnd, missingEvents: 0 })
          await remember(plan, dayEnd)
          continue
        }
        const read = await reading(plan, () =>
          load(
            day,
            signal,
            (closeTs) => unsettled.add(closeTs),
            () => held.next()
          )
        )
        if (!read) break
        hasWorked = true
        const bars = read.value
        if (bars.length === 0 && clock.now() < dayEnd + EMPTY_WAIT_MS) {
          if (did.state === "up_to_date") did.state = "waiting"
          break
        }
        const missingEvents = bars.length > 0 ? unsettled.size : eventsIn(day)
        if (bars.length > 0) {
          const { shards, emptyDays } = await besides(plan, from, dayEnd)
          const windows = await windowsFor(plan)
          const shard = await saveShard(
            store,
            plan.id,
            await withStrikesOfDay(store, bars, windows, dayEnd)
          )
          const events = await readKnownEvents(store, dayOfClose(dayEnd))
          await publish(
            plan,
            [...shards, { ...shard, missingEvents, ...(events && { events }) }],
            emptyDays
          )
          did.markets += bars.length
          did.between += countBetween(bars)
        } else await addEmptyDay(plan, { from, to: dayEnd, missingEvents })
        await remember(plan, dayEnd)
        await forgetParts(store, plan.id, dayEnd)
        did.days[plan.id] = (did.days[plan.id] ?? 0) + 1
        did.unsettled += missingEvents
      }
      if (isStale(plan) && !signal.aborted) {
        const saved = await loadDataset(store, plan.id)
        if (saved && saved.shards.length > 0)
          await publish(plan, saved.shards, saved.emptyDays ?? [])
        await remember(plan, through(plan))
        did.relocked.push(plan.id)
      }
    }

    const isOver = (): boolean =>
      signal.aborted || end - clock.now() < PUBLISH_MARGIN_MS
    /** Gives saved days what they did not have when they were saved, and remembers how far that went. */
    const addLater = async (
      plan: DatasetPlan,
      what: "nightly" | "strikes",
      until: number,
      add: (saved: DatasetManifest, from: number) => Promise<ChangedDays>,
      whenAllHaveIt?: (saved: DatasetManifest) => Promise<void>
    ): Promise<void> => {
      let saved = await loadDataset(store, plan.id)
      let reached = until
      if (saved) {
        const days = await add(saved, state[what]?.[plan.id] ?? 0)
        reached = days.through
        if (days.added > 0) {
          saved = await publish(plan, days.shards, saved.emptyDays ?? [])
          did[what][plan.id] = days.added
        }
        if (reached === until) await whenAllHaveIt?.(saved)
      }
      await updateDocument(store, document, (before) => ({
        ...(before ?? { through: {}, lockedFrom: {} }),
        [what]: { ...before?.[what], [plan.id]: reached },
      }))
      if (reached < until) did.state = "behind"
    }
    for (const plan of DATASETS.filter(lacksNightly)) {
      if (isOver()) {
        did.state = "behind"
        break
      }
      const until = nightlyUntil(plan)
      await addLater(
        plan,
        "nightly",
        until,
        (saved, from) =>
          addNightlyOdds(store, coinOfPlan(plan), saved, from, until, isOver),
        async (saved) => {
          if (!isBehind(plan))
            await beginNightlyTrust(
              store,
              plan.series,
              savedDays(store, saved),
              clock.now()
            )
        }
      )
    }
    for (const plan of DATASETS.filter(lacksStrikes)) {
      if (isOver()) {
        did.state = "behind"
        break
      }
      const windows = await windowsFor(plan)
      const until = strikesUntil(plan)
      await addLater(plan, "strikes", until, (saved, from) =>
        addWindowStrikes(store, saved, windows, from, until, isOver)
      )
    }
    if (lacksNews()) {
      for (const plan of DATASETS) {
        if (isOver()) break
        const saved = await loadDataset(store, plan.id)
        let added = 0
        const shards: DatasetManifest["shards"] = []
        for (const shard of saved?.shards ?? []) {
          const place = dayOfClose(shard.to)
          const events =
            shard.events === undefined && newsDays.places.has(place)
              ? await readKnownEvents(store, place)
              : null
          if (events) added++
          shards.push(events ? { ...shard, events } : shard)
        }
        if (!saved || added === 0) continue
        await publish(plan, shards, saved.emptyDays ?? [])
        did.news[plan.id] = added
      }
      if (isOver()) did.state = "behind"
      else
        await updateDocument(store, document, (before) => ({
          ...(before ?? { through: {}, lockedFrom: {} }),
          news: newsDays.version,
        }))
    }
  } catch (error) {
    did.state = "behind"
    if (!signal.aborted && !(error instanceof TurnLost))
      did.problem = sentenceOf(error)
  } finally {
    cancel()
    await turns?.release().catch(() => undefined)
  }
  if (failed.size > 0) {
    did.state = "behind"
    did.unread = [...failed.keys()]
    // What ended the whole run says more than what one dataset lacked.
    did.problem ??= problemOf(failed, hasWorked)
  }
  return done(
    did.state === "behind"
      ? "There are finished days left to add. The next run carries on."
      : did.state === "waiting"
        ? "Nothing came back for the newest finished day yet. The next run asks again."
        : null
  )
}

/** One dataset as the Backtest page lists it. */
export interface DatasetReading {
  manifest: DatasetManifest
  /** The end of the last UTC day the job has looked at. Null when it never ran. */
  through: number | null
}

/** Where a dataset stands in `DATASETS`. One that the job does not build comes after them all. */
const placeOf = (id: string): number => {
  const at = DATASETS.findIndex((plan) => plan.id === id)
  return at < 0 ? DATASETS.length : at
}

/**
 * Every dataset there is, with how far it has come. For the Backtest page, in
 * the order of `DATASETS`: Bitcoin's two first, so the page opens on Bitcoin
 * whatever the other coins are called.
 */
export async function readDatasets(
  store: DocumentStore
): Promise<DatasetReading[]> {
  const [manifests, state] = await Promise.all([
    listDatasets(store),
    readHistoryState(store),
  ])
  return manifests
    .map((manifest) => ({
      manifest,
      through: state.through[manifest.info.id] ?? null,
    }))
    .sort(
      (a, b) =>
        placeOf(a.manifest.info.id) - placeOf(b.manifest.info.id) ||
        (a.manifest.info.id < b.manifest.info.id ? -1 : 1)
    )
}
