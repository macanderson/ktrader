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
 * reads the saved days from there. So it does with tests that were counted in another
 * way (`candidateTestsDocument`). A document that is damaged, or that belongs to another
 * list, is never written over: the judge stops and says so.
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
  isBoolean,
  isCount,
  isId,
  isMoment,
  isOdds,
  isText,
  listOf,
  oneOf,
  orMissing,
  orNull,
  shape,
} from "@ktrader/db/check"

import type {
  CandidateGap,
  CandidateGapReason,
  CandidateWait,
} from "./candidate-gaps"

const DAY = 86_400_000

/** A UTC day of the judge, counted in days since 1970, as its date: "2026-12-30". */
export const dateOf = (place: number): string =>
  new Date(place * DAY).toISOString().slice(0, 10)

/** A moment as its date and time: "2027-01-18, 00:00 UTC". */
export const momentWords = (ts: number): string =>
  `${new Date(ts).toISOString().slice(0, 16).replace("T", ", ")} UTC`

/**
 * The share of all that earns a place that may be false, in the long run
 * (`candidateBar`): one in ten, the owner's number of 30 December 2026. No setting holds
 * it. The document remembers the number that its tests were kept with, and a change of
 * it begins every test anew (`candidateTestsDocument`).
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
  /** The day after `through` or a later one, while it waits for something. Not there while no day does. */
  waits?: CandidateWait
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
        time_over: true,
      }),
    })
  ),
  earned: orNull(
    exactly<CandidateEarned>({
      ts: isMoment,
      found: isCount,
      isNew: isBoolean,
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
    skips_news: true,
    fixed_trust: true,
    nightly_trust: true,
  }),
  why: oneOf<CandidateGapReason>({
    set_aside: true,
    no_days: true,
    lost_days: true,
    no_nightly_odds: true,
    no_calendar: true,
    no_trust: true,
  }),
  first: isDay,
  last: isDay,
  waited: orMissing((value): value is true => value === true),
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
  waits: orMissing(exactly<CandidateWait>({ day: isDay, since: isMoment })),
})

/** What every version of the judge writes, whatever else its document holds. */
const isCounted = shape<Pick<CandidateTestsRecord, "form" | "accepted">>({
  form: isText,
  accepted: isOdds,
})

/** Tests that no entry has been added to. */
export const startCandidateTests = (): CandidateTestsRecord => ({
  form: JUDGE_FORM,
  accepted: CANDIDATES_ACCEPTED,
  through: null,
  judged: [],
  gaps: [],
})

/**
 * Tests of another form, or for another accepted share, read as tests that no entry has
 * been added to. Rounds and places that were counted in two ways cannot be mixed, and no
 * saved day is ever taken away, so the judge takes every candidate again from its entry.
 * Its first write goes over the old tests. A place that was earned in the old way is
 * gone unless the candidate earns it in the new one.
 */
export const candidateTestsDocument: JsonDocument<CandidateTestsRecord> =
  jsonDocument("watch/candidate-tests.json", (saved) => {
    if (
      isCounted(saved) &&
      (saved.form !== JUDGE_FORM || saved.accepted !== CANDIDATES_ACCEPTED)
    )
      return startCandidateTests()
    return isRecord(saved) ? saved : null
  })

const NOT_WRITTEN_OVER =
  "Nothing is judged until that is put right, and the document is not written over. Whoever removes it has every candidate judged again from its entry, on the saved days."

/**
 * What is wrong with stored tests that have the right fields, in one sentence. Null when
 * nothing is. The judge can write none of this. It matters because each of them would
 * go on without a word: a test whose last round lies in the future takes no round until
 * that day has come.
 */
function recordProblem({
  through,
  judged,
  gaps,
  waits,
}: CandidateTestsRecord): string | null {
  if (through !== null && through % DAY !== 0)
    return "The stored tests of the candidates end at a moment that is no midnight."
  const end = through ?? -Infinity
  const isLater = (ts: number | null | undefined): boolean =>
    typeof ts === "number" && ts > end
  if (
    judged.some(
      ({ last, stopped, earned }) =>
        isLater(last) || isLater(stopped?.ts) || isLater(earned?.ts)
    )
  )
    return "The stored tests of the candidates hold a round that closed after the last day that they say was judged."
  if (
    judged.some(
      ({ last, stopped, earned, test: { seen, refused } }) =>
        // One can be dropped without a round: a part that it reads never came.
        last === null &&
        ((stopped && stopped.why !== "time_over") ||
          earned ||
          seen + refused > 0)
    )
  )
    return "The stored tests of the candidates hold rounds of a candidate and do not say when its last one closed."
  const finds = judged.flatMap(({ earned }) => earned ?? [])
  if (finds.length > 0 && !finds.some(({ isNew }) => isNew))
    return "The stored tests of the candidates hold places that were earned, and none that was the first of its idea."
  if (gaps.some(({ first, last }) => first > last))
    return "The stored tests of the candidates hold a gap that ends before it begins."
  if (gaps.some(({ last }) => isLater((last + 1) * DAY)))
    return "The stored tests of the candidates hold a gap on a day that they do not say was judged."
  if (waits && (waits.day * DAY < end || waits.since < (waits.day + 1) * DAY))
    return "The stored tests of the candidates wait for a day that was judged already, or since a moment before it ended."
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
