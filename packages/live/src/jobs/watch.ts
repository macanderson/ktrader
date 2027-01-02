/**
 * Feeds the watch: the signs that read the app's own data for a lost edge
 * (`docs/shepherd.md`, section 2). Those that read a running bot after each round are in
 * `watch-results.ts`, which this job calls. The gap signs of `../gap-signs.ts`, one for
 * each series there, are fed here: each takes one saved UTC day at a time.
 *
 * How often a sign may ring by mistake is the owner's one number, divided among all of
 * them: one half among the gap signs, the other among those that read the bots
 * (`yearsForEach`). So the bots come first in a run: with them the job reads the
 * number and counts the signs. While the database does not answer, the gap signs go on
 * by what "watch/state.json" says. A run with nothing to read asks nobody for the number:
 * a new one is in that document as soon as the owner has saved it (`saveWatchChoice`).
 *
 * The gap signs ask Kalshi for nothing. They read the days that the history job saved, in their
 * order and each one once, from the first saved day of a series. A day is taken once
 * the history job is past it ("jobs/history.json"): its last market has closed, its
 * results are in, and the store holds its markets. A day without a market in the
 * store is taken as a day that measured nothing.
 *
 * The history job saves one shard for each UTC day: the markets that close after its
 * midnight and by the next. A sign counts a market for the day it opened on, and a
 * 15-minute window opens and closes on the same day, the last one at midnight. So the
 * shard of a day holds that day's markets, and one that opened on another day is left
 * out for good. A test here runs the history job and holds the two together.
 *
 * A series whose sign has not begun is not read at all: not its list of days, and no
 * day of it.
 *
 * Two signs are on trial and count for nothing yet. The one that goes by how far the gap fell
 * reads the days that the gap signs took (`../fall-signs.ts`), and the one that counts a
 * strategy's signals a day reads the bots' logs once a day (`watch-signals.ts`). Both
 * come after the gap signs in a run.
 *
 * The signs are written every few days of a series, so a run that is cut off loses
 * little, and the next one carries on where the document stands. Nothing depends on
 * the moment of a run: the same saved days and the same number of false alarms give the
 * same document, also in two runs at once.
 *
 * Every sign is what the job is there for. A run that could not feed one has failed,
 * also when it fed the others, so `jobs/health.ts` names the job once that has lasted.
 *
 * It tells and stops nothing, and it changes nothing that a bot reads. The record of
 * the alarms is `SavedGapSign.alarms` in the document, and `SavedResultStream.rang` for
 * the bots. Every run works out from them what the owner has to hear of
 * (`saveWatchState`).
 */
import type { MarketBars } from "@ktrader/core"
import type { DatasetManifest, DatasetShard } from "@ktrader/db"
import { loadDataset, readShard, unpackBars, updateDocument } from "@ktrader/db"
import { gapSignRuleProblem } from "@ktrader/core/watch/gap-sign"

import { fallSignsOf, feedFallSigns } from "../fall-signs"
import {
  GAP_SIGNS,
  gapSignsDocument,
  gapSignsOf,
  readGapSigns,
  startSavedGapSign,
  takeGapDay,
  watchWaitsUntil,
} from "../gap-signs"
import type { GapSignPlan, SavedGapSign } from "../gap-signs"
import { readSignalDays } from "../signal-days"
import {
  saveWatchState,
  USUAL_WATCH_STATE,
  watchStateDocument,
  watchYears,
} from "../watch-state"
import type { WatchRun } from "../watch-state"
import { readHistoryState } from "./history"
import { takeLease, type Lease } from "./lease"
import { sentenceOf } from "./learn"
import type { JobReport, JobTools, Missing } from "./report"
import { abortAt, problemOf, reportOf } from "./report"
import { dayOfClose } from "./saved-days"
import { feedResults, readWatchChoice, surveyResults } from "./watch-results"
import type { ResultsDid, ResultTools } from "./watch-results"
import { feedSignalDays, signalDaysLeft } from "./watch-signals"

export const WATCH_LEASE = "watch"

const SECOND = 1_000
const DAY = 86_400_000
const END_MARGIN_MS = 15 * SECOND
const LEASE_MARGIN_MS = 30 * SECOND
/** Days of one series between two writes of the document. */
export const SAVE_EVERY = 20

export interface WatchRequest extends JobTools {
  /** The gap signs to feed, set as they are here. Left out: those that run, by the owner's number. */
  signs?: readonly GapSignPlan[]
  /** What the signs that read the bots need. Without it they are not fed. */
  results?: ResultTools
}

export interface WatchDid {
  state: "up_to_date" | "behind" | "busy" | "no_file_storage"
  /** Saved days that the gap signs took and that are written down, by dataset. */
  days: Record<string, number>
  /**
   * Gap signs that rang on one of those days: the dataset, and the UTC day in days since
   * 1970. For the log of this run, and no record of the alarms: a run that is cut off
   * after it wrote a day down names nothing, and a document that was lost has its old
   * alarms named again when its days are read anew.
   */
  rang: { dataset: string; place: number }[]
  /** What the signs that read the bots took. Left out when they took nothing. */
  results?: ResultsDid
  /**
   * What went wrong. A series that could not be fed waits for the next run, and the
   * others go on without it: the sentence names its dataset. The run has failed then.
   */
  problem: string | null
}

const LEFT: Record<WatchDid["state"], string | null> = {
  up_to_date: null,
  behind: "There are days or rounds left to read. The next run carries on.",
  busy: "Another run is feeding the watch right now.",
  no_file_storage: "The watch needs file storage. Nothing was read.",
}

/** What the report calls the signs that read the bots. */
const BOTS = "the bots' results"
/** And the sign that counts their signals. */
const SIGNALS = "the bots' signals a day"
const NO_DATABASE =
  "There is no database, so nobody knows what the bots trade. The signs that read them were not fed."

/** For a sign that has taken days and finds no list of them any more. The history job writes a new list with the next day that it saves. */
const NO_LIST =
  "The list of its saved days is missing or damaged, so its sign waits. The history job writes a new list with its next day."

/** The saved days that one sign has not taken yet. */
interface Work {
  plan: GapSignPlan
  manifest: DatasetManifest
  /** The first and the last day to take, in days since 1970. */
  from: number
  to: number
}

const lastOf = ({ state }: SavedGapSign): number => state.lastPlace ?? -Infinity

/**
 * The saved days that a sign has not taken yet: the first and the last of them, in days
 * since 1970, or null when there is none. `last` is the sign's last day, and `reached`
 * how far the history job says the dataset has come. A sign that has taken no day begins
 * with the first saved one: before it there is nothing that a day could have measured.
 * `jobs/health.ts` asks the same question, so the two cannot disagree about what is left.
 */
export function gapDaysLeft(
  last: number | null,
  reached: number,
  shards: readonly Pick<DatasetShard, "to">[]
): { from: number; to: number } | null {
  const to = Math.floor(reached / DAY) - 1
  const from =
    last === null
      ? shards.reduce(
          (first, shard) => Math.min(first, dayOfClose(shard.to)),
          Infinity
        )
      : last + 1
  return from <= to ? { from, to } : null
}

export async function runWatch(
  request: WatchRequest
): Promise<JobReport<WatchDid>> {
  const { store, clock, results } = request
  const startedTs = clock.now()
  const end = request.deadline - END_MARGIN_MS
  const did: WatchDid = {
    state: "up_to_date",
    days: {},
    rang: [],
    problem: null,
  }
  const missing: Missing[] = []
  const hasRead = (): boolean =>
    Object.keys(did.days).length > 0 || did.results !== undefined
  const done = () =>
    reportOf("watch", request, startedTs, {
      did,
      left: LEFT[did.state] ?? (missing.length > 0 ? NO_DATABASE : null),
      missing,
      failed:
        did.problem === null
          ? null
          : hasRead()
            ? did.problem
            : `Nothing was added to the watch. ${did.problem}`,
    })
  if (store.kind === "memory") {
    did.state = "no_file_storage"
    return done()
  }

  const { signal, cancel } = abortAt(clock, end, request.signal)
  const isOver = (): boolean => signal.aborted || clock.now() >= end
  /** Signs that could not be fed in this run, each with what went wrong. */
  const failed = new Map<string, string>()
  let lease: Lease | null = null

  /** Takes the days of one sign, oldest first, and writes the sign down on the way. */
  const feed = async (
    { plan, manifest, from, to }: Work,
    start: SavedGapSign
  ): Promise<void> => {
    const { dataset } = plan
    const shards = new Map<number, DatasetShard[]>()
    for (const shard of manifest.shards)
      shards.set(dayOfClose(shard.to), [
        ...(shards.get(dayOfClose(shard.to)) ?? []),
        shard,
      ])
    let sign = start
    /** Days that the sign took since the document was last written, and those among them on which it rang. */
    let taken = 0
    let rang: number[] = []
    /** Writes the sign down. False when the document holds one that is further along: another run was faster, and this one leaves the series to it. */
    const save = async (): Promise<boolean> => {
      if (taken === 0) return true
      const stored = { last: -Infinity }
      await updateDocument(store, gapSignsDocument, (before) => {
        const there = before?.signs[dataset]
        stored.last = there ? lastOf(there) : -Infinity
        // The same days give the same sign, so one that is as far along is this one.
        return stored.last >= lastOf(sign)
          ? null
          : { signs: { ...before?.signs, [dataset]: sign } }
      })
      const isMine = stored.last <= lastOf(sign)
      if (isMine) {
        did.days[dataset] = (did.days[dataset] ?? 0) + taken
        did.rang.push(...rang.map((place) => ({ dataset, place })))
      }
      taken = 0
      rang = []
      return isMine
    }
    try {
      for (let place = from; place <= to; place++) {
        if (isOver()) {
          did.state = "behind"
          break
        }
        const markets: MarketBars[] = []
        for (const shard of shards.get(place) ?? []) {
          const packed = await readShard(store, manifest, shard)
          // Never a day that measured nothing: the sign would take it for good.
          if (!packed)
            throw new Error(
              "A saved day of the data is missing or damaged. The next run reads it again."
            )
          markets.push(...unpackBars(packed))
        }
        const next = takeGapDay(plan, sign, place, markets)
        if (!next)
          throw new Error(
            "The sign refused a saved day that came after its last one. Its saved state does not fit its rule."
          )
        sign = next
        taken += 1
        if (next.lines.at(-1)?.alarm) rang.push(place)
        if (taken >= SAVE_EVERY && !(await save())) return
      }
    } finally {
      // What was read before something went wrong is not read again.
      await save()
    }
  }

  /**
   * What each sign has left to take, by the document as it stands now. A sign that
   * cannot be fed is in `failed` after it, with what is wrong.
   */
  const survey = async (
    signs: readonly GapSignPlan[]
  ): Promise<{
    work: Work[]
    startOf: (plan: GapSignPlan) => SavedGapSign
  }> => {
    failed.clear()
    const [{ through }, record] = await Promise.all([
      readHistoryState(store),
      readGapSigns(store),
    ])
    const startOf = ({ dataset }: GapSignPlan): SavedGapSign =>
      record?.signs[dataset] ?? startSavedGapSign()
    const work: Work[] = []
    for (const plan of signs) {
      const { dataset, rule } = plan
      if (rule.firstPlace === null) continue
      const problem = gapSignRuleProblem(rule)
      if (problem !== null) {
        failed.set(dataset, problem)
        continue
      }
      const reached = through[dataset]
      if (reached === undefined) continue
      const last = startOf(plan).state.lastPlace
      // A sign that has taken a day shows without the dataset that nothing is left for it.
      if (last !== null && !gapDaysLeft(last, reached, [])) continue
      const manifest = await loadDataset(store, dataset)
      if (!manifest || manifest.shards.length === 0) {
        // A sign that has taken a day read it from this list, so the list was lost.
        // Its days wait, and nobody would hear of it.
        if (last !== null) failed.set(dataset, NO_LIST)
        continue
      }
      const left = gapDaysLeft(last, reached, manifest.shards)
      if (left) work.push({ plan, manifest, ...left })
    }
    return { work, startOf }
  }

  /**
   * Feeds the signs that read the bots. Answers what the whole watch goes by from now on,
   * and what kept these signs from being fed.
   */
  const feedBots = async (): Promise<WatchRun & { problem: string | null }> => {
    const stored =
      (await watchStateDocument.load(store)).value ?? USUAL_WATCH_STATE
    const goesOn = { began: stored, goesBy: stored }
    if (!results) return { ...goesOn, problem: null }
    try {
      const db = await results.openDb()
      if (!db) {
        missing.push("database")
        return { ...goesOn, problem: null }
      }
      const { viewer } = results
      const now = clock.now()
      const choice = await readWatchChoice(db, viewer)
      const survey = await surveyResults(store, results, now, isOver)
      const {
        did: fed,
        resultDetectors,
        isCut,
      } = await feedResults({
        ...results,
        store,
        db,
        choice,
        survey,
        now,
        isOver,
        signal,
      })
      if (fed.rounds > 0) did.results = fed
      if (isCut) did.state = "behind"
      return {
        ...goesOn,
        goesBy: { ...choice, resultDetectors },
        problem: survey.problem,
      }
    } catch (error) {
      if (signal.aborted) throw error
      return { ...goesOn, problem: sentenceOf(error) }
    }
  }

  try {
    let run: WatchRun | null = null
    const signsAt = (years: number): readonly GapSignPlan[] =>
      request.signs ?? gapSignsOf(watchWaitsUntil, years)
    // Without the lease first: a run with nothing to read writes nothing at all.
    const hasDays = (await survey(request.signs ?? GAP_SIGNS)).work.length > 0
    const rounds =
      results && (await surveyResults(store, results, startedTs, isOver))
    if (rounds?.problem) failed.set(BOTS, rounds.problem)
    if (rounds?.isCut) did.state = "behind"
    const hasSignalDays =
      results !== undefined &&
      signalDaysLeft(
        await readSignalDays(store),
        await readGapSigns(store),
        request.signs ?? GAP_SIGNS
      ) !== null
    if (hasDays || rounds?.hasWork || hasSignalDays) {
      lease = await takeLease(
        store,
        WATCH_LEASE,
        clock.now(),
        request.deadline + LEASE_MARGIN_MS
      )
      if (!lease) {
        did.state = "busy"
        return done()
      }
      // Whoever had the lease until now may have been another run of this job. What it
      // took is no longer left, and would be counted and named a second time.
      const bots = await feedBots()
      run = bots
      const years = watchYears(bots.goesBy, "gaps")
      const { work, startOf } = await survey(signsAt(years))
      if (bots.problem !== null) failed.set(BOTS, bots.problem)
      for (const one of work) {
        if (isOver()) {
          did.state = "behind"
          break
        }
        try {
          await feed(one, startOf(one.plan))
        } catch (error) {
          if (signal.aborted) throw error
          failed.set(one.plan.dataset, sentenceOf(error))
        }
      }
      try {
        const db = isOver() ? null : await results?.openDb()
        if (db && results)
          await feedSignalDays({
            store,
            db,
            viewer: results.viewer,
            gaps: await readGapSigns(store),
            plans: signsAt(years),
            years,
            now: clock.now(),
          })
      } catch (error) {
        if (signal.aborted) throw error
        failed.set(SIGNALS, sentenceOf(error))
      }
    }
    const goesBy =
      run?.goesBy ??
      (await watchStateDocument.load(store)).value ??
      USUAL_WATCH_STATE
    const years = watchYears(goesBy, "gaps")
    await feedFallSigns(store, fallSignsOf(signsAt(years), years))
    await saveWatchState(store, run, clock.now())
  } catch (error) {
    did.state = "behind"
    if (!signal.aborted) did.problem = sentenceOf(error)
  } finally {
    cancel()
    await lease?.release().catch(() => undefined)
  }
  if (failed.size > 0) {
    did.state = "behind"
    // One series that fails alone is named, also when nothing else was read: what
    // stops a single sign is about its series more often than about the store.
    did.problem ??= problemOf(failed, hasRead() || failed.size === 1)
  }
  return done()
}
