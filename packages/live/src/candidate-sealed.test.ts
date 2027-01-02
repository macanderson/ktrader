/**
 * Tests of candidate-sealed.ts, through `readCandidatesStanding`. Each compares two stores
 * that differ in how a candidate on sealed markets stands, and in what the judge made of the
 * others because of it. To an agent they have to be one.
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

/** What the judge keeps of one candidate: its wealth now, and with what it earned its place. */
interface Kept {
  wealth: number
  /** Ideas that were found before it, where it earned its place. */
  earnedAfter?: number
  /** When it took its last round, and earned its place if it did. */
  ts?: number
  stopped?: JudgedCandidate["stopped"]
}
type Candidate = [Rule, string[], Kept | null]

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
    const { wealth, earnedAfter, ts = THROUGH - DAY, stopped = null } = kept
    return {
      ...began,
      last: ts,
      test: { parts: began.test.parts.map(() => wealth), seen: 30, refused: 0 },
      stopped,
      earned:
        earnedAfter === undefined
          ? null
          : {
              ...{ ts, wealth, found: earnedAfter, isNew: true },
              bar: bar(entry.place, earnedAfter),
            },
    }
  })
  await candidateTestsDocument.save(store, {
    ...startCandidateTests(),
    ...{ through, judged },
  })
  return readCandidatesStanding(store, caller)
}

/** The sealed candidate, which earned its place two days before the others were last asked for theirs, or has nothing. */
const sealed = (isFound: boolean): Candidate => [
  ALWAYS,
  [BITCOIN],
  isFound
    ? { wealth: 99, earnedAfter: 0, ts: THROUGH - 3 * DAY }
    : { wealth: 0.5 },
]
/** An open one at the second place as the judge keeps it: it has its place once its wealth is at the bar. */
const open = (wealth: number, isFound: boolean): Candidate => [
  ALWAYS,
  [ONE.series],
  {
    wealth,
    ...(wealth >= bar(2, isFound ? 1 : 0) && { earnedAfter: isFound ? 1 : 0 }),
  },
]

const LOW = bar(2, 1) * 0.9
const MIDDLE = (bar(2, 1) + bar(2, 0)) / 2
const HIGH = bar(2, 0) * 1.1

describe("what an agent hears beside a candidate on sealed markets", () => {
  it.each([
    ["low", LOW, "running"],
    ["middle", MIDDLE, null],
    ["high", HIGH, "earned"],
  ])(
    "is the same whether that one earned its place, at a %s wealth",
    async (_, wealth, state) => {
      const both = (caller: Caller) =>
        Promise.all(
          [true, false].map(async (isFound) =>
            JSON.stringify(
              await told(caller, [sealed(isFound), open(wealth, isFound)])
            )
          )
        )
      const [found, notFound] = await both("agent")
      expect(found).toBe(notFound)
      const [ofOwner, other] = await both("person")
      expect(ofOwner).not.toBe(other)

      const { tests, whyNoTest, ...rest } = await told("agent", [
        sealed(true),
        open(wealth, true),
      ])
      expect(rest).toMatchObject({ found: null, sealed: BARS_TELL_OF_SEALED })
      expect(tests?.[0]).toBeNull()
      expect(tests?.[1]?.state ?? null).toBe(state)
      expect(whyNoTest).toEqual([
        SEALED_WORDS,
        state === null ? TELLS_OF_SEALED : null,
      ])
    }
  )

  it("holds the wealth of an open one, and none of the numbers that follow from its bar", async () => {
    const low = await told("agent", [sealed(true), open(LOW, true)])
    expect(low.tests?.[1]).toMatchObject({
      ...{ state: "running", rounds: 30, earned: null },
      ...{ needs: null, wayToItsPlace: null },
    })
    expect(low.tests?.[1]?.wealth).toBeCloseTo(LOW, 9)
    const high = await told("agent", [sealed(true), open(HIGH, true)])
    expect(high.tests?.[1]).toMatchObject({
      ...{ needs: null, wayToItsPlace: 1 },
      earned: {
        ...{ at: new Date(THROUGH - DAY).toISOString(), wealth: HIGH },
        ...{ needed: null, foundBefore: null, isNewIdea: null },
      },
    })
  })

  it("keeps the test of a third one whose bar the kept one of the second could change", async () => {
    // The second has its place in the one world and not in the other, so the third needs less there.
    const wealth = (bar(3, 2) + bar(3, 0)) / 2
    const world = (isFound: boolean) =>
      told("agent", [
        sealed(isFound),
        open(MIDDLE, isFound),
        [ALWAYS_NO, [OTHER.series], { wealth }],
      ])
    expect(JSON.stringify(await world(true))).toBe(
      JSON.stringify(await world(false))
    )
    expect((await world(true)).whyNoTest).toEqual([
      ...[SEALED_WORDS, TELLS_OF_SEALED, TELLS_OF_SEALED],
    ])
  })

  it("keeps a test that ended for want of a place, where the lower bar would have given it one", async () => {
    const ended = (wealth: number): Candidate => [
      ALWAYS,
      [ONE.series],
      { wealth, stopped: { ts: THROUGH - DAY, why: "time_over" } },
    ]
    const stateAt = async (wealth: number) =>
      (await told("agent", [sealed(false), ended(wealth)])).tests?.[1]?.state
    expect(await stateAt(LOW)).toBe("ended")
    expect(await stateAt(MIDDLE)).toBeUndefined()
  })

  it("is everything but the number found while no market of the sealed one has counted", async () => {
    const before = OPENS - DAY
    const candidates: Candidate[] = [
      [ALWAYS, [BITCOIN], null],
      [ALWAYS, [ONE.series], { wealth: MIDDLE, ts: before - DAY }],
    ]
    const agent = await told("agent", candidates, before)
    const person = await told("person", candidates, before)
    expect(agent.tests?.[1]).toEqual(person.tests?.[1])
    expect(agent.tests?.[1]?.needs).toBe(bar(2, 0))
    expect([agent.found, person.found]).toEqual([null, 0])
  })

  it("is everything when nothing on the list is sealed, and once the seal is lifted", async () => {
    const openOnly: Candidate[] = [
      [ALWAYS, [OTHER.series], { wealth: 99, earnedAfter: 0 }],
      open(MIDDLE, false),
    ]
    const agent = await told("agent", openOnly)
    expect(agent).toEqual(await told("person", openOnly))
    expect(agent).toMatchObject({
      ...{ found: 1, sealed: null, whyNoTest: [null, null] },
    })
    const list = [sealed(true), open(MIDDLE, true)]
    const owner = await told("person", list)
    expect(owner).toMatchObject({ found: 2, sealed: null })
    seal.result = "made up"
    expect(await told("agent", list)).toEqual(owner)
  })
})
