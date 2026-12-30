import { describe, expect, it } from "vitest"

import { createRandom } from "../testing/random"
import {
  addToCandidateTest,
  candidateBar,
  candidateShare,
  candidateWealth,
  startCandidateTest,
} from "./candidate"
import type { CandidateTest } from "./candidate"
import { ideasFoundBefore } from "./candidate-judge"
import type { CandidateFind, IsRepeat } from "./candidate-judge"
import { addEvidence, eDetectorLevel, startEDetector } from "./e-detector"
import { BET_PARTS, earnEvidence, roundsToSee } from "./evidence"

/** What the shares of the first `places` candidates sum to. It is below 1 for every list. */
const shareSpent = (places: number): number =>
  1 - Math.LN2 / Math.log(places + 2)

const isAtItsBar = (
  test: CandidateTest,
  place: number,
  found: number,
  accepted: number
): boolean => candidateWealth(test) >= candidateBar(place, found, accepted)

describe("the share of the budget that a candidate gets", () => {
  it("falls from place to place and is never zero", () => {
    for (let place = 1; place <= 2_000; place++) {
      expect(candidateShare(place)).toBeGreaterThan(0)
      expect(candidateShare(place + 1)).toBeLessThan(candidateShare(place))
    }
  })

  it.each([1, 2, 10, 100, 5_000])(
    "sums to 1 less log 2 over log (places + 2) over the first %i places",
    (places) => {
      let sum = 0
      for (let place = 1; place <= places; place++) sum += candidateShare(place)
      expect(sum).toBeCloseTo(shareSpent(places), 12)
    }
  )

  it("never sums to more than 1, however long the list gets", () => {
    expect(shareSpent(1)).toBeCloseTo(1 - Math.LN2 / Math.log(3), 15)
    expect(shareSpent(1_000)).toBeCloseTo(0.8997, 4)
    expect(shareSpent(1e15)).toBeLessThan(1)
  })

  it("gives the first candidate 37%, the tenth 1% and the thousandth still something", () => {
    expect(candidateShare(1)).toBeCloseTo(0.369070246, 9)
    expect(candidateShare(10)).toBeCloseTo(0.010121881, 9)
    expect(candidateShare(1_000)).toBeCloseTo(1.44982e-5, 9)
  })

  it("keeps its digits at very high places", () => {
    const place = 1e12
    const about = Math.LN2 / (place * Math.log(place) ** 2)
    expect(candidateShare(place) / about).toBeCloseTo(1, 9)
  })

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "is nothing for the place %s, which is none",
    (place) => {
      expect(candidateShare(place)).toBe(0)
    }
  )
})

describe("the bar that a candidate has to reach", () => {
  it("is 1 over the accepted share times its own share, for the first one", () => {
    expect(candidateBar(1, 0, 0.1)).toBeCloseTo(27.0951, 4)
    expect(candidateBar(1, 0, 0.1)).toBe(1 / (0.1 * candidateShare(1)))
  })

  it("falls as others are found before it", () => {
    expect(candidateBar(5, 3, 0.1)).toBeCloseTo(candidateBar(5, 0, 0.1) / 4, 9)
  })

  it("never falls below what one test alone needs, however many are found", () => {
    // Two found before the first place: 1 / (0.1 × its share × 3) would be about 9.
    expect(1 / (0.1 * candidateShare(1) * 3)).toBeLessThan(10)
    expect(candidateBar(1, 2, 0.1)).toBe(10)
    expect(candidateBar(1, 1, 0.1)).toBeGreaterThan(10)
    for (const found of [30, 1_000, 1e9, Number.MAX_VALUE])
      for (const place of [1, 2, 40]) {
        expect(candidateBar(place, found, 0.1)).toBeGreaterThanOrEqual(10)
        expect(candidateBar(place, found, 0.2)).toBeGreaterThanOrEqual(5)
      }

    // So a candidate without evidence, or with evidence against it, never earns its place.
    const even = startCandidateTest(4)
    const against = addToCandidateTest(even, [0.5, 0.5, 0.5, 0.5])
    const almost: CandidateTest = { parts: [9.99], seen: 40, refused: 0 }
    const there: CandidateTest = { parts: [10], seen: 40, refused: 0 }
    for (const found of [0, 30, 1e9]) {
      expect(isAtItsBar(even, 1, found, 0.1)).toBe(false)
      expect(isAtItsBar(against, 1, found, 0.1)).toBe(false)
      expect(isAtItsBar(almost, 1, found, 0.1)).toBe(false)
    }
    expect(isAtItsBar(there, 1, 0, 0.1)).toBe(false)
    expect(isAtItsBar(there, 1, 2, 0.1)).toBe(true)
  })

  it("rises with the place, and costs the thousandth about four times the rounds of the first", () => {
    const first = roundsToSee(0.02, 0.45, candidateBar(1, 0, 0.1))
    const late = roundsToSee(0.02, 0.45, candidateBar(1_000, 0, 0.1))
    expect(first).toBe(3_341)
    expect(late / first).toBeGreaterThan(3.9)
    expect(late / first).toBeLessThan(4.2)
  })

  it.each([
    ["no place", 0, 0, 0.1],
    ["a place that is no whole number", 2.5, 0, 0.1],
    ["nothing accepted", 1, 0, 0],
    ["everything accepted", 1, 0, 1],
    ["an accepted share that is no number", 1, 0, Number.NaN],
    ["a count below zero", 1, -1, 0.1],
    ["a count that is no number", 1, Number.NaN, 0.1],
  ])("is out of reach with %s", (_, place, found, accepted) => {
    expect(candidateBar(place, found, accepted)).toBe(Number.POSITIVE_INFINITY)
    const rich: CandidateTest = {
      parts: [Number.MAX_VALUE],
      seen: 1,
      refused: 0,
    }
    expect(isAtItsBar(rich, place, found, accepted)).toBe(false)
  })
})

describe("the wealth of a candidate", () => {
  it("starts at 1 in every part and multiplies", () => {
    const start = startCandidateTest(2)
    expect(start).toEqual({ parts: [1, 1], seen: 0, refused: 0 })
    expect(candidateWealth(start)).toBe(1)
    const one = addToCandidateTest(start, [2, 0.5])
    expect(one).toEqual({ parts: [2, 0.5], seen: 1, refused: 0 })
    expect(candidateWealth(one)).toBe(1.25)
    expect(start.parts).toEqual([1, 1])
  })

  it("is never set back, where the level of a detector is", () => {
    let test = startCandidateTest(1)
    let detector = startEDetector(1)
    for (const evidence of [[0.25], [4], [4]]) {
      test = addToCandidateTest(test, evidence)
      detector = addEvidence(detector, evidence)
    }
    expect(candidateWealth(test)).toBe(4)
    expect(eDetectorLevel(detector)).toBe(16)
  })

  it("does not come back from nothing", () => {
    let test = addToCandidateTest(startCandidateTest(1), [0])
    test = addToCandidateTest(test, [1_000])
    expect(candidateWealth(test)).toBe(0)
  })

  it.each([
    ["null", null],
    ["the wrong number of parts", [1]],
    ["a part that is no number", [1, Number.NaN]],
    ["a part below zero", [1, -0.1]],
    ["a part without end", [1, Number.POSITIVE_INFINITY]],
  ])("refuses %s, counts it and changes nothing", (_, evidence) => {
    const before = addToCandidateTest(startCandidateTest(2), [3, 2])
    const after = addToCandidateTest(before, evidence)
    expect(after).toEqual({ parts: [3, 2], seen: 1, refused: 1 })
  })

  it("stays a number that can be stored, however far it grows", () => {
    let test = startCandidateTest(1)
    for (let round = 0; round < 10; round++)
      test = addToCandidateTest(test, [1e300])
    expect(candidateWealth(test)).toBe(Number.MAX_VALUE)
    expect(JSON.parse(JSON.stringify(test))).toEqual(test)
  })
})

/**
 * One run of the rule on made-up rounds. `rounds[round][candidate]` is the evidence, and
 * the candidate at index i has place i + 1. A candidate stops collecting once it has
 * earned its place. Within a round the candidates are looked at again after each
 * finding, because a new idea lowers the bar of the others.
 */
function run(
  rounds: readonly (readonly (readonly number[])[])[],
  accepted: number,
  isRepeat: IsRepeat = () => false
): { found: number[]; wealthWhenFound: Map<number, number>; last: number[] } {
  const many = rounds[0]?.length ?? 0
  const parts = rounds[0]?.[0]?.length ?? 1
  const tests = Array.from({ length: many }, () => startCandidateTest(parts))
  const finds: CandidateFind[] = []
  const found: number[] = []
  const wealthWhenFound = new Map<number, number>()
  for (const round of rounds) {
    round.forEach((evidence, index) => {
      const test = tests[index]
      if (test && !found.includes(index))
        tests[index] = addToCandidateTest(test, evidence)
    })
    for (let again = true; again;) {
      again = false
      tests.forEach((test, index) => {
        if (found.includes(index)) return
        const place = index + 1
        const before = ideasFoundBefore(place, finds, isRepeat)
        if (!isAtItsBar(test, place, before.found, accepted)) return
        wealthWhenFound.set(index, candidateWealth(test))
        finds.push({ place, isNew: before.isNew })
        found.push(index)
        again = true
      })
    }
  }
  return { found, wealthWhenFound, last: tests.map(candidateWealth) }
}

/** Every way that `coins` fair coins can fall in each of `rounds` rounds. */
function* everyPath(coins: number, rounds: number): Generator<boolean[][]> {
  const bits = coins * rounds
  for (let code = 0; code < 2 ** bits; code++)
    yield Array.from({ length: rounds }, (_, round) =>
      Array.from(
        { length: coins },
        (_, coin) => ((code >> (round * coins + coin)) & 1) === 1
      )
    )
}

const ALL_OR_NOTHING = (heads: boolean): number[] => [heads ? 2 : 0]

describe("the guarantee, counted on every path of a small world", () => {
  const ACCEPTED = 0.2
  const ROUNDS = 7

  // Candidate 1 has an edge: its evidence is 2 in every round. Candidates 2 and 3 have
  // none: each stakes everything on a fair coin, round after round.
  const worlds: [string, number, (coins: boolean[]) => number[][]][] = [
    [
      "when the two without an edge bet on the same coin",
      1,
      ([coin = false]) => [[2], ALL_OR_NOTHING(coin), ALL_OR_NOTHING(coin)],
    ],
    [
      "when each of them has its own coin",
      2,
      ([one = false, two = false]) => [
        [2],
        ALL_OR_NOTHING(one),
        ALL_OR_NOTHING(two),
      ],
    ],
    [
      "when they bet against each other",
      1,
      ([coin = false]) => [[2], ALL_OR_NOTHING(coin), ALL_OR_NOTHING(!coin)],
    ],
  ]

  it.each(worlds)(
    "keeps the share of false ones among the found below what was accepted, %s",
    (_, coins, evidenceOf) => {
      const FALSE_ONES = [1, 2]
      let paths = 0
      let falseShare = 0
      const wealth = [0, 0, 0]
      for (const path of everyPath(coins, ROUNDS)) {
        const { found, wealthWhenFound, last } = run(
          path.map(evidenceOf),
          ACCEPTED
        )
        const falseFound = found.filter((index) => FALSE_ONES.includes(index))
        const share = falseFound.length / Math.max(found.length, 1)
        // The line of the proof, which holds on every single path.
        const limit = falseFound.reduce(
          (sum, index) =>
            sum +
            ACCEPTED *
              candidateShare(index + 1) *
              (wealthWhenFound.get(index) ?? 0),
          0
        )
        expect(share).toBeLessThanOrEqual(limit + 1e-12)
        paths++
        falseShare += share
        for (const index of FALSE_ONES)
          wealth[index] =
            (wealth[index] ?? 0) +
            (wealthWhenFound.get(index) ?? last[index] ?? 0)
        // The candidate with the edge has 16 after four rounds, and its bar is 13.5.
        expect(found[0]).toBe(0)
      }
      // A fair wealth is 1 on average at the moment it is stopped.
      for (const index of FALSE_ONES)
        expect((wealth[index] ?? 0) / paths).toBeCloseTo(1, 12)
      expect(falseShare / paths).toBeLessThanOrEqual(
        ACCEPTED * (candidateShare(2) + candidateShare(3))
      )
    }
  )

  it("keeps it below what was accepted of the ideas, when a rule that earns is entered three times", () => {
    // Candidates 1 to 3 are one rule with an edge. 4 and 5 have none.
    const FALSE_ONES = [3, 4]
    const ideaOf = (index: number): number => (index < 3 ? 0 : index)
    const isRepeat: IsRepeat = (place, other) =>
      ideaOf(place - 1) === ideaOf(other - 1)
    let paths = 0
    let falseShare = 0
    let withFalse = 0
    for (const path of everyPath(2, ROUNDS)) {
      const { found, wealthWhenFound } = run(
        path.map(([one = false, two = false]) => [
          [2],
          [2],
          [2],
          ALL_OR_NOTHING(one),
          ALL_OR_NOTHING(two),
        ]),
        ACCEPTED,
        isRepeat
      )
      const falseFound = found.filter((index) => FALSE_ONES.includes(index))
      const share =
        falseFound.length / Math.max(new Set(found.map(ideaOf)).size, 1)
      const limit = falseFound.reduce(
        (sum, index) =>
          sum +
          ACCEPTED *
            candidateShare(index + 1) *
            (wealthWhenFound.get(index) ?? 0),
        0
      )
      // With each copy counted, the path on which candidate 4 wins every time breaks this.
      expect(share).toBeLessThanOrEqual(limit + 1e-12)
      expect(found).toEqual(expect.arrayContaining([0, 1, 2]))
      paths++
      falseShare += share
      if (falseFound.length > 0) withFalse++
    }
    expect(withFalse).toBeGreaterThan(0)
    expect(falseShare / paths).toBeLessThanOrEqual(
      ACCEPTED * (candidateShare(4) + candidateShare(5))
    )
  })

  it("finds a false one on some path, so the count above is not empty", () => {
    const heads = Array.from({ length: ROUNDS }, () => [
      [2],
      ALL_OR_NOTHING(true),
      ALL_OR_NOTHING(true),
    ])
    const { found } = run(heads, ACCEPTED)
    expect(found).toEqual([0, 1, 2])
  })

  it("rarely finds anything when no candidate has an edge", () => {
    let paths = 0
    let any = 0
    for (const path of everyPath(1, 9)) {
      const { found } = run(
        path.map(([coin = false]) => [
          ALL_OR_NOTHING(coin),
          ALL_OR_NOTHING(coin),
          ALL_OR_NOTHING(coin),
        ]),
        ACCEPTED
      )
      paths++
      if (found.length > 0) any++
    }
    // With nothing true, every finding is false: the chance of any finding is the limit.
    expect(any / paths).toBeLessThanOrEqual(ACCEPTED)
    expect(any).toBeGreaterThan(0)
  })
})

describe("a search among rules that share every result", () => {
  // Every candidate buys the same contract for 81 cents with the fee, in every round, and
  // one draw decides them all. 25 candidates win 81 times in 100, which is their line.
  // Five win 86 times in 100: an edge of 5 cents a contract.
  const ACCEPTED = 0.1
  const PAID = 0.81
  const WITH_AN_EDGE = [2, 8, 14, 20, 26]
  const MANY = 30
  const ROUNDS = 3_000
  const RUNS = 40

  it("finds those with an edge and almost none of the others", () => {
    const random = createRandom(20261230)
    let falseShare = 0
    let trueFound = 0
    let falseFound = 0
    for (let one = 0; one < RUNS; one++) {
      const rounds = Array.from({ length: ROUNDS }, () => {
        const draw = random.uniform()
        return Array.from({ length: MANY }, (_, index) => {
          const won = draw < (WITH_AN_EDGE.includes(index) ? 0.86 : 0.81)
          return earnEvidence((won ? 1 : 0) - PAID, PAID) ?? []
        })
      })
      const { found } = run(rounds, ACCEPTED)
      const wrong = found.filter((index) => !WITH_AN_EDGE.includes(index))
      falseShare += wrong.length / Math.max(found.length, 1)
      falseFound += wrong.length
      trueFound += found.length - wrong.length
    }
    expect(falseShare / RUNS).toBeLessThanOrEqual(ACCEPTED)
    expect(trueFound / (RUNS * WITH_AN_EDGE.length)).toBeGreaterThan(0.9)
    expect(falseFound).toBeLessThanOrEqual(RUNS)
  })

  it("has one part of evidence for each fraction", () => {
    expect(earnEvidence(0.19, PAID)).toHaveLength(BET_PARTS)
  })
})
