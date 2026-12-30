/**
 * The tests of the candidate rules as they stand between two days of the judge
 * (`jobs/candidates.ts`): the document, and the record of what was left out and why.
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
 *
 * Why a day is ever taken without something. The judge takes the days in their order,
 * for all candidates at once (`judgeMoment`), so one part that never comes would hold
 * up every candidate for good. So a part that is not at hand is waited for
 * (`candidateDayWaitsFor`), and then the day is taken without the candidates that
 * read it (`isLeftOutOn` in `@ktrader/core/watch/candidate-day`). That is decided from
 * what the store holds, before a market of the day is replayed.
 */
import type {
  CandidatePlan,
  LeftOutFor,
} from "@ktrader/core/watch/candidate-day"
import { isLeftOutFor, needsOf } from "@ktrader/core/watch/candidate-day"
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

const HOUR = 3_600_000
const DAY = 24 * HOUR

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

/** How long after its end a day waits for a part that is not at hand and can still come. */
export const CANDIDATE_PATIENCE_MS = 7 * DAY
/**
 * The same for a part that was left out the day before, for the same reason: what has
 * been missing for a week does not hold every candidate up for another week each day.
 * Also how long after its end a day waits without a word: the saved days, the nightly
 * odds and the trust come within hours.
 */
export const CANDIDATE_GRACE_MS = 12 * HOUR

/**
 * Why the markets of a series were left out on a day:
 *  - `watch_waits`: the watch waits with the series, because its markets are set aside
 *    for a test (`watchWaitsUntil`). Nothing of them is read.
 *  - `no_days`: the saved day of the series did not come, or cannot be read.
 *  - `no_nightly_odds`: a market of the day has no odds of the nightly numbers.
 *  - `no_trust`: the trust in our odds does not reach the day, or no longer keeps it.
 */
export type CandidateGapReason =
  "watch_waits" | "no_days" | "no_nightly_odds" | "no_trust"

/** What a reason means, as the end of a sentence about a series. */
export const GAP_IN_WORDS: Readonly<Record<CandidateGapReason, string>> = {
  watch_waits: "its markets are set aside for a test",
  no_days: "its saved day did not come or cannot be read",
  no_nightly_odds: "its markets have no odds of the nightly numbers",
  no_trust:
    "the trust in our odds does not reach its day or no longer keeps it",
}

/** Whose rounds a part takes away (`LeftOutFor`), as a sentence about its series. */
export const LEFT_OUT_IN_WORDS: Readonly<Record<LeftOutFor, string>> = {
  every: "No candidate on it takes a round.",
  nightly: "The candidates on it that go by the nightly numbers take no round.",
  fixed_trust:
    "The candidates on it that read the trust in the odds of the fixed numbers take no round.",
  nightly_trust:
    "The candidates on it that read the trust in the odds of the nightly numbers take no round.",
}

/** Days in a row on which the markets of one series were left out for some rules, for one reason. */
export interface CandidateGap {
  series: string
  who: LeftOutFor
  why: CandidateGapReason
  /** The first and the last of the UTC days, in days since 1970. */
  first: number
  last: number
}

/** What is not at hand of one series on one day. */
export interface LackingPart extends Pick<
  CandidateGap,
  "series" | "who" | "why"
> {
  /** Whether it can still come. The judge then waits for it before it takes the day without. */
  canCome: boolean
}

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

type Part = Pick<CandidateGap, "series" | "who" | "why">

const isSamePart = (a: Part, b: Part): boolean =>
  a.series === b.series && a.who === b.who && a.why === b.why

/** Whether this part was left out on the UTC day `place`, for this reason. */
export const wasLeftOutOn = (
  gaps: readonly CandidateGap[],
  place: number,
  part: Part
): boolean =>
  gaps.some(
    (gap) => isSamePart(gap, part) && gap.first <= place && place <= gap.last
  )

/**
 * The gaps with what was left out on the UTC day `place`. A part that was left out the
 * day before for the same reason goes on in its gap, so a part that is missing for
 * years is one line.
 */
export function addCandidateGaps(
  gaps: readonly CandidateGap[],
  place: number,
  parts: readonly Part[]
): CandidateGap[] {
  const next = [...gaps]
  for (const { series, who, why } of parts) {
    const part = { series, who, why }
    if (wasLeftOutOn(next, place, part)) continue
    const at = next.findLastIndex(
      (gap) => isSamePart(gap, part) && gap.last === place - 1
    )
    const before = next[at]
    if (before) next[at] = { ...before, last: place }
    else next.push({ ...part, first: place, last: place })
  }
  return next
}

/** Until when the UTC day `place` waits for a part that can still come. From then on the day is taken without it. */
export const candidatePartWaitsUntil = (
  part: Part,
  gaps: readonly CandidateGap[],
  place: number
): number =>
  (place + 1) * DAY +
  (wasLeftOutOn(gaps, place - 1, part)
    ? CANDIDATE_GRACE_MS
    : CANDIDATE_PATIENCE_MS)

/**
 * The part that the UTC day `place` still waits for at `now`. Null when the day can be
 * taken: with everything at hand, or without what did not come in time.
 */
export const candidateDayWaitsFor = (
  lacking: readonly LackingPart[],
  gaps: readonly CandidateGap[],
  place: number,
  now: number
): LackingPart | null =>
  lacking.find(
    (part) => part.canCome && now < candidatePartWaitsUntil(part, gaps, place)
  ) ?? null

/**
 * The gaps that go on at the last day that the judge took, without the series that the
 * watch waits with. Somebody should look: the candidates that read them take no round.
 */
export const ongoingCandidateGaps = ({
  through,
  gaps,
}: Pick<CandidateTestsRecord, "through" | "gaps">): CandidateGap[] =>
  through === null
    ? []
    : gaps.filter(
        ({ why, last }) => why !== "watch_waits" && (last + 1) * DAY === through
      )

/**
 * The UTC days from `first` to `last`, both included and in days since 1970, on which
 * a candidate took no round because one of its series was left out for its rule.
 */
export function daysLeftOutOf(
  gaps: readonly CandidateGap[],
  { rule, series }: Pick<CandidatePlan, "rule" | "series">,
  first: number,
  last: number
): number {
  const needs = needsOf(rule)
  // Gaps of several series can share days, and a gap can last for years: count the
  // days that their stretches cover together, not each day.
  const stretches = gaps
    .filter(
      (gap) => series.includes(gap.series) && isLeftOutFor([gap.who], needs)
    )
    .map((gap) => ({
      from: Math.max(first, gap.first),
      to: Math.min(last, gap.last),
    }))
    .filter(({ from, to }) => from <= to)
    .sort((a, b) => a.from - b.from)
  let days = 0
  let counted = -Infinity
  for (const { from, to } of stretches) {
    const begin = Math.max(from, counted + 1)
    if (begin > to) continue
    days += to - begin + 1
    counted = to
  }
  return days
}
