/**
 * What the judge of the candidates (`jobs/candidates.ts`) left out of a day and why, and
 * how long a day waits before something is left out. `candidate-tests.ts` stores it.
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

const HOUR = 3_600_000
const DAY = 24 * HOUR

/**
 * How long a day waits for a part that is not at hand and can still come. It counts from
 * the moment at which the judge first asked for the day (`CandidateWait`), and not from
 * the end of the day: after a long stop the other jobs catch up day by day too, and a
 * judge that was faster than they are would leave out what comes an hour later.
 */
export const CANDIDATE_PATIENCE_MS = 7 * DAY
/**
 * How long after its end a day waits for a part that the day before waited for in vain:
 * what has been missing for a week does not hold every candidate up for another week
 * each day.
 */
export const CANDIDATE_GRACE_MS = 12 * HOUR

/**
 * Why the markets of a series were left out on a day:
 *  - `set_aside`: the day lies before the first one that counts for the series, because
 *    its markets are set aside for a test (`seriesCountsFrom`). Nothing of them is read.
 *  - `no_days`: the history job has not come to the day of the series.
 *  - `lost_days`: it has, and what it saved of the day is gone or damaged. The list of
 *    saved days is missing or was begun anew, or a day on it cannot be read or makes no
 *    sense (`seriesDayProblem`). Never taken for a day without markets, which the list
 *    names (`DatasetManifest.emptyDays`): a rule would then stand still for as long as
 *    nobody looks.
 *  - `no_nightly_odds`: a market of the day has no odds of the nightly numbers.
 *  - `no_calendar`: nobody kept when news was due on the day (`readQuietTimes`). It is the
 *    same for every series.
 *  - `no_trust`: the trust in our odds does not reach the day, or no longer keeps it.
 */
export type CandidateGapReason =
  | "set_aside"
  | "no_days"
  | "lost_days"
  | "no_nightly_odds"
  | "no_calendar"
  | "no_trust"

/** What a reason means, as the end of a sentence about a series. */
export const GAP_IN_WORDS: Readonly<Record<CandidateGapReason, string>> = {
  set_aside: "its markets are set aside for a test",
  no_days: "its saved day did not come",
  lost_days: "its saved day is gone or damaged",
  no_nightly_odds: "its markets have no odds of the nightly numbers",
  no_calendar: "nobody kept when news was due on its day",
  no_trust:
    "the trust in our odds does not reach its day or no longer keeps it",
}

/** Whose rounds a part takes away (`LeftOutFor`), as a sentence about its series. */
export const LEFT_OUT_IN_WORDS: Readonly<Record<LeftOutFor, string>> = {
  every: "No candidate on it takes a round.",
  nightly: "The candidates on it that go by the nightly numbers take no round.",
  skips_news:
    "The candidates on it that stay out around scheduled news take no round.",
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
  /** Each of these days waited for the part in vain. Not there when the part could not come, so that no day waited. */
  waited?: true
}

/** The day that the judge waits with. Stored, so that every run counts from the same moment. */
export interface CandidateWait {
  /** The UTC day, in days since 1970. */
  day: number
  /** When a run first found that something of the day is not at hand. */
  since: number
}

/** What is not at hand of one series on one day. */
export interface LackingPart extends Pick<
  CandidateGap,
  "series" | "who" | "why"
> {
  /** Whether it can still come. The judge then waits for it before it takes the day without. */
  canCome: boolean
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
 * years is one line. A part that could still have come begins a gap of its own after
 * days on which it could not: only the first of the two needs somebody to look.
 */
export function addCandidateGaps(
  gaps: readonly CandidateGap[],
  place: number,
  parts: readonly LackingPart[]
): CandidateGap[] {
  const next = [...gaps]
  for (const { series, who, why, canCome } of parts) {
    const part = { series, who, why }
    if (wasLeftOutOn(next, place, part)) continue
    const at = next.findLastIndex(
      (gap) =>
        isSamePart(gap, part) &&
        gap.last === place - 1 &&
        (gap.waited ?? false) === canCome
    )
    const before = next[at]
    if (before) next[at] = { ...before, last: place }
    else
      next.push({
        ...part,
        first: place,
        last: place,
        ...(canCome && { waited: true }),
      })
  }
  return next
}

/**
 * Until when the UTC day `place` waits for a part that can still come. From then on the
 * day is taken without it.
 *
 * @param since `CandidateWait.since` of this day.
 */
export const candidatePartWaitsUntil = (
  part: Part,
  gaps: readonly CandidateGap[],
  place: number,
  since: number
): number =>
  wasLeftOutOn(
    gaps.filter(({ waited }) => waited),
    place - 1,
    part
  )
    ? (place + 1) * DAY + CANDIDATE_GRACE_MS
    : since + CANDIDATE_PATIENCE_MS

/** A part that a day waits for, and until when. */
export interface AwaitedPart {
  part: LackingPart
  until: number
}

/**
 * The parts that the UTC day `place` still waits for at `now`, the longest wait first.
 * Empty when the day can be taken: with everything at hand, or without what did not
 * come in time.
 *
 * @param since `CandidateWait.since` of this day.
 */
export const candidateDayWaitsFor = (
  lacking: readonly LackingPart[],
  gaps: readonly CandidateGap[],
  place: number,
  since: number,
  now: number
): AwaitedPart[] =>
  lacking
    .filter(({ canCome }) => canCome)
    .map((part) => ({
      part,
      until: candidatePartWaitsUntil(part, gaps, place, since),
    }))
    .filter(({ until }) => now < until)
    .sort((a, b) => b.until - a.until)

/**
 * The gaps that go on at the last day that the judge took and in which every day waited
 * in vain. Somebody should look: the part could have come. A part that cannot come, as
 * of a day that is set aside, is told by `candidates_list` alone.
 */
export const ongoingCandidateGaps = ({
  through,
  gaps,
}: {
  /** The midnight that ends that day. Null before the first. */
  through: number | null
  gaps: readonly CandidateGap[]
}): CandidateGap[] =>
  through === null
    ? []
    : gaps.filter(({ waited, last }) => waited && (last + 1) * DAY === through)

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
