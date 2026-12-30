/**
 * The tests of the candidate rules as they stand between two days of the judge
 * (`jobs/candidates.ts`): the document. What was left out of a day and why, and how long
 * a day waits, is in candidate-gaps.ts.
 *
 * "watch/candidate-tests.json" holds one `JudgedCandidate` for each entry of the list
 * that the judge has met (`@ktrader/core/watch/candidate-judge`), the day up to which
 * the judge has come, and the days on which a series was left out. Only the judge
 * writes it. No bot reads it.
 *
 * It follows from the list and the saved days, with one exception: a day whose data
 * did not come in time was taken without the candidates that read it, and `gaps` says
 * so. If the document is lost, the judge starts every candidate again at its entry and
 * reads the saved days from there. A document that is there and cannot be used is
 * never written over: the judge stops and says so.
 */
import type { LeftOutFor } from "@ktrader/core/watch/candidate-day"
import type { CandidateTest } from "@ktrader/core/watch/candidate"
import {
  JUDGE_FORM,
  judgedListProblem,
} from "@ktrader/core/watch/candidate-judge"
import type {
  CandidateEarned,
  CandidateStop,
  CandidateStopReason,
  JudgedCandidate,
} from "@ktrader/core/watch/candidate-judge"
import { BET_PARTS } from "@ktrader/core/watch/evidence"
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import { jsonDocument } from "@ktrader/db"
import {
  type Check,
  exactly,
  isAmount,
  isCount,
  isId,
  isMoment,
  isOdds,
  isText,
  listOf,
  oneOf,
  orNull,
} from "@ktrader/db/check"

import type { CandidateGap, CandidateGapReason } from "./candidate-gaps"

const DAY = 86_400_000

/** A UTC day of the judge, counted in days since 1970, as its date: "2026-12-30". */
export const dateOf = (place: number): string =>
  new Date(place * DAY).toISOString().slice(0, 10)

/**
 * The share of all candidates that earn their place that may be false, in the long run
 * (`candidateBar`). It stands in for the owner's number, which no setting holds yet.
 * The document remembers the number that its tests were kept with, and tests of two
 * numbers are never mixed: the judge stops when this one changes.
 */
export const CANDIDATES_ACCEPTED = 0.1

export interface CandidateTestsRecord {
  /** `JUDGE_FORM`: how the rounds were counted. */
  form: string
  /** `CANDIDATES_ACCEPTED` as it was when these tests began. */
  accepted: number
  /** The midnight (UTC) that ends the last day that the judge took. Null before the first. */
  through: number | null
  /** One for each entry of the list that the judge has met, in the order of their places. */
  judged: JudgedCandidate[]
  /** In the order in which they began. */
  gaps: CandidateGap[]
}

const isPlace: Check<number> = (value): value is number =>
  isCount(value) && value >= 1

/** A UTC day in days since 1970 that a date can hold, so that whoever tells of it can name it. */
const isDay: Check<number> = (value): value is number =>
  isCount(value) && isMoment(value * DAY)

const isParts: Check<number[]> = (value): value is number[] =>
  listOf(isAmount)(value) && value.length === BET_PARTS

const isJudged = exactly<JudgedCandidate>({
  place: isPlace,
  entry: isId,
  from: isMoment,
  last: orNull(isMoment),
  test: exactly<CandidateTest>({
    parts: isParts,
    seen: isCount,
    refused: isCount,
  }),
  stopped: orNull(
    exactly<CandidateStop>({
      ts: isMoment,
      why: oneOf<CandidateStopReason>({
        more_contracts: true,
        below_least: true,
        no_number: true,
      }),
    })
  ),
  earned: orNull(
    exactly<CandidateEarned>({
      ts: isMoment,
      found: isCount,
      wealth: isAmount,
      bar: isAmount,
    })
  ),
})

const isGap = exactly<CandidateGap>({
  series: isId,
  who: oneOf<LeftOutFor>({
    every: true,
    nightly: true,
    fixed_trust: true,
    nightly_trust: true,
  }),
  why: oneOf<CandidateGapReason>({
    watch_waits: true,
    no_days: true,
    no_nightly_odds: true,
    no_trust: true,
  }),
  first: isDay,
  last: isDay,
})

/**
 * With these fields and no others: a field that a later version adds would be dropped
 * by the next write of this one.
 */
const isRecord = exactly<CandidateTestsRecord>({
  form: isText,
  accepted: isOdds,
  through: orNull(isMoment),
  judged: listOf(isJudged),
  gaps: listOf(isGap),
})

export const candidateTestsDocument: JsonDocument<CandidateTestsRecord> =
  jsonDocument("watch/candidate-tests.json", (saved) =>
    isRecord(saved) ? saved : null
  )

/** Tests that no entry has been added to. */
export const startCandidateTests = (): CandidateTestsRecord => ({
  form: JUDGE_FORM,
  accepted: CANDIDATES_ACCEPTED,
  through: null,
  judged: [],
  gaps: [],
})

const NOT_WRITTEN_OVER =
  "Nothing is judged until that is put right, and the document is not written over. Whoever removes it has every candidate judged again from its entry, on the saved days."

/** What is wrong with stored tests that have the right fields, in one sentence. Null when nothing is. */
function recordProblem({
  form,
  accepted,
  through,
  judged,
  gaps,
}: CandidateTestsRecord): string | null {
  if (form !== JUDGE_FORM)
    return `The stored tests of the candidates were counted in the form ${form}, and this version counts in the form ${JUDGE_FORM}.`
  if (accepted !== CANDIDATES_ACCEPTED)
    return `The stored tests of the candidates were kept for an accepted share of ${accepted.toString()}, and it is ${CANDIDATES_ACCEPTED.toString()} now. Tests of two shares cannot be mixed.`
  if (through !== null && through % DAY !== 0)
    return "The stored tests of the candidates end at a moment that is no midnight."
  if (through === null && judged.some(({ last }) => last !== null))
    return "The stored tests of the candidates hold a round, and say that no day was judged."
  if (gaps.some(({ first, last }) => first > last))
    return "The stored tests of the candidates hold a gap that ends before it begins."
  return null
}

/**
 * Why these tests are not those of this list, in one sentence with what follows from
 * it. Null when every test belongs to the entry at its place (`judgedListProblem`).
 */
export function candidateTestsListProblem(
  entries: Parameters<typeof judgedListProblem>[0],
  { judged }: Pick<CandidateTestsRecord, "judged">
): string | null {
  const problem = judgedListProblem(entries, judged)
  return problem === null ? null : `${problem} ${NOT_WRITTEN_OVER}`
}

export interface CandidateTestsRead {
  /** Null while there are none, and when they cannot be used. */
  record: CandidateTestsRecord | null
  /** Names the version that was read: `JsonDocument.replace` writes only over that one. */
  etag: string | null
  /** Why the stored tests cannot be used, in plain words. Null for tests that can, and while there are none. */
  problem: string | null
}

/** The tests as the store has them. */
export async function readCandidateTests(
  store: DocumentStore
): Promise<CandidateTestsRead> {
  const { value, etag } = await candidateTestsDocument.load(store)
  if (value === null)
    return {
      record: null,
      etag,
      // A document that is there and cannot be read: `Loaded` in `@ktrader/db`.
      problem:
        etag === null
          ? null
          : `The stored tests of the candidates cannot be read. ${NOT_WRITTEN_OVER}`,
    }
  const problem = recordProblem(value)
  return problem === null
    ? { record: value, etag, problem }
    : { record: null, etag, problem: `${problem} ${NOT_WRITTEN_OVER}` }
}
