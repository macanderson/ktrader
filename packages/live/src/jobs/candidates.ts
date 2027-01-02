/**
 * Judges the candidates: replays every rule of the list ("watch/candidates.json") on
 * the finished markets of one more UTC day and keeps each one's test
 * ("watch/candidate-tests.json"). `docs/shepherd.md`, section 3.
 *
 * It asks Kalshi for nothing. It reads the days that the history job saved, so the
 * same saved days give the same tests twice. It moves one UTC day at a time for all
 * candidates together, and writes each day down before the next: a bar falls when
 * another candidate earns its place, so nobody may be looked at with what came later.
 *
 * A day is taken or waited for, and that is decided from what the store holds before
 * a market of the day is replayed (`readCandidateSeriesDay`). A part that can still
 * come is waited for, first without a word (`quietFor`) and then as a failed run.
 * After that the day is taken without the candidates that read the part, and the gap is
 * written down (`candidateDayWaitsFor`).
 *
 * One day has to fit into one run: the replay of one rule in one 15-minute market
 * takes about a hundred-thousandth of a second of processor time.
 *
 * After its rounds the day drops every candidate that had its time and has not earned its
 * place (`dropOverdue`), so the work of a day does not grow with the whole list.
 *
 * It tells nobody and stops no bot, changes nothing that a bot reads, and writes nothing but
 * its own document and its lease.
 */
import {
  candidatePlanOf,
  judgeDay,
  needsOf,
  repeatsOf,
} from "@ktrader/core/watch/candidate-day"
import type {
  CandidatePlan,
  SeriesDay,
} from "@ktrader/core/watch/candidate-day"
import {
  dropOverdue,
  startJudgedCandidate,
} from "@ktrader/core/watch/candidate-judge"
import type { DocumentStore } from "@ktrader/db"

import { entryCountsFrom, entryDropsAt } from "../candidate-door"
import { readCandidateList } from "../candidate-store"
import {
  addCandidateGaps,
  CANDIDATE_GRACE_MS,
  candidateDayWaitsFor,
  GAP_IN_WORDS,
  ongoingCandidateGaps,
} from "../candidate-gaps"
import {
  candidateTestsDocument,
  candidateTestsListProblem,
  dateOf,
  momentWords,
  readCandidateTests,
  startCandidateTests,
} from "../candidate-tests"
import type {
  CandidateGap,
  CandidateGapReason,
  LackingPart,
} from "../candidate-gaps"
import type { CandidateTestsRecord } from "../candidate-tests"
import { readQuietTimes } from "../news-days"
import { readCandidateSeriesDay } from "./candidate-series-day"
import { EMPTY_WAIT_MS, readHistoryState } from "./history"
import { takeLease, type Lease } from "./lease"
import { sentenceOf } from "./learn"
import type { JobReport, JobTools } from "./report"
import { abortAt, reportOf } from "./report"

export const CANDIDATES_LEASE = "candidates"

const SECOND = 1_000
const HOUR = 3_600_000
const DAY = 24 * HOUR
const END_MARGIN_MS = 15 * SECOND
const LEASE_MARGIN_MS = 30 * SECOND

/**
 * How long a day waits for a part before a run says so by failing. The nightly odds and
 * the trust come within hours of the day. The history job asks for a day that came back
 * without a market for more than a day, then writes it down as one without markets
 * (`EMPTY_WAIT_MS`), and it runs once an hour: until then nothing is wrong.
 */
const quietFor = (why: CandidateGapReason): number =>
  why === "no_days" ? EMPTY_WAIT_MS + HOUR : CANDIDATE_GRACE_MS

export type CandidatesRequest = JobTools

export interface CandidatesDid {
  state: "up_to_date" | "waiting" | "behind" | "busy" | "no_file_storage"
  /** UTC days that the judge took in this run and that are written down. */
  days: number
  /** The places of the candidates that earned their place on those days. */
  found: number[]
  /** The places of the candidates whose test ended on those days, by a round or because their time was over (`CandidateStop`). */
  stopped: number[]
  /** Parts of a series that were left out on those days, each day counted (`CandidateGap`). */
  leftOut: number
  /** What the next day waits for: the UTC day in days since 1970, and the part that it waits for the longest. */
  waitsFor: { day: number; series: string; why: CandidateGapReason } | null
  /** What went wrong, or what a day has waited for too long. The run has failed then. */
  problem: string | null
}

const LEFT: Record<CandidatesDid["state"], string | null> = {
  up_to_date: null,
  waiting:
    "The next day of the candidates is not all there yet. The next run looks again.",
  behind: "There are finished days left to judge. The next run carries on.",
  busy: "Another run is judging the candidates right now.",
  no_file_storage:
    "The judge of the candidates needs file storage. Nothing was read.",
}

/** Where the judge stands. */
interface Standing {
  /** The tests as the store holds them, or fresh ones. The entries that the judge has not met are not in them. */
  kept: CandidateTestsRecord
  /** The same with every entry of the list met. */
  record: CandidateTestsRecord
  /** The version of the document that `record` was read from. Null while there is none. */
  etag: string | null
  /** By place, for every entry of the list. */
  planOf: ReadonlyMap<number, CandidatePlan>
  /** `entryDropsAt`, by place. */
  dropsAt: (place: number) => number
}

/**
 * The next UTC day to take, in days since 1970: the one after the last, or the day of
 * the first moment from which a candidate counts when that is later. Null when no
 * candidate takes rounds, and while that day has not ended.
 */
function nextPlaceOf(
  { through, judged }: Pick<CandidateTestsRecord, "through" | "judged">,
  now: number
): number | null {
  const first = judged.reduce(
    (least, { stopped, from }) =>
      stopped === null ? Math.min(least, from) : least,
    Infinity
  )
  if (first === Infinity) return null
  const place = Math.floor(Math.max(through ?? 0, first) / DAY)
  return (place + 1) * DAY <= now ? place : null
}

/** Where the judge stands as the store has it, or why nothing may be judged. */
async function standingOf(
  store: DocumentStore
): Promise<Standing | { problem: string }> {
  // The tests first, and the list when they have come. The list only grows, so a list
  // that is read later holds every entry that the tests were kept for, also when a
  // candidate was written down and another run met it in between. Read together, the
  // list can be the older of the two, and this run would then fail on tests that are
  // not those of its list.
  const tests = await readCandidateTests(store)
  const list = await readCandidateList(store)
  const kept = tests.record ?? startCandidateTests()
  const problem =
    list.problem ??
    tests.problem ??
    candidateTestsListProblem(list.entries, kept)
  if (problem !== null) return { problem }
  const planOf = new Map<number, CandidatePlan>()
  for (const entry of list.entries) {
    const plan = candidatePlanOf(entry)
    // Not skipped: the rule of an entry stays readable for as long as the catalog's
    // published versions do, so this is a version of the code from before the entry.
    if (!plan)
      return {
        problem: `The rule at place ${entry.place.toString()} of the list of candidates cannot be read by this version of ktrader. No candidate is judged until a version runs that reads it.`,
      }
    planOf.set(entry.place, plan)
  }
  const met = list.entries
    .slice(kept.judged.length)
    .map((entry) =>
      startJudgedCandidate(
        entry,
        Math.max(kept.through ?? 0, entryCountsFrom(entry))
      )
    )
  return {
    kept,
    record: { ...kept, judged: [...kept.judged, ...met] },
    etag: tests.etag,
    planOf,
    // A sound list has the entry of place 1 first, and so on.
    dropsAt: (place) => {
      const entry = list.entries[place - 1]
      return entry ? entryDropsAt(entry) : Infinity
    },
  }
}

/** What `jobs/health.ts` asks of the judge. */
export interface CandidatesDue {
  /** The UTC day that the judge takes next, in days since 1970. Null when none waits: no candidate takes rounds, or that day has not ended. */
  due: number | null
  /** The parts that the judge leaves out right now (`ongoingCandidateGaps`) and that take rounds away from somebody (`seriesJudgedOnLastDay`). */
  ongoing: CandidateGap[]
}

/**
 * The series of the candidates that were judged on the last day that the judge took and
 * still are. When the last of them is dropped while a part is missing, the judge takes no
 * further day, so the gap never ends: without this it would be told for good.
 */
function seriesJudgedOnLastDay({ record, planOf }: Standing): Set<string> {
  const { through, judged } = record
  return new Set(
    judged.flatMap(({ place, stopped, from }) =>
      stopped === null && through !== null && from < through
        ? (planOf.get(place)?.series ?? [])
        : []
    )
  )
}

/**
 * Null while nothing may be judged: the runs of the job then fail, and say why.
 *
 * @param now The moment that is asked about.
 */
export async function readCandidatesDue(
  store: DocumentStore,
  now: number
): Promise<CandidatesDue | null> {
  const standing = await standingOf(store)
  if ("problem" in standing) return null
  const judgedOn = seriesJudgedOnLastDay(standing)
  return {
    due: nextPlaceOf(standing.record, now),
    ongoing: ongoingCandidateGaps(standing.record).filter(({ series }) =>
      judgedOn.has(series)
    ),
  }
}

/**
 * @param judged `judgeDay`, which is what runs. A test gives another where it needs a
 *   round that ends a test: no saved day that the judge takes can do that.
 */
export async function runCandidates(
  request: CandidatesRequest,
  judged: typeof judgeDay = judgeDay
): Promise<JobReport<CandidatesDid>> {
  const { store, clock } = request
  const startedTs = clock.now()
  const end = request.deadline - END_MARGIN_MS
  const did: CandidatesDid = {
    state: "up_to_date",
    days: 0,
    found: [],
    stopped: [],
    leftOut: 0,
    waitsFor: null,
    problem: null,
  }
  const done = () =>
    reportOf("candidates", request, startedTs, {
      did,
      left: LEFT[did.state],
      failed: did.problem,
    })
  if (store.kind === "memory") {
    did.state = "no_file_storage"
    return done()
  }

  const { signal, cancel } = abortAt(clock, end, request.signal)
  const isOver = (): boolean => signal.aborted || clock.now() >= end
  let lease: Lease | null = null

  /** Null when nothing may be judged: `did` then says why, and that the judge is behind. */
  const stand = async (): Promise<Standing | null> => {
    const standing = await standingOf(store)
    if (!("problem" in standing)) return standing
    did.state = "behind"
    did.problem = standing.problem
    return null
  }

  /**
   * What the store holds of the UTC day `place` for the candidates that can take a round
   * on it. Null when the day waits for a part: `did` then says for which, and the store
   * since when.
   */
  const readDay = async (
    { kept, record, etag, planOf }: Standing,
    place: number
  ): Promise<{
    plans: CandidatePlan[]
    days: SeriesDay[]
    lacking: LackingPart[]
  } | null> => {
    const dayEnd = (place + 1) * DAY
    const plans = record.judged.flatMap(({ place: at, stopped, from }) => {
      const plan = stopped === null && from < dayEnd ? planOf.get(at) : null
      return plan ? [plan] : []
    })
    // The history state first: see `readCandidateSeriesDay`.
    const history = await readHistoryState(store)
    const quietTimes = plans.some(({ rule }) => needsOf(rule).news)
      ? await readQuietTimes(store, place)
      : undefined
    const days: SeriesDay[] = []
    const lacking: LackingPart[] = []
    for (const series of [
      ...new Set(plans.flatMap((plan) => plan.series)),
    ].sort()) {
      const needs = plans
        .filter((plan) => plan.series.includes(series))
        .map(({ rule }) => needsOf(rule))
      const one = await readCandidateSeriesDay(store, history, series, place, {
        nightly: needs.some(({ numbers }) => numbers === "nightly"),
        fixedTrust: needs.some(
          ({ numbers, trust }) => trust && numbers !== "nightly"
        ),
        nightlyTrust: needs.some(
          ({ numbers, trust }) => trust && numbers === "nightly"
        ),
        ...(needs.some(({ news }) => news) && { quietTimes }),
      })
      days.push(one.day)
      lacking.push(...one.lacking)
    }
    const now = clock.now()
    const isKnown = kept.waits?.day === place
    const since = isKnown && kept.waits ? kept.waits.since : now
    const awaited = candidateDayWaitsFor(
      lacking,
      record.gaps,
      place,
      since,
      now
    )
    const [longest] = awaited
    if (!longest) return { plans, days, lacking }
    // Also without the lease. The write goes over the version that was read and no other,
    // so it takes nothing from a run that has the lease. When it comes to nothing, the
    // next run writes its own moment.
    if (!isKnown)
      await candidateTestsDocument.replace(
        store,
        { ...kept, waits: { day: place, since } },
        etag
      )
    did.state = "waiting"
    did.waitsFor = {
      day: place,
      series: longest.part.series,
      why: longest.part.why,
    }
    const late = awaited.find(({ part }) => now >= since + quietFor(part.why))
    if (late)
      did.problem = `The judge of the candidates waits with ${dateOf(place)} for ${late.part.series}: ${GAP_IN_WORDS[late.part.why]}. From ${momentWords(longest.until)} on it takes the day without the rules that read it.`
    return null
  }

  try {
    const before = await stand()
    const first = before && nextPlaceOf(before.record, clock.now())
    // Without the lease first: a run with no day to take leaves it to the others.
    if (!before || first === null || !(await readDay(before, first)))
      return done()
    lease = await takeLease(
      store,
      CANDIDATES_LEASE,
      clock.now(),
      request.deadline + LEASE_MARGIN_MS
    )
    if (!lease) {
      did.state = "busy"
      return done()
    }
    // Whoever had the lease until now may have been another run of this job.
    let standing = await stand()
    let longestDay = 0
    while (standing) {
      const begun = clock.now()
      const place = nextPlaceOf(standing.record, begun)
      if (place === null) break
      // A day that is cut off is lost: the next run reads and replays it all over again.
      if (isOver() || end - begun < 2 * longestDay) {
        did.state = "behind"
        break
      }
      const day = await readDay(standing, place)
      if (!day) break
      const { record, planOf, dropsAt } = standing
      const through = (place + 1) * DAY
      const next: CandidateTestsRecord = {
        form: record.form,
        accepted: record.accepted,
        through,
        judged: dropOverdue(
          judged(
            record.judged,
            day.plans,
            day.days,
            record.accepted,
            repeatsOf([...planOf.values()])
          ),
          through,
          dropsAt
        ),
        gaps: addCandidateGaps(record.gaps, place, day.lacking),
      }
      let etag = await candidateTestsDocument.replace(
        store,
        next,
        standing.etag
      )
      if (etag === null) {
        // The answer to a write can get lost on the way (`DocumentStore.compareAndSwap`).
        // The document then holds the day as this run judged it. The same list and the
        // same saved days give the same text, so anything else is another run's.
        const there = await readCandidateTests(store)
        if (JSON.stringify(there.record) !== JSON.stringify(next)) {
          did.state = "busy"
          break
        }
        etag = there.etag
      }
      did.days += 1
      did.leftOut += day.lacking.length
      for (const [at, after] of next.judged.entries()) {
        const was = record.judged[at]
        if (after.earned && !was?.earned) did.found.push(after.place)
        if (after.stopped && !was?.stopped) did.stopped.push(after.place)
      }
      standing = { ...standing, kept: next, record: next, etag }
      longestDay = Math.max(longestDay, clock.now() - begun)
    }
  } catch (error) {
    did.state = "behind"
    if (!signal.aborted) did.problem = sentenceOf(error)
  } finally {
    cancel()
    await lease?.release().catch(() => undefined)
  }
  return done()
}
