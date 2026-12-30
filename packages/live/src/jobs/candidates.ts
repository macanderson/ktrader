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
 * come is waited for, first without a word and then as a failed run
 * (`CANDIDATE_GRACE_MS`). After that the day is taken without the candidates that read
 * the part, and the gap is written down (`candidateDayWaitsFor`).
 *
 * One day has to fit into one run: the replay of one rule in one 15-minute market
 * takes about a ten-thousandth of a second of processor time.
 *
 * It tells and stops nothing, changes nothing that a bot reads, and writes nothing but
 * its own document and its lease.
 */
import {
  candidatePlanOf,
  judgeDay,
  needsOf,
} from "@ktrader/core/watch/candidate-day"
import type {
  CandidatePlan,
  SeriesDay,
} from "@ktrader/core/watch/candidate-day"
import { startJudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import type { DocumentStore } from "@ktrader/db"

import { readCandidateList } from "../candidate-store"
import {
  addCandidateGaps,
  CANDIDATE_GRACE_MS,
  candidateDayWaitsFor,
  candidatePartWaitsUntil,
  GAP_IN_WORDS,
  ongoingCandidateGaps,
} from "../candidate-gaps"
import {
  candidateTestsDocument,
  candidateTestsListProblem,
  dateOf,
  readCandidateTests,
  startCandidateTests,
} from "../candidate-tests"
import type {
  CandidateGap,
  CandidateGapReason,
  LackingPart,
} from "../candidate-gaps"
import type { CandidateTestsRecord } from "../candidate-tests"
import { readNightsState } from "../nights"
import { readCandidateSeriesDay } from "./candidate-series-day"
import { readHistoryState } from "./history"
import { takeLease, type Lease } from "./lease"
import { sentenceOf } from "./learn"
import type { JobReport, JobTools } from "./report"
import { abortAt, reportOf } from "./report"

export const CANDIDATES_LEASE = "candidates"

const SECOND = 1_000
const DAY = 86_400_000
const END_MARGIN_MS = 15 * SECOND
const LEASE_MARGIN_MS = 30 * SECOND

export type CandidatesRequest = JobTools

export interface CandidatesDid {
  state: "up_to_date" | "waiting" | "behind" | "busy" | "no_file_storage"
  /** UTC days that the judge took in this run and that are written down. */
  days: number
  /** The places of the candidates that earned their place on those days. */
  found: number[]
  /** The places of the candidates whose test a round ended on those days (`CandidateStop`). */
  stopped: number[]
  /** Parts of a series that were left out on those days, each day counted (`CandidateGap`). */
  leftOut: number
  /** What the next day waits for: the UTC day in days since 1970, and the first part that is not at hand. */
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

/** A moment as its date and time: "2027-01-18, 00:00 UTC". As `momentWords` in `candidate-store.ts`, for a moment that a date always holds. */
const momentWords = (ts: number): string =>
  `${new Date(ts).toISOString().slice(0, 16).replace("T", ", ")} UTC`

/** Where the judge stands, with every entry of the list met. */
interface Standing {
  record: CandidateTestsRecord
  /** The version of the document that `record` was read from. Null while there is none. */
  etag: string | null
  /** By place. */
  planOf: ReadonlyMap<number, CandidatePlan>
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
  const record = tests.record ?? startCandidateTests()
  const problem =
    list.problem ??
    tests.problem ??
    candidateTestsListProblem(list.entries, record)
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
    .slice(record.judged.length)
    .map((entry) => startJudgedCandidate(entry, record.through))
  return {
    record: { ...record, judged: [...record.judged, ...met] },
    etag: tests.etag,
    planOf,
  }
}

/** What `jobs/health.ts` asks of the judge. */
export interface CandidatesDue {
  /** The UTC day that the judge takes next, in days since 1970. Null when none waits: no candidate takes rounds, or that day has not ended. */
  due: number | null
  /** The parts that the judge leaves out right now (`ongoingCandidateGaps`). */
  ongoing: CandidateGap[]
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
  return "problem" in standing
    ? null
    : {
        due: nextPlaceOf(standing.record, now),
        ongoing: ongoingCandidateGaps(standing.record),
      }
}

export async function runCandidates(
  request: CandidatesRequest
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
   * on it. Null when the day waits for a part: `did` then says for which.
   */
  const readDay = async (
    { record, planOf }: Standing,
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
    const [history, { nights }] = await Promise.all([
      readHistoryState(store),
      readNightsState(store),
    ])
    const days: SeriesDay[] = []
    const lacking: LackingPart[] = []
    for (const series of [
      ...new Set(plans.flatMap((plan) => plan.series)),
    ].sort()) {
      const needs = plans
        .filter((plan) => plan.series.includes(series))
        .map(({ rule }) => needsOf(rule))
      const one = await readCandidateSeriesDay(
        store,
        { history, nights },
        series,
        place,
        {
          nightly: needs.some(({ numbers }) => numbers === "nightly"),
          fixedTrust: needs.some(
            ({ numbers, trust }) => trust && numbers !== "nightly"
          ),
          nightlyTrust: needs.some(
            ({ numbers, trust }) => trust && numbers === "nightly"
          ),
        }
      )
      days.push(one.day)
      lacking.push(...one.lacking)
    }
    const now = clock.now()
    const part = candidateDayWaitsFor(lacking, record.gaps, place, now)
    if (!part) return { plans, days, lacking }
    did.state = "waiting"
    did.waitsFor = { day: place, series: part.series, why: part.why }
    if (now >= dayEnd + CANDIDATE_GRACE_MS)
      did.problem = `The judge of the candidates waits with ${dateOf(place)} for ${part.series}: ${GAP_IN_WORDS[part.why]}. From ${momentWords(candidatePartWaitsUntil(part, record.gaps, place))} on it takes the day without the rules that read it.`
    return null
  }

  try {
    const before = await stand()
    const first = before && nextPlaceOf(before.record, clock.now())
    // Without the lease first: a run with no day to take writes nothing at all.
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
    while (standing) {
      const place = nextPlaceOf(standing.record, clock.now())
      if (place === null) break
      if (isOver()) {
        did.state = "behind"
        break
      }
      const day = await readDay(standing, place)
      if (!day) break
      const { record } = standing
      const next: CandidateTestsRecord = {
        ...record,
        through: (place + 1) * DAY,
        judged: judgeDay(record.judged, day.plans, day.days, record.accepted),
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
      standing = { ...standing, record: next, etag }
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
