/**
 * What the tests of the judge of the candidates share (`../candidates.test.ts` and its
 * parts): entries written down at a made-up moment, a run at a made-up moment, the
 * tests as the pure judge gives them without a store, and stores that listen.
 * The made-up days are in `../../testing/candidate-days.ts`.
 */
import type { MarketBars } from "@ktrader/core"
import { ruleWith } from "@ktrader/core/sim/testing"
import {
  candidatePlanOf,
  judgeDay,
  repeatsOf,
} from "@ktrader/core/watch/candidate-day"
import type {
  CandidatePlan,
  SeriesDay,
} from "@ktrader/core/watch/candidate-day"
import { startJudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import type { JudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import type {
  CandidateEntry,
  CandidateWish,
} from "@ktrader/core/watch/candidate-list"
import type { DocumentStore } from "@ktrader/db"

import { candidateSeriesOf } from "../../candidate-door"
import type { CandidateDoor } from "../../candidate-door"
import { writeCandidateDown } from "../../candidate-store"
import { CANDIDATES_ACCEPTED } from "../../candidate-tests"
import type { Clock } from "../../clock"
import { ONE, WINDOW } from "../../testing/candidate-days"
import { CANDIDATES_LEASE, runCandidates } from "../candidates"
import type { CandidatesDid } from "../candidates"
import type { JobReport } from "../report"
import { clockAt } from "./scores"

export const SECOND = 1_000
export const MINUTE = 60 * SECOND
export const HOUR = 60 * MINUTE

export const LIST_DOCUMENT = "watch/candidates.json"
export const TESTS_DOCUMENT = "watch/candidate-tests.json"
export const LEASE_DOCUMENT = `jobs/leases/${CANDIDATES_LEASE}.json`

/** Buys one YES contract at once and holds it to the result. It reads none of our odds. */
export const ALWAYS = ruleWith()
/** The same on NO: another rule, so another candidate. */
export const ALWAYS_NO = ruleWith({ entry: { kind: "always", side: "no" } })
/** The same as `ALWAYS`, and stays out around scheduled news. */
export const SKIPS_NEWS = ruleWith({ filters: { skipNews: true } })
/** Buys when the odds of the nightly numbers are three cents past the price. */
export const BY_NIGHTLY = ruleWith({
  entry: { kind: "edge", minEdge: 3, odds: "model", numbers: "nightly" },
})
/** Buys when the odds of the fixed numbers, as far as they are trusted, are three cents past the price. */
export const BY_TRUST = ruleWith({
  entry: { kind: "edge", minEdge: 3, odds: "blended" },
})
/** The same with the odds of the nightly numbers and the trust in those. */
export const BY_NIGHTLY_TRUST = ruleWith({
  entry: { kind: "edge", minEdge: 3, odds: "blended", numbers: "nightly" },
})

export const wish = (
  rule: unknown,
  more: Partial<CandidateWish> = {}
): CandidateWish => ({
  rule,
  series: [ONE.series],
  line: 0,
  claim: "It makes more than nothing a contract.",
  by: { kind: "agent", id: "shepherd" },
  ...more,
})

/**
 * Opens every series that the watch does not wait with, for every rule, whether or not a
 * day of it is saved. The judge has to cope with whatever stands in the list, also with
 * an entry that the door of today would refuse (`readCandidateDoor`).
 */
const openDoor: CandidateDoor = (market, ts) => {
  const kept = candidateSeriesOf(market, ts, () => true)
  return {
    ...kept,
    open: kept.open.map((one) => ({ ...one, hasNights: true })),
  }
}

/** Writes a candidate down at the moment `ts`. Fails the test when it is refused. */
export async function writeDown(
  store: DocumentStore,
  ts: number,
  one: CandidateWish
): Promise<CandidateEntry> {
  const written = await writeCandidateDown(store, one, () => ts, openDoor)
  if (!written.ok) throw new Error(written.problem)
  return written.entry
}

/** One run of the judge at the moment `now`, with five minutes to answer. */
export function judge(
  store: DocumentStore,
  now: number | Clock,
  { signal, judged }: { signal?: AbortSignal; judged?: typeof judgeDay } = {}
): Promise<JobReport<CandidatesDid>> {
  const clock = typeof now === "number" ? clockAt(now) : now
  return runCandidates(
    {
      store,
      clock,
      deadline: clock.now() + 300 * SECOND,
      ...(signal && { signal }),
    },
    judged
  )
}

/** Judges a day as `judgeDay`, and then ends the test of the first candidate at its last round. */
export const endsTheFirst: typeof judgeDay = (...asked) =>
  judgeDay(...asked).map((one) =>
    one.place === 1 && one.last !== null && !one.stopped
      ? { ...one, stopped: { ts: one.last, why: "below_least" } }
      : one
  )

/** What a run did when it took `days` days and nothing else happened. */
export const tookDays = (days: number): CandidatesDid => ({
  state: "up_to_date",
  days,
  found: [],
  stopped: [],
  leftOut: 0,
  waitsFor: null,
  problem: null,
})

/** The markets of one series on one day, with nothing left out, no trust to hand out and no news. */
export const seriesDay = (
  series: string,
  markets: readonly MarketBars[],
  more: Partial<Pick<SeriesDay, "leftOut" | "trustIn" | "isQuiet">> = {}
): SeriesDay => ({
  series,
  lengthMs: WINDOW,
  markets,
  leftOut: [],
  trustIn: () => [],
  isQuiet: () => false,
  ...more,
})

export function planOf(entry: CandidateEntry): CandidatePlan {
  const plan = candidatePlanOf(entry)
  if (!plan) throw new Error("The rule of the entry cannot be read.")
  return plan
}

/**
 * The tests of these entries after these days, by the pure judge and without a store:
 * each day with every series of it at once, in the order of the days.
 *
 * @param start The tests before the first of the days. Without it: every entry as the judge first meets it, before any day.
 */
export const judgedByHand = (
  entries: readonly CandidateEntry[],
  days: readonly (readonly SeriesDay[])[],
  start: readonly JudgedCandidate[] = entries.map((entry) =>
    startJudgedCandidate(entry, null)
  )
): JudgedCandidate[] => {
  const plans = entries.map(planOf)
  return days.reduce<JudgedCandidate[]>(
    (judged, day) =>
      judgeDay(judged, plans, day, CANDIDATES_ACCEPTED, repeatsOf(plans)),
    [...start]
  )
}

/** What a document holds, byte for byte. Null while there is none. */
export const stored = async (
  store: DocumentStore,
  name: string
): Promise<string | null> => {
  const found = await store.read(name)
  return found && new TextDecoder().decode(found.body)
}

/** The store, and the names of everything that is read from it or listed in it, and of everything that is written or removed. */
export function listening(store: DocumentStore): {
  store: DocumentStore
  asked: string[]
  changed: string[]
} {
  const asked: string[] = []
  const changed: string[] = []
  return {
    asked,
    changed,
    store: {
      ...store,
      read(name) {
        asked.push(name)
        return store.read(name)
      },
      list(prefix, next) {
        asked.push(prefix)
        return store.list(prefix, next)
      },
      write(name, body) {
        changed.push(name)
        return store.write(name, body)
      },
      compareAndSwap(name, body, expected) {
        changed.push(name)
        return store.compareAndSwap(name, body, expected)
      },
      remove(names) {
        changed.push(...names)
        return store.remove(names)
      },
    },
  }
}

/** The saved days that were read, among the names that a listening store heard. */
export const shardsAmong = (asked: readonly string[]): string[] =>
  asked.filter((name) => name.startsWith("datasets/shards/"))
