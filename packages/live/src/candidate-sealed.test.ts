/**
 * Tests of candidate-sealed.ts, through `readCandidatesStanding`. To an agent two stores are one
 * when they differ in how a candidate on sealed markets did, and in what the judge made of the
 * others because of it.
 */
import type { Rule } from "@ktrader/core"
import { candidateBar } from "@ktrader/core/watch/candidate"
import { startJudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import type { JudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import { BITCOIN_15M } from "@ktrader/kalshi/coins"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { entryCountsFrom } from "./candidate-door"
import { BARS_TELL_OF_SEALED, TELLS_OF_SEALED } from "./candidate-sealed"
import { readCandidatesStanding } from "./candidate-standing"
import { readCandidateList } from "./candidate-store"
import {
  CANDIDATES_ACCEPTED,
  candidateTestsDocument,
  startCandidateTests,
} from "./candidate-tests"
import { type Caller, SEALED_WORDS } from "./jobs/seal"
import {
  ALWAYS,
  ALWAYS_NO,
  MINUTE,
  wish,
  writeDown,
} from "./jobs/testing/candidates"
import { blobLike } from "./jobs/testing/market"
import { momentOf, ONE, OTHER } from "./testing/candidate-days"
import { writeSealedWorlds } from "./testing/sealed-worlds"

const seal = vi.hoisted(() => ({ result: null as string | null }))
vi.mock("./jobs/seal-lifted", () => ({
  get JANUARY_TEST_RESULT() {
    return seal.result
  },
}))
beforeEach(() => void (seal.result = null))

const DAY = 86_400_000
const BITCOIN = BITCOIN_15M.series
/** The sealed series counts from 18 January 2027 on (`seriesCountsFrom`), so until then nobody can have earned a place on it. */
const OPENS = Date.UTC(2027, 0, 18)
const THROUGH = OPENS + 9 * DAY

/** What the judge keeps of one candidate that took rounds. */
interface Kept {
  /** The close of its last round. */
  last: number
  /** When it earned its place. */
  earnedTs?: number
  stopped?: JudgedCandidate["stopped"]
}
type Candidate = [Rule, string[], Kept | null]

const WEALTH = 50
const bar = (place: number, found: number): number =>
  candidateBar(place, found, CANDIDATES_ACCEPTED)

/** Everything that `caller` is told of these candidates, in the order of their places. */
async function told(
  caller: Caller,
  candidates: readonly Candidate[],
  through: number = THROUGH
) {
  const store = blobLike()
  for (const [at, [rule, series]] of candidates.entries())
    await writeDown(store, momentOf(0) + at * MINUTE, wish(rule, { series }))
  const { entries } = await readCandidateList(store)
  const judged = entries.map((entry, at): JudgedCandidate => {
    const began = startJudgedCandidate(entry, entryCountsFrom(entry))
    const kept = candidates[at]?.[2]
    if (!kept) return began
    const { last, earnedTs: ts, stopped = null } = kept
    const parts = began.test.parts.map(() => WEALTH)
    const found = { found: 0, isNew: true, wealth: 99, bar: bar(at + 1, 0) }
    return {
      ...{ ...began, last, stopped, test: { parts, seen: 30, refused: 0 } },
      earned: ts === undefined ? null : { ts, ...found },
    }
  })
  await candidateTestsDocument.save(store, {
    ...startCandidateTests(),
    ...{ through, judged },
  })
  return readCandidatesStanding(store, caller)
}

const SEALED: Candidate = [ALWAYS, [BITCOIN], { last: THROUGH - DAY }]
const open = (kept: Kept | null): Candidate => [ALWAYS, [ONE.series], kept]

it("tells an agent the same of worlds that differ in the sealed rounds alone, whatever the list", async () => {
  const seen = { differ: 0, whole: 0, bare: 0, kept: 0 }
  for (let seed = 1; seed <= 150; seed++) {
    const stores = [blobLike(), blobLike()]
    await writeSealedWorlds(stores, { seed })
    const inBoth = (caller: Caller) =>
      Promise.all(stores.map((store) => readCandidatesStanding(store, caller)))
    const [agent, other] = await inBoth("agent")
    expect(JSON.stringify(agent), `seed ${seed.toString()}`).toBe(
      JSON.stringify(other)
    )
    const [owner, others] = await inBoth("person")
    expect(owner?.problem).toBeNull()
    if (JSON.stringify(owner) !== JSON.stringify(others)) seen.differ++
    for (const [at, test] of (agent?.tests ?? []).entries())
      if (test) seen[test.needs === null ? "bare" : "whole"]++
      else if (agent?.whyNoTest[at] === TELLS_OF_SEALED) seen.kept++
  }
  // None of these is worth much where a part of it never comes up.
  expect(seen.differ).toBeGreaterThan(120)
  for (const part of ["whole", "bare", "kept"] as const)
    expect(seen[part], part).toBeGreaterThan(5)
})

describe("what an agent hears of an open candidate beside one on sealed markets", () => {
  it("is nothing once it took a round that the sealed one could have changed", async () => {
    const after = { last: OPENS + 1 }
    for (const kept of [
      after,
      { ...after, earnedTs: OPENS + 1 },
      { ...after, stopped: { ts: OPENS + 1, why: "below_least" } } as const,
    ]) {
      const agent = await told("agent", [SEALED, open(kept)])
      expect(agent).toMatchObject({
        ...{ found: null, sealed: BARS_TELL_OF_SEALED, tests: [null, null] },
        whyNoTest: [SEALED_WORDS, TELLS_OF_SEALED],
      })
    }
  })

  it("is all but its bar of today, where its last round came before", async () => {
    const candidates = [
      SEALED,
      open({ last: OPENS }),
      // It counts, and no round of it has come.
      [ALWAYS_NO, [OTHER.series], null] satisfies Candidate,
      // Kept itself, and it counted weeks before. It opens nothing for the others.
      [ALWAYS, [OTHER.series], { last: OPENS + 1 }] satisfies Candidate,
    ]
    const agent = await told("agent", candidates)
    const person = await told("person", candidates)
    expect(agent.whyNoTest).toEqual([SEALED_WORDS, null, null, TELLS_OF_SEALED])
    for (const at of [1, 2]) {
      expect(person.tests?.[at]?.needs).toBe(bar(at + 1, 0))
      expect(agent.tests?.[at]).toEqual({
        ...person.tests?.[at],
        ...{ needs: null, wayToItsPlace: null },
      })
    }
  })

  it("is the place that it had earned before, with every number of that moment", async () => {
    const candidates = [SEALED, open({ last: THROUGH - DAY, earnedTs: OPENS })]
    const agent = await told("agent", candidates)
    expect(agent.tests?.[1]).toEqual(
      (await told("person", candidates)).tests?.[1]
    )
    expect(agent.tests?.[1]).toMatchObject({
      ...{ state: "earned", needs: bar(2, 0), wayToItsPlace: 1 },
      earned: { needed: bar(2, 0), foundBefore: 0, isNewIdea: true },
    })
    expect(agent.found).toBeNull()
  })

  it("is everything until the judge took a day on which a sealed market counted", async () => {
    const candidates: Candidate[] = [
      [ALWAYS, [BITCOIN], null],
      open({ last: OPENS - DAY }),
      [ALWAYS_NO, [OTHER.series], { last: OPENS - DAY, earnedTs: OPENS - DAY }],
    ]
    const { tests, ...agent } = await told("agent", candidates, OPENS)
    const person = await told("person", candidates, OPENS)
    expect(tests).toEqual([null, ...(person.tests?.slice(1) ?? [])])
    expect(agent).toMatchObject({
      ...{ found: 1, sealed: null, whyNoTest: [SEALED_WORDS, null, null] },
    })
  })

  it("is everything when nothing on the list is sealed, and once the seal is lifted", async () => {
    const kept = { last: THROUGH - DAY }
    const openOnly: Candidate[] = [
      [ALWAYS, [OTHER.series], { ...kept, earnedTs: THROUGH - DAY }],
      open(kept),
    ]
    const agent = await told("agent", openOnly)
    expect(agent).toEqual(await told("person", openOnly))
    expect(agent).toMatchObject({
      ...{ found: 1, sealed: null, whyNoTest: [null, null] },
    })
    const list = [SEALED, open(kept)]
    const owner = await told("person", list)
    expect(owner).toMatchObject({ found: 0, sealed: null })
    seal.result = "made up"
    expect(await told("agent", list)).toEqual(owner)
  })
})
