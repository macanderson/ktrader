/**
 * How the test of each candidate rule stands, for whoever asks. The capability
 * `candidates_list` gives it to the agent, MCP, the command line and HTTP, so its names
 * are plain words.
 *
 * Everything is read from the stored tests, so the answer is what the judge last wrote
 * (`jobs/candidates.ts`). Nothing is replayed here. Whether the judge runs is not asked
 * here either: `jobsHealth` says that.
 *
 * `readCandidatesStanding` is what a reader calls. It asks who the answer is for, and
 * keeps from an agent what tells how a candidate on sealed markets stands
 * (`candidate-sealed.ts`).
 *
 * The numbers are worked out from Kalshi's prices, on ktrader's own list of candidates.
 * They are the owner's: `candidates_list` needs an account that may backtest, and its
 * test says what has to come first before a customer gets one. A result that is shown
 * to a customer or in public carries the notice of CFTC Rule 4.41 beside it
 * (`docs/platform.md`).
 */
import { candidateBar, candidateWealth } from "@ktrader/core/watch/candidate"
import {
  candidatePlanOf,
  isLeftOutFor,
  needsOf,
  repeatsOf,
} from "@ktrader/core/watch/candidate-day"
import {
  CANDIDATE_DAYS,
  findsAmong,
  ideasFoundBefore,
  wayToItsPlace,
} from "@ktrader/core/watch/candidate-judge"
import type {
  CandidateStopReason,
  JudgedCandidate,
} from "@ktrader/core/watch/candidate-judge"
import type { CandidateEntry } from "@ktrader/core/watch/candidate-list"
import type { DocumentStore } from "@ktrader/db"

import { entryCountsFrom } from "./candidate-door"
import { readCandidateList } from "./candidate-store"
import type { CandidateListRead } from "./candidate-store"
import { daysLeftOutOf, GAP_IN_WORDS } from "./candidate-gaps"
import {
  CANDIDATES_ACCEPTED,
  candidateTestsListProblem,
  dateOf,
  readCandidateTests,
  startCandidateTests,
} from "./candidate-tests"
import type { CandidateGapReason } from "./candidate-gaps"
import { candidatesShownTo, type CandidateTestsShown } from "./candidate-sealed"
import type {
  CandidateTestsRead,
  CandidateTestsRecord,
} from "./candidate-tests"
import { dayOfClose } from "./jobs/saved-days"
import type { Caller } from "./jobs/seal"

const DAY = 86_400_000

/** A stored moment as text: "2026-12-30T00:15:00.000Z". `isMoment` holds it below the year 10000. */
const isoOf = (ts: number): string => new Date(ts).toISOString()

/** Why a test has ended (`CandidateStopReason`), as a sentence. */
export const STOP_IN_WORDS: Readonly<Record<CandidateStopReason, string>> = {
  more_contracts:
    "A round held more contracts than the orders of its rule allow.",
  below_least:
    "A round fell further below its line than a round can, so the test was no longer fair.",
  no_number: "A trade of a round had no number for what it made.",
  time_over: `It did not earn its place in the ${CANDIDATE_DAYS.toString()} days that it had.`,
}

/** Said after `STOP_IN_WORDS` of a test that had earned its place. */
export const EARNED_NO_MORE =
  "The place that it had earned is no proof any more."

/** One series that keeps a candidate from taking a round. */
export interface CandidateLeftOutTold {
  series: string
  /** The first UTC day of the gap, as a date. */
  since: string
  why: CandidateGapReason
  /** `GAP_IN_WORDS`: the end of a sentence about the series. */
  inWords: string
}

/** The test of one candidate: a `JudgedCandidate` in plain words. */
export interface CandidateTestTold {
  /**
   * - `not_met`: the judge has not come to the entry. It meets an entry with the first
   *   day that it takes after the entry was written down.
   * - `running`: it takes a round wherever a market of its series counts, and has not
   *   earned its place. It is asked for it at the close of each round of its own.
   * - `earned`: it has earned its place. The test goes on, to show what the rule makes
   *   since.
   * - `ended`: it takes no round any more and can never earn a place
   *   (`CandidateStopReason`). Either its time was over without a place, or a round broke
   *   a limit that makes the test fair, so what the rounds before it said is no proof
   *   either. A place that it had earned by then stands in `earned`, and is no proof any
   *   more.
   */
  state: "not_met" | "running" | "earned" | "ended"
  /** A market counts when it opened at this moment or later: `JudgedCandidate.from`, or what the entry says while the judge has not met it (`entryCountsFrom`). */
  countsFrom: string
  /** The close of its last round. Null before the first. */
  lastRound: string | null
  /** Rounds that counted (`CandidateTest.seen`). */
  rounds: number
  /** Rounds that were no evidence and changed nothing (`CandidateTest.refused`). */
  roundsRefused: number
  /** `candidateWealth`: what a stake of 1 on the claim has become. Above 1 the rounds speak for the claim, below 1 against it. */
  wealth: number
  /**
   * The wealth that it needs for its place, with the ideas that have earned one so far
   * (`candidateBar`, `ideasFoundBefore`). For one that has earned its place: what it
   * needed at that moment. Null for one that can no longer earn it, at a place that
   * is none, and where it would tell of a sealed candidate (`candidate-sealed.ts`).
   */
  needs: number | null
  /**
   * `wayToItsPlace`: from 0 to 1, counted in doublings of the wealth. Null for one that
   * can no longer earn its place. 1 while `state` is `running`: its bar fell to its
   * wealth after its last round, and it is asked for its place when its next round
   * closes, with that round in its wealth. Null too where it would tell of a sealed
   * candidate.
   */
  wayToItsPlace: number | null
  /**
   * When it earned its place, with the numbers of that moment. Null otherwise. Three of
   * the numbers are null where they would tell of a sealed candidate.
   */
  earned: {
    at: string
    wealth: number
    needed: number | null
    /** Ideas that had earned a place before it, without the one that it repeats. */
    foundBefore: number | null
    /** Whether it was the first of its idea (`isSameIdea`). One that was not lowers the bar of no other. */
    isNewIdea: boolean | null
  } | null
  /** When its test ended, and why. Null otherwise. */
  ended: { at: string; why: CandidateStopReason; inWords: string } | null
  /**
   * UTC days on which it took no round because a series of it was left out for its
   * rule (`daysLeftOutOf`): from the day of `countsFrom` to the last day that the judge
   * took, or to the day on which its test ended. The day of `countsFrom` is counted
   * whole, also when the entry came late in it. Null for a rule that this version
   * cannot read.
   */
  daysLeftOut: number | null
  /**
   * What kept it from taking a round on the last day that the judge took. Empty when
   * nothing did, for a test that has ended, for a candidate that did not count yet on
   * that day, and for a rule that this version cannot read.
   */
  leftOutNow: CandidateLeftOutTold[]
}

export interface CandidateTestsStanding {
  /** The last UTC day that the judge took, as a date. Null before its first, and while `problem` says why nothing is shown. */
  lastDay: string | null
  /** Of all candidates that earn their place, the share that may be false in the long run (`CANDIDATES_ACCEPTED`). */
  acceptedFalseShare: number
  /** Candidates that have earned their place, copies of one idea each counted. Null while `problem` says why nothing is shown, and for an agent while a sealed candidate is on the list. */
  found: number | null
  /** Why no test is shown, in plain words. Null when they are. */
  problem: string | null
  /** The test of each entry, in the order of the list. Null while `problem` says why. */
  tests: CandidateTestTold[] | null
}

type Kept = Pick<CandidateTestsRecord, "through" | "gaps">

/** The gaps that go on at the last day that the judge took and take a round from this entry. */
function leftOutNow(
  { through, gaps }: Kept,
  plan: NonNullable<ReturnType<typeof candidatePlanOf>>
): CandidateLeftOutTold[] {
  const reads = needsOf(plan.rule)
  return gaps
    .filter(
      ({ series, who, last }) =>
        (last + 1) * DAY === through &&
        plan.series.includes(series) &&
        isLeftOutFor([who], reads)
    )
    .map(({ series, first, why }) => ({
      series,
      since: dateOf(first),
      why,
      inWords: GAP_IN_WORDS[why],
    }))
}

/** The bar as a number that JSON holds. A place that is none has a bar out of reach. */
const barOrNull = (bar: number): number | null =>
  Number.isFinite(bar) ? bar : null

/**
 * How the test of one entry stands.
 *
 * @param one What the judge keeps for it. Null while the judge has not met it.
 * @param found The ideas that count for its bar: `ideasFoundBefore`.
 */
export function candidateTestTold(
  entry: Pick<
    CandidateEntry,
    "place" | "ts" | "body" | "bodyHash" | "series" | "line"
  >,
  one: JudgedCandidate | null,
  kept: Kept,
  found: number,
  accepted: number
): CandidateTestTold {
  if (!one)
    return {
      state: "not_met",
      countsFrom: isoOf(entryCountsFrom(entry)),
      lastRound: null,
      rounds: 0,
      roundsRefused: 0,
      wealth: 1,
      needs: barOrNull(candidateBar(entry.place, found, accepted)),
      wayToItsPlace: 0,
      earned: null,
      ended: null,
      daysLeftOut: candidatePlanOf(entry) ? 0 : null,
      leftOutNow: [],
    }
  const { from, last, test, stopped, earned } = one
  const plan = candidatePlanOf(entry)
  // The last day that the judge took. Before its first, no day can have been left out.
  const lastTaken = kept.through === null ? -Infinity : kept.through / DAY - 1
  return {
    state: stopped ? "ended" : earned ? "earned" : "running",
    countsFrom: isoOf(from),
    lastRound: last === null ? null : isoOf(last),
    rounds: test.seen,
    roundsRefused: test.refused,
    wealth: candidateWealth(test),
    needs: earned
      ? earned.bar
      : stopped
        ? null
        : barOrNull(candidateBar(one.place, found, accepted)),
    wayToItsPlace: wayToItsPlace(one, found, accepted),
    earned: earned && {
      at: isoOf(earned.ts),
      wealth: earned.wealth,
      needed: earned.bar,
      foundBefore: earned.found,
      isNewIdea: earned.isNew,
    },
    ended: stopped && {
      at: isoOf(stopped.ts),
      why: stopped.why,
      inWords: [
        STOP_IN_WORDS[stopped.why],
        ...(earned ? [EARNED_NO_MORE] : []),
      ].join(" "),
    },
    daysLeftOut:
      plan &&
      daysLeftOutOf(
        kept.gaps,
        plan,
        Math.floor(from / DAY),
        stopped ? Math.min(lastTaken, dayOfClose(stopped.ts)) : lastTaken
      ),
    leftOutNow:
      plan && !stopped && kept.through !== null && from < kept.through
        ? leftOutNow(kept, plan)
        : [],
  }
}

const NOTHING_SHOWN = {
  lastDay: null,
  acceptedFalseShare: CANDIDATES_ACCEPTED,
  found: null,
  tests: null,
}

/** Why no test is shown beside a list with a problem. What is wrong with the list is the list's own sentence. */
export const LIST_COMES_FIRST =
  "No test is shown while the list of candidates has a problem. The judge takes no day until the list is put right."

/**
 * How the tests of a list stand.
 *
 * A list with a problem shows no test, as the judge judges nobody of one
 * (`runCandidates`): the tests fit a list by place and hash alone
 * (`judgedListProblem`), so an entry whose rule was changed under its hash would be
 * shown with the test of the rule that stood there before. A list that cannot be read
 * holds no entry, and would read as a list that ends before its tests.
 *
 * @param list What `readCandidateList` gave: the whole list, in its order.
 * @param read What `readCandidateTests` gave.
 */
export function candidateTestsStanding(
  { entries, problem: listProblem }: CandidateListRead,
  { record, problem }: Pick<CandidateTestsRead, "record" | "problem">
): CandidateTestsStanding {
  if (listProblem !== null)
    return { ...NOTHING_SHOWN, problem: LIST_COMES_FIRST }
  if (problem !== null) return { ...NOTHING_SHOWN, problem }
  // No document yet: the judge has met nobody.
  const kept: CandidateTestsRecord = record ?? startCandidateTests()
  // Tests that are not those of this list say nothing about its entries.
  const unfit = candidateTestsListProblem(entries, kept)
  if (unfit !== null) return { ...NOTHING_SHOWN, problem: unfit }
  const finds = findsAmong(kept.judged)
  const isRepeat = repeatsOf(
    entries.flatMap((entry) => candidatePlanOf(entry) ?? [])
  )
  return {
    lastDay: kept.through === null ? null : dateOf(kept.through / DAY - 1),
    acceptedFalseShare: kept.accepted,
    found: finds.length,
    problem: null,
    // They fit, so the test at an index is the one of the entry at that index.
    tests: entries.map((entry, at) =>
      candidateTestTold(
        entry,
        kept.judged[at] ?? null,
        kept,
        ideasFoundBefore(entry.place, finds, isRepeat).found,
        kept.accepted
      )
    ),
  }
}

export interface CandidatesStanding extends CandidateTestsShown {
  /** The whole list, and what is wrong with it: `readCandidateList`. */
  list: CandidateListRead
}

/**
 * The list and the tests of its entries as the store has them, as far as `caller` may
 * know them.
 *
 * The tests are read first. The list only grows, so a list that is read after them
 * holds every entry that they know. The other way round, a candidate that is written
 * down and met by the judge between the two reads would look like a test without an
 * entry, and nothing would be shown.
 */
export async function readCandidatesStanding(
  store: DocumentStore,
  caller: Caller
): Promise<CandidatesStanding> {
  const tests = await readCandidateTests(store)
  const list = await readCandidateList(store)
  return {
    list,
    ...candidatesShownTo(
      caller,
      candidateTestsStanding(list, tests),
      list.entries,
      tests.record
    ),
  }
}
