/**
 * Whether the scheduled jobs do their work: which one is late, and why. For
 * `/api/jobs/health`, which somebody outside Vercel can ask every few minutes.
 *
 * A job is late in two ways. No run of it ended well for too long, or its runs end
 * well and what they are there for falls behind all the same.
 */
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import type { DatasetManifest, DocumentStore, Viewer } from "@ktrader/db"
import { listDatasets } from "@ktrader/db"
import {
  isNearlyFull,
  readJournalState,
  spaceInWords,
} from "@ktrader/db/journal"
import type { JournalSpace } from "@ktrader/db/journal"

import { GAP_SIGNS, gapSignBlindDays, readGapSigns } from "../gap-signs"
import { readScores, readSetScores } from "../scores"
import { ARCHIVE_SERIES } from "./archive"
import { DATASETS, newestDay, newestFullDay } from "./history"
import { NIGHTLY_COINS } from "./nights"
import { loadFreshness } from "./readers"
import type { Freshness } from "./readers"
import type { Missing } from "./report"
import { readResultsState } from "./results"
import { JOBS, readRuns } from "./runs"
import type { JobName, JobRun } from "./runs"
import { gapDaysLeft } from "./watch"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * How long after its last good run a job is late. Some runs may fail before that:
 * the next one makes up for them. Kalshi's weekly maintenance takes two hours, and
 * the minute job is late in it: no odds are written down then.
 */
export const LATE_AFTER_MS: Readonly<Record<JobName, number>> = {
  minute: 10 * MINUTE,
  news: 15 * MINUTE,
  record: 30 * MINUTE,
  history: HOUR,
  pack: 2 * HOUR + 30 * MINUTE,
  nights: 3 * HOUR,
  repair: 3 * HOUR,
  archive: 3 * HOUR,
  scores: 3 * HOUR,
  watch: 3 * HOUR,
}
/** A test is made again with every new day, one a day. So one that is this far behind has missed its turn. */
const SCORES_LATE_MS = 36 * HOUR
/**
 * How long ago a saved day may have ended that a sign of the watch has not taken. Time,
 * and no count of days: the history job saves several days at once after a day without
 * a market and while it catches up, and the oldest of them ended two days before or
 * more. A run that cannot feed a sign fails long before this (`jobs/watch.ts`): this
 * is for what no run notices.
 */
const WATCH_STALE_MS = 4 * DAY
/** A day that gives a sign nothing can be an outage at Kalshi. This many in a row, and the sign reads nothing. */
const WATCH_BLIND_DAYS = 3
/** The journal is copied every quarter of an hour. */
const COPY_LATE_MS = HOUR
/** Learning waits three hours for a result, and reads in steps after that. */
const LEARNING_LATE_MS = 6 * HOUR
/**
 * Results come within minutes, except in Kalshi's weekly maintenance. This has to be
 * well below `RESULT_WAIT_MS`: an event that is given up is no longer on the list, and
 * by then the next one has to be on it for this long, or a stop would go unsaid.
 */
const RESULTS_LATE_MS = 2 * HOUR
/** A day of hourly contracts takes a run of its own, and the bulk readers take turns. */
const DAYS_LATE_MS = 12 * HOUR
/** A night's numbers are there minutes after its midnight, and hold until the next one. */
const NIGHT_LATE_MS = 27 * HOUR

export interface JobHealth extends JobRun {
  lateAfterMs: number
  isLate: boolean
}

/** A day that is in a dataset without all of its events, or not at all. */
export interface IncompleteDay {
  dataset: string
  /** The UTC day, as "2026-11-30". */
  day: string
  missingEvents: number
}

export interface JobsHealth {
  /**
   * False when somebody should look: a job is late, or the database fills up. A day
   * with missing events leaves it as it is: nothing brings them back, and an alarm
   * that never ends would hide the next one.
   */
  ok: boolean
  checkedTs: number
  /** Jobs that are late, by name. */
  late: JobName[]
  /** What is wrong, one sentence each. */
  problems: string[]
  missing: Missing[]
  /** Days of the datasets that lack events, the newest first. Days from before this was counted are not among them. */
  incompleteDays: IncompleteDay[]
  /** Null for a job that has not ended a run yet. */
  jobs: Record<JobName, JobHealth | null>
  journal: { copiedTs: number | null; space: JournalSpace | null } | null
  freshness: Freshness | null
}

export interface HealthRequest {
  store: DocumentStore
  now: number
  /** Whose nightly tests to look at. */
  viewer: Viewer
  /** Whether a database is set up. Without one the journal waits, and that is no fault. */
  hasDatabase: boolean
}

function incompleteDays(
  manifests: readonly DatasetManifest[]
): IncompleteDay[] {
  return manifests
    .flatMap(({ info, shards, emptyDays = [] }) =>
      [...shards, ...emptyDays].map(({ to, missingEvents = 0 }) => ({
        dataset: info.id,
        // A day's last market closes at its last midnight, which already carries the next day's date.
        day: new Date(to - 1).toISOString().slice(0, 10),
        missingEvents,
      }))
    )
    .filter(({ missingEvents }) => missingEvents > 0)
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
}

/** Datasets with a test of a strategy that is far behind their data. */
async function staleScores(
  store: DocumentStore,
  viewer: Viewer,
  manifests: readonly DatasetManifest[]
): Promise<string[]> {
  const known = new Set(STRATEGY_VERSIONS.map(({ hash }) => hash))
  const stale = await Promise.all(
    manifests.map(async ({ info }) => {
      const record = await readScores(store, viewer, info.id)
      const isBehind = Object.values(record?.strategies ?? {}).some(
        ({ parts, through }) =>
          parts.every(({ hash }) => known.has(hash)) &&
          info.to - through > SCORES_LATE_MS
      )
      return isBehind ? [info.id] : []
    })
  )
  return stale.flat()
}

/** Whether a set of strategies was not tested for that long, and the data of one of its coins has changed since. */
async function hasStaleSet(
  store: DocumentStore,
  viewer: Viewer,
  manifests: readonly DatasetManifest[],
  now: number
): Promise<boolean> {
  const newest = new Map(manifests.map(({ info }) => [info.id, info.version]))
  const record = await readSetScores(store, viewer)
  return Object.values(record?.sets ?? {}).some(
    ({ testedTs, versions }) =>
      now - testedTs > SCORES_LATE_MS &&
      Object.entries(versions).some(([id, tested]) => newest.get(id) !== tested)
  )
}

/**
 * The gap signs that are silent for a reason of their own, by dataset.
 *
 * `stale`: a saved day that the sign has not taken ended more than `WATCH_STALE_MS`
 * ago (`gapDaysLeft`). A sign whose document is lost counts from the first saved day,
 * until the watch job has read the days again. Not asked while the dataset itself is
 * behind: the sign then waits for the history job, which is named for it.
 *
 * `blind`: the newest `WATCH_BLIND_DAYS` days gave the sign nothing (`gapSignBlindDays`).
 *
 * A sign that has not begun takes no day, so it is neither.
 */
async function silentSigns(
  store: DocumentStore,
  manifests: readonly DatasetManifest[],
  through: Readonly<Record<string, number>>,
  behind: ReadonlySet<string>,
  now: number
): Promise<{ stale: string[]; blind: string[] }> {
  const record = await readGapSigns(store)
  const stale: string[] = []
  const blind: string[] = []
  for (const plan of GAP_SIGNS) {
    const { dataset, rule } = plan
    if (rule.firstPlace === null) continue
    const sign = record?.signs[dataset]
    const reached = through[dataset]
    const left =
      reached === undefined || behind.has(dataset)
        ? null
        : gapDaysLeft(
            sign?.state.lastPlace ?? null,
            reached,
            manifests.find(({ info }) => info.id === dataset)?.shards ?? []
          )
    if (left && now - (left.from + 1) * DAY > WATCH_STALE_MS)
      stale.push(dataset)
    if (sign && gapSignBlindDays(plan, sign) >= WATCH_BLIND_DAYS)
      blind.push(dataset)
  }
  return { stale, blind }
}

const when = (ts: number): string =>
  `${new Date(ts).toISOString().slice(0, 16).replace("T", " ")} UTC`

export async function jobsHealth({
  store,
  now,
  viewer,
  hasDatabase,
}: HealthRequest): Promise<JobsHealth> {
  const missing: Missing[] = hasDatabase ? [] : ["database"]
  if (store.kind === "memory")
    return {
      ok: false,
      checkedTs: now,
      late: [],
      problems: [
        "File storage is not connected, so nothing the jobs do is kept.",
      ],
      missing: ["file_storage", ...missing],
      incompleteDays: [],
      jobs: Object.fromEntries(JOBS.map((job) => [job, null])) as Record<
        JobName,
        null
      >,
      journal: null,
      freshness: null,
    }

  const [runs, journal, freshness, results, manifests] = await Promise.all([
    readRuns(store),
    readJournalState(store),
    loadFreshness(store),
    readResultsState(store),
    listDatasets(store),
  ])
  const incomplete = incompleteDays(manifests)
  const late = new Set<JobName>()
  const problems: string[] = []
  const markLate = (job: JobName, why: string): void => {
    late.add(job)
    problems.push(why)
  }

  const jobs = Object.fromEntries(
    JOBS.map((job) => {
      const run = runs[job]
      const lateAfterMs = LATE_AFTER_MS[job]
      const isOld = now - (run?.goodTs ?? 0) > lateAfterMs
      if (isOld)
        markLate(
          job,
          `The ${job} job is late. ${
            run === null
              ? "It has not ended a run yet."
              : run.goodTs === null
                ? "None of its runs went well yet."
                : `Its last good run ended at ${when(run.goodTs)}.`
          }${run?.failed ? ` The last one failed: ${run.failed}` : ""}`
        )
      return [job, run && { ...run, lateAfterMs, isLate: isOld }] as const
    })
  ) as Record<JobName, JobHealth | null>

  for (const [series, through] of Object.entries(freshness.learned))
    if (now - (through ?? 0) > LEARNING_LATE_MS)
      markLate(
        "minute",
        through === null
          ? `Nothing has been learned from ${series} yet.`
          : `Learning from ${series} has only come to ${when(through)}.`
      )
  // Counted from Kalshi's first answer without a result. While it has not answered
  // at all, from the moment the event was first due.
  const unresolved = results.events.filter(
    ({ open, missedTs, nextTs }) =>
      open.length > 0 && now - (missedTs ?? nextTs) > RESULTS_LATE_MS
  )
  if (unresolved.length > 0) {
    const events = unresolved.length === 1 ? "event has" : "events have"
    const oldest = Math.min(...unresolved.map(({ closeTs }) => closeTs))
    markLate(
      "minute",
      `${unresolved.length} finished ${events} waited more than two hours for a result. The oldest closed at ${when(oldest)}.`
    )
  }
  const incompleteData = DATASETS.filter(
    (plan) =>
      (freshness.datasets[plan.id] ?? 0) < newestDay(plan, now - DAYS_LATE_MS)
  ).map(({ id }) => id)
  for (const id of incompleteData)
    markLate("history", `The dataset ${id} is missing finished days.`)
  // A coin that is new has no night for some hours, and that is no fault.
  const old = NIGHTLY_COINS.filter(
    ({ id }) => now - (freshness.nights[id] ?? now) > NIGHT_LATE_MS
  )
  if (old.length > 0)
    markLate(
      "nights",
      `The nightly numbers of ${old.map(({ name }) => name).join(", ")} are old. The oldest are from ${when(Math.min(...old.map(({ id }) => freshness.nights[id] ?? now)))}.`
    )
  const archived = newestFullDay(now - DAYS_LATE_MS)
  const behind = ARCHIVE_SERIES.filter(
    (series) => (freshness.archive[series] ?? 0) < archived
  )
  if (behind.length > 0)
    markLate(
      "archive",
      `The archive is missing finished days of ${behind.join(", ")}.`
    )

  const stale = await staleScores(store, viewer, manifests)
  if (stale.length > 0)
    markLate(
      "scores",
      `The nightly tests of the strategies are far behind the data of ${stale.join(", ")}.`
    )
  if (await hasStaleSet(store, viewer, manifests, now))
    markLate("scores", "The nightly tests of our setups are far behind.")
  const silent = await silentSigns(
    store,
    manifests,
    freshness.datasets,
    new Set(incompleteData),
    now
  )
  if (silent.stale.length > 0)
    markLate(
      "watch",
      `The signs of the watch have not taken saved days of ${silent.stale.join(", ")} that ended more than ${(WATCH_STALE_MS / DAY).toString()} days ago.`
    )
  if (silent.blind.length > 0)
    markLate(
      "watch",
      `The signs of the watch for ${silent.blind.join(", ")} could use none of their last ${WATCH_BLIND_DAYS.toString()} days, so they cannot ring. Too few of the saved markets carry our odds, or too few days are of one kind.`
    )

  if (hasDatabase && now - (journal.copiedTs ?? 0) > COPY_LATE_MS)
    markLate(
      "minute",
      journal.copiedTs === null
        ? "The journal has never been copied into the database."
        : `The journal was last copied into the database at ${when(journal.copiedTs)}.`
    )
  if (journal.space && isNearlyFull(journal.space))
    problems.push(spaceInWords(journal.space))

  return {
    ok: problems.length === 0,
    checkedTs: now,
    late: [...late],
    problems,
    missing,
    incompleteDays: incomplete,
    jobs,
    journal,
    freshness,
  }
}
