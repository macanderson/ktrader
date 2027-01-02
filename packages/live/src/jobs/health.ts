/**
 * Whether the scheduled jobs do their work: which one is late, and why. For
 * `/api/jobs/health`, which somebody outside Vercel can ask every few minutes.
 *
 * A job is late in two ways. No run of it ended well for too long (a new one has that
 * long for its first: `knownSince`), or its runs end well and what they are there for
 * falls behind all the same. What the bot's server
 * learned in place of a job counts as behind (`standInFrom` of `Freshness`), and so
 * does learning that goes on and takes in no finished market (`isUntaught`).
 *
 * Its parts, in this order:
 *  1. The limits: `LATE_AFTER_MS` for a job without a good run, then one for each
 *     thing that can fall behind.
 *  2. What the answer holds: `JobsHealth`.
 *  3. The checks that read more than one document: `incompleteDays`, `staleScores`,
 *     `hasStaleSet`, `silentSigns` for the watch and `silentJudge` for the candidates.
 *     That the factory stands still its own job finds out (`factoryProblems`).
 *     What the check of the books found is `news` and no problem of a job (`books-news.ts`), and so
 *     is an order that a bot lost because saving took too long (`saves-news.ts`).
 *  4. `jobsHealth` puts them together, one sentence for each thing that is wrong.
 */
import { type ScanHealth, scanHealth } from "@ktrader/core/gap-scan/report"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { WATCH_UNREAD_DAYS } from "@ktrader/core/watch/gap-day"
import type { DatasetManifest, DocumentStore, Viewer } from "@ktrader/db"
import { listDatasets } from "@ktrader/db"
import { scanStatus, scanSwitch } from "@ktrader/db/gap-scan"
import {
  isNearlyFull,
  readJournalState,
  spaceInWords,
} from "@ktrader/db/journal"
import type { JournalSpace } from "@ktrader/db/journal"
import { coinOfTicker } from "@ktrader/kalshi/coins"
import { UNDERLYING_CHARTS } from "@ktrader/kalshi/underlying-charts"

import { GAP_IN_WORDS, LEFT_OUT_IN_WORDS } from "../candidate-gaps"
import { dateOf } from "../candidate-tests"
import { factoryProblems } from "../factory-loop/settings"
import { GAP_SIGNS, gapSignUnreadDays, readGapSigns } from "../gap-signs"
import { NIGHT_LATE_MS, NIGHT_LEFT_MS, nightsHoldUntil } from "../nights"
import type { OwnerNews } from "../owner-news"
import { scoresDocument, setScoresDocument } from "../scores"
import { isUntaught } from "../trust"
import {
  calendarNews,
  lateUnderlyings,
  readUnderlyingsKept,
} from "../underlyings-kept"
import { tallyProblems } from "../variables/tallies"
import { readWatchNews } from "../watch-state"
import { ARCHIVE_SERIES } from "./archive"
import { booksNews, readBooksFound } from "./books-news"
import { readCandidatesDue } from "./candidates"
import { DATASETS, newestDay, newestFullDay } from "./history"
import { NIGHTLY_COINS } from "./nights"
import { loadFreshness } from "./readers"
import type { Freshness } from "./readers"
import type { Missing } from "./report"
import { sumOfDay } from "./last-day"
import { NONE_GIVEN_UP, readResultsState } from "./results"
import type { GivenUp } from "./results"
import { JOBS, knownSince, NO_REQUESTS, readRuns } from "./runs"
import type { JobName, JobRun, KalshiCounts } from "./runs"
import { readSavesNews } from "./saves-news"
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
  books: 3 * HOUR,
  archive: 3 * HOUR,
  scores: 3 * HOUR,
  search: 3 * HOUR,
  shepherd: 3 * HOUR,
  track: 3 * HOUR,
  "odds-skill": 3 * HOUR,
  "bench-moves": 3 * HOUR,
  "bot-records": 3 * HOUR,
  statements: 3 * HOUR,
  "underlying-values": 3 * HOUR,
  watch: 3 * HOUR,
  candidates: 3 * HOUR,
  // A ticket of a worker that died waits for it.
  factory: HOUR,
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
/**
 * How long ago a day may have ended that the judge of the candidates has not taken.
 * Longer than a judge that never stopped waits for a part (`CANDIDATE_PATIENCE_MS`), and
 * a run that waits fails long before this (`jobs/candidates.ts`). So this is for runs
 * that end well and judge nothing, and for a judge that catches up after a long stop.
 */
const CANDIDATES_STALE_MS = 8 * DAY
/**
 * For how many days from its first a part that the judge leaves out is named here. A
 * series can end for good, and an alarm that never ends would hide the next one.
 * `candidates_list` goes on saying for each candidate what it is left out for.
 */
const CANDIDATES_GAP_TOLD_DAYS = 30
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
/**
 * For how long a job may go without something that it reads (`JobReport.unread`) while its runs end
 * well. A store that is silent for an hour is no news. A document that is damaged, or that this
 * version cannot read, stays so until somebody mends it.
 */
const UNREAD_LATE_MS = DAY
/** A day of hourly contracts takes a run of its own, and the bulk readers take turns. */
const DAYS_LATE_MS = 12 * HOUR

export interface JobHealth extends Omit<JobRun, "kalshi" | "known"> {
  /** Its requests to Kalshi in the last day. */
  kalshi: KalshiCounts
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
  /** The gap scanner (`apps/gap-scan`), which is no job. Null when its state could not be looked at. */
  gapScan: ScanHealth | null
  /** What the minute job gave up in the last day. A contract without its trades never gets order sizes, and the repair job does not ask again. */
  givenUp: GivenUp
  /**
   * What the owner has to hear of once, and what is no fault of a job: books that differ from
   * Kalshi's, and signs of the watch that an edge may have faded. It leaves `ok` as it is. The bots' server asks here and sends each one by its id.
   */
  news: OwnerNews[]
}

export interface HealthRequest {
  store: DocumentStore
  now: number
  /** Whose nightly tests to look at. */
  viewer: Viewer
  /** Whether a database is set up. Without one the journal waits, and that is no fault. */
  hasDatabase: boolean
  /** Jobs that another program does without writing its runs down here. They are never late. */
  elsewhere?: readonly JobName[]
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
      // All lines count, also those of an older way of scoring: they wait for their test.
      const { value } = await scoresDocument(viewer, info.id).load(store)
      const isBehind = Object.values(value?.strategies ?? {}).some(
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
  const { value } = await setScoresDocument(viewer).load(store)
  return Object.values(value?.sets ?? {}).some(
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
 * `unread`: the newest `WATCH_UNREAD_DAYS` days had no reading (`gapSignUnreadDays`).
 *
 * A sign that has not begun takes no day, so it is neither.
 */
async function silentSigns(
  store: DocumentStore,
  manifests: readonly DatasetManifest[],
  through: Readonly<Record<string, number>>,
  behind: ReadonlySet<string>,
  now: number
): Promise<{ stale: string[]; unread: string[] }> {
  const record = await readGapSigns(store)
  const stale: string[] = []
  const unread: string[] = []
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
    if (sign && gapSignUnreadDays(plan, sign) >= WATCH_UNREAD_DAYS)
      unread.push(dataset)
  }
  return { stale, unread }
}

const when = (ts: number): string =>
  `${new Date(ts).toISOString().slice(0, 16).replace("T", " ")} UTC`

/**
 * What is wrong with the judge of the candidates although its runs end well, one
 * sentence each: a finished day that it has not taken for `CANDIDATES_STALE_MS`, and
 * every part that it waits for in vain (`ongoingCandidateGaps`), for less than
 * `CANDIDATES_GAP_TOLD_DAYS` days. Nothing while it cannot judge at all: its runs fail
 * then, and say why.
 */
async function silentJudge(
  store: DocumentStore,
  now: number
): Promise<string[]> {
  const judge = await readCandidatesDue(store, now)
  if (!judge) return []
  const { due, ongoing } = judge
  return [
    ...(due !== null && now - (due + 1) * DAY > CANDIDATES_STALE_MS
      ? [
          `The judge of the candidates has not taken ${dateOf(due)}, and that day ended more than ${(CANDIDATES_STALE_MS / DAY).toString()} days ago.`,
        ]
      : []),
    ...ongoing
      .filter(({ first, last }) => last - first < CANDIDATES_GAP_TOLD_DAYS)
      .map(
        ({ series, who, why, first }) =>
          `The judge of the candidates leaves ${series} out since ${dateOf(first)}: ${GAP_IN_WORDS[why]}. ${LEFT_OUT_IN_WORDS[who]}`
      ),
  ]
}

export async function jobsHealth({
  store,
  now,
  viewer,
  hasDatabase,
  elsewhere = [],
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
      gapScan: null,
      givenUp: NONE_GIVEN_UP,
      news: [],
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

  // A job that is not known yet is new: the next run of any job that ends writes it down. Where
  // no run of any job ever ended, all of them are late.
  const newTs = JOBS.some((job) => runs[job] !== null) ? now : 0
  const jobs = Object.fromEntries(
    JOBS.map((job) => {
      const run = runs[job]
      const lateAfterMs = LATE_AFTER_MS[job]
      const sinceTs = run?.goodTs ?? knownSince(runs, job) ?? newTs
      const isOld = !elsewhere.includes(job) && now - sinceTs > lateAfterMs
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
      for (const { what, sinceTs } of run?.unread ?? [])
        if (now - sinceTs > UNREAD_LATE_MS)
          markLate(
            job,
            `The ${job} job could not read all of ${what} since ${when(sinceTs)}, so what it writes down has gaps.`
          )
      const kalshi = sumOfDay(run?.kalshi ?? [], now, NO_REQUESTS)
      if (run === null) return [job, null] as const
      const { known: _, ...itself } = run
      return [job, { ...itself, kalshi, lateAfterMs, isLate: isOld }] as const
    })
  ) as Record<JobName, JobHealth | null>

  // A bot's server can learn in place of a job. Then its work is done, and the job is late all the same.
  const { standInFrom, taughtDay } = freshness
  for (const [series, through] of Object.entries(freshness.learned)) {
    const day = taughtDay[series]
    if (now - (standInFrom.learned[series] ?? through ?? 0) > LEARNING_LATE_MS)
      markLate(
        "minute",
        through === null
          ? `Nothing has been learned from ${series} yet.`
          : now - through > LEARNING_LATE_MS
            ? `Learning from ${series} has only come to ${when(through)}.`
            : `The minute job has learned nothing from ${series} since ${when(standInFrom.learned[series] ?? through)}. The bot's server does it.`
      )
    else if (
      through !== null &&
      day !== undefined &&
      isUntaught(series, through, day)
    )
      markLate(
        "minute",
        `Learning from ${series} goes on, but no finished market has taught it anything since ${dateOf(day)}, so its weights grow old.`
      )
  }
  // The odds of the nightly numbers teach on their own, only until their newest night ends, and not before they have
  // begun. So it counts what could be learned as long ago as the usual limit: a night that comes late, or a trust that
  // begins late, opens many hours at once, and the job needs its time for them.
  const askedTs = now - LEARNING_LATE_MS
  for (const [series, through] of Object.entries(freshness.nightly)) {
    if (through === null || (freshness.nightlyBegun[series] ?? 0) > askedTs)
      continue
    const until = Math.min(
      askedTs,
      nightsHoldUntil(freshness, coinOfTicker(series)?.id ?? "", askedTs)
    )
    const own = standInFrom.nightly[series] ?? through
    if (own < until)
      markLate(
        "minute",
        through < until
          ? `Learning from the nightly odds of ${series} has only come to ${when(through)}.`
          : `The minute job has learned nothing from the nightly odds of ${series} since ${when(own)}. The bot's server does it.`
      )
  }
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
  const left = NIGHTLY_COINS.filter(
    (coin) =>
      !old.includes(coin) &&
      now - (standInFrom.nights[coin.id] ?? now) > NIGHT_LEFT_MS
  )
  if (left.length > 0)
    markLate(
      "nights",
      `The nights job has made no nightly numbers for ${left.map(({ name }) => name).join(", ")} since those of ${when(Math.max(...left.map(({ id }) => standInFrom.nights[id] ?? now)))}. The bot's server does it. Only the next midnight UTC shows whether the job works again.`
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
  if (silent.unread.length > 0)
    markLate(
      "watch",
      `The signs of the watch for ${silent.unread.join(", ")} read nothing on their last ${WATCH_UNREAD_DAYS.toString()} days, so they cannot ring. Too few of the saved markets carry our odds, or the series had no market.`
    )
  for (const why of await silentJudge(store, now)) markLate("candidates", why)
  for (const why of await factoryProblems(store)) markLate("factory", why)
  const unsaved = lateUnderlyings(
    await readUnderlyingsKept(store),
    UNDERLYING_CHARTS,
    now
  )
  const never = unsaved.filter(({ newestTs }) => newestTs === null)
  if (never.length > 0)
    markLate(
      "underlying-values",
      never.length === UNDERLYING_CHARTS.length
        ? "No price of the underlyings is saved yet."
        : `No price is saved yet of ${never.map(({ row }) => row.name).join(", ")}.`
    )
  const tooOld = unsaved.flatMap(({ row, newestTs }) =>
    newestTs === null ? [] : [`${row.name} (${when(newestTs)})`]
  )
  if (tooOld.length > 0)
    markLate(
      "underlying-values",
      `The newest saved prices are too old while the market is open: ${tooOld.join(", ")}.`
    )

  const gapScan = scanHealth(
    (await scanSwitch.load(store)).value,
    (await scanStatus.load(store)).value,
    now
  )
  if (gapScan.why !== null) problems.push(`The gap scanner: ${gapScan.why}`)
  // A workflow makes them, so no job is late.
  problems.push(...(await tallyProblems(store, now)))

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
    gapScan,
    givenUp: sumOfDay(results.givenUp ?? [], now, NONE_GIVEN_UP),
    news: [
      ...booksNews(await readBooksFound(store, viewer), now),
      ...(await readSavesNews(store, viewer, now)),
      ...(await readWatchNews(store, now)),
      ...calendarNews(UNDERLYING_CHARTS, now),
    ],
  }
}
