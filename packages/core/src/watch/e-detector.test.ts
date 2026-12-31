import { describe, expect, it } from "vitest"

import { createRandom } from "../testing/random"
import {
  addEvidence,
  alarmShare,
  DOUBT_TIMES_SHORTER,
  eDetectorLevel,
  isAlarm,
  isInDoubt,
  roundEvidence,
  roundsAYear,
  runLengthFor,
  startEDetector,
} from "./e-detector"
import type { EDetector } from "./e-detector"

const QUARTER_HOUR = 15 * 60_000

/** The detector after these rounds, each with one number for its one part. */
const after = (rounds: readonly number[]): EDetector =>
  rounds.reduce(
    (detector, evidence) => addEvidence(detector, [evidence]),
    startEDetector(1)
  )

/** The largest product of the evidence since any earlier round, worked out the long way. */
const largestProduct = (rounds: readonly number[]): number =>
  Math.max(
    ...rounds.map((_, from) =>
      rounds.slice(from).reduce((product, one) => product * one, 1)
    )
  )

/** The sum of those products: the form that the proof of the guarantee is about. */
const sumOfProducts = (rounds: readonly number[]): number =>
  rounds
    .map((_, from) =>
      rounds.slice(from).reduce((product, one) => product * one, 1)
    )
    .reduce((sum, product) => sum + product, 0)

/**
 * Every way that so many rounds can go, with its chance. A round goes up with a chance
 * of 1/3. Evidence of 2 when it goes up and of 1/2 when it does not is expected to be
 * exactly 1, and so is evidence of 1/2 and of 5/4.
 */
function* everyWay(rounds: number): Generator<[boolean[], number]> {
  for (let way = 0; way < 3 ** rounds; way++) {
    const ups: boolean[] = []
    let rest = way
    for (let round = 0; round < rounds; round++) {
      // Two of the three digits stand for a round that does not go up, so every way of the digits is as likely as any other.
      ups.push(rest % 3 === 0)
      rest = Math.floor(rest / 3)
    }
    yield [ups, 1 / 3 ** rounds]
  }
}

const withIt = (up: boolean): number => (up ? 2 : 0.5)
const againstIt = (up: boolean): number => (up ? 0.5 : 1.25)

describe("the level of a part", () => {
  it("is the largest product of the evidence since any earlier round", () => {
    const random = createRandom(7)
    for (let run = 0; run < 50; run++) {
      const rounds = Array.from({ length: 40 }, () => 2 * random.uniform())
      expect(eDetectorLevel(after(rounds))).toBeCloseTo(
        largestProduct(rounds),
        9
      )
    }
  })

  it("starts over after evidence against a change, instead of carrying a debt", () => {
    expect(after([0.5, 0.5, 0.5, 3]).levels).toEqual([3])
    expect(after([3, 3, 0.1]).levels).toEqual([0.9])
    expect(after([3, 3, 0.1, 2]).levels).toEqual([2])
  })

  it("does not move without evidence", () => {
    expect(eDetectorLevel(after(Array.from({ length: 5_000 }, () => 1)))).toBe(
      1
    )
  })
})

describe("the guarantee", () => {
  it("rests on a sum that grows by one a round on average, and the level is never above it", () => {
    for (const rounds of [1, 4, 9]) {
      let expected = 0
      for (const [ups, chance] of everyWay(rounds)) {
        const evidence = ups.map(withIt)
        const sum = sumOfProducts(evidence)
        expect(eDetectorLevel(after(evidence))).toBeLessThanOrEqual(sum + 1e-9)
        expected += chance * sum
      }
      expect(expected).toBeCloseTo(rounds, 9)
    }
  })

  it("holds: a false alarm within so many rounds is no more likely than the rounds divided by the run length", () => {
    for (const [rounds, runLength] of [
      [9, 16],
      [9, 4],
      [6, 2],
    ] as const) {
      let alarm = 0
      for (const [ups, chance] of everyWay(rounds)) {
        let detector = startEDetector(1)
        let rang = false
        for (const up of ups) {
          detector = addEvidence(detector, [withIt(up)])
          rang ||= isAlarm(detector, runLength)
        }
        if (rang) alarm += chance
      }
      expect(alarm).toBeGreaterThan(0)
      expect(alarm).toBeLessThanOrEqual(rounds / runLength)
    }
  })

  it("holds for evidence that goes by the rounds before it", () => {
    // Bolder the higher the level stands. Whatever the stake is, the evidence is expected to be 1.
    const stakeAt = (level: number): number =>
      level >= 4 ? 3 : level > 1 ? 2.5 : 1.5
    const [rounds, runLength] = [9, 20]
    let alarm = 0
    for (const [ups, chance] of everyWay(rounds)) {
      let detector = startEDetector(1)
      let rang = false
      for (const up of ups) {
        const stake = stakeAt(eDetectorLevel(detector))
        detector = addEvidence(detector, [up ? stake : (3 - stake) / 2])
        rang ||= isAlarm(detector, runLength)
      }
      if (rang) alarm += chance
    }
    expect(alarm).toBeGreaterThan(0)
    expect(alarm).toBeLessThanOrEqual(rounds / runLength)
  })

  it('holds for "in doubt" with a line ten times lower: chance crosses it at most ten times as often', () => {
    expect(DOUBT_TIMES_SHORTER).toBe(10)
    for (const [rounds, runLength] of [
      [9, 160],
      [9, 40],
    ] as const) {
      let doubt = 0
      let alarm = 0
      for (const [ups, chance] of everyWay(rounds)) {
        let detector = startEDetector(1)
        let doubted = false
        let rang = false
        for (const up of ups) {
          detector = addEvidence(detector, [withIt(up)])
          doubted ||= isInDoubt(detector, runLength)
          rang ||= isAlarm(detector, runLength)
          // Whatever rings is in doubt as well: the mark never lags the alarm.
          expect(
            isAlarm(detector, runLength) && !isInDoubt(detector, runLength)
          ).toBe(false)
        }
        if (doubted) doubt += chance
        if (rang) alarm += chance
      }
      expect(doubt).toBeGreaterThan(alarm)
      expect(doubt).toBeLessThanOrEqual(
        (rounds * DOUBT_TIMES_SHORTER) / runLength
      )
      expect(alarm).toBeLessThanOrEqual(rounds / runLength)
    }
  })

  it('puts the line of "in doubt" at exactly a tenth of the run length', () => {
    expect(isInDoubt(startEDetector(1), 1_000)).toBe(false)
    expect(isInDoubt(after([99.9]), 1_000)).toBe(false)
    expect(isInDoubt(after([100]), 1_000)).toBe(true)
    expect(isInDoubt(after([1_000]), 1_000)).toBe(true)
    expect(isAlarm(after([100]), 1_000)).toBe(false)
  })

  it('has no line of its own for "in doubt" where a tenth of the run length says nothing', () => {
    // A tenth of 5 is 0.5, and a detector stands at 0.6 after evidence against a change.
    expect(isInDoubt(after([0.6]), 5)).toBe(false)
    expect(isInDoubt(after([4.9]), 5)).toBe(false)
    expect(isInDoubt(after([5]), 5)).toBe(true)
    expect(isInDoubt(after([1]), 10)).toBe(false)
    expect(isInDoubt(after([1.1]), 11)).toBe(true)
  })

  it("holds for the average of parts that bet against each other", () => {
    for (const [rounds, runLength] of [
      [9, 8],
      [9, 3],
    ] as const) {
      let alarm = 0
      for (const [ups, chance] of everyWay(rounds)) {
        let detector = startEDetector(2)
        let rang = false
        for (const up of ups) {
          detector = addEvidence(detector, [withIt(up), againstIt(up)])
          rang ||= isAlarm(detector, runLength)
        }
        if (rang) alarm += chance
      }
      expect(alarm).toBeGreaterThan(0)
      expect(alarm).toBeLessThanOrEqual(rounds / runLength)
    }
  })

  it("takes the average of its parts as its level", () => {
    const one = addEvidence(startEDetector(3), [4, 1, 0.5])
    expect(one.levels).toEqual([4, 1, 0.5])
    expect(eDetectorLevel(one)).toBeCloseTo(5.5 / 3, 12)
    const two = addEvidence(one, [2, 3, 6])
    expect(two.levels).toEqual([8, 3, 6])
    expect(eDetectorLevel(two)).toBeCloseTo(17 / 3, 12)
    expect(isAlarm(two, 5.6)).toBe(true)
    expect(isAlarm(two, 5.7)).toBe(false)
  })
})

describe("a round that cannot be used", () => {
  it.each<[string, readonly number[] | null]>([
    ["has no evidence", null],
    ["has evidence for fewer parts", [2]],
    ["has evidence for more parts", [2, 2, 2]],
    ["has evidence that is no number", [2, Number.NaN]],
    ["has endless evidence", [2, Number.POSITIVE_INFINITY]],
    ["has evidence below zero", [2, -0.001]],
  ])("is counted and moves nothing when it %s", (_name, evidence) => {
    const before = addEvidence(startEDetector(2), [3, 3])
    expect(addEvidence(before, evidence)).toEqual({
      levels: [3, 3],
      seen: 1,
      refused: 1,
    })
  })

  it("is not one with evidence of zero", () => {
    expect(addEvidence(startEDetector(2), [0, 5])).toEqual({
      levels: [0, 5],
      seen: 1,
      refused: 0,
    })
  })
})

describe("a level", () => {
  it("stays a number that can be stored, however strong the evidence", () => {
    const huge = after(Array.from({ length: 40 }, () => 1e30))
    expect(huge.levels).toEqual([Number.MAX_VALUE])
    expect(eDetectorLevel(huge)).toBe(Number.MAX_VALUE)
    expect(JSON.parse(JSON.stringify(huge))).toEqual(huge)
    const both = addEvidence(
      addEvidence(startEDetector(2), [1e308, 1e308]),
      [10, 10]
    )
    expect(Number.isFinite(eDetectorLevel(both))).toBe(true)
  })

  it("is shown as a share of the way to the alarm, counted in doublings", () => {
    expect(alarmShare(startEDetector(1), 1_024)).toBe(0)
    expect(alarmShare(after([0.25]), 1_024)).toBe(0)
    expect(alarmShare(after([32]), 1_024)).toBeCloseTo(0.5, 12)
    expect(alarmShare(after([1_024]), 1_024)).toBe(1)
    expect(alarmShare(after([1e9]), 1_024)).toBe(1)
  })
})

describe("the run length", () => {
  it("comes from how rare a false alarm has to be", () => {
    expect(roundsAYear(QUARTER_HOUR)).toBe(35_064)
    expect(runLengthFor(QUARTER_HOUR, 1)).toBe(35_064)
    expect(runLengthFor(QUARTER_HOUR, 10)).toBe(350_640)
    expect(runLengthFor(3_600_000, 2)).toBe(17_532)
  })
})

describe("the evidence of a round", () => {
  it("is the average over the places of a round, where an empty place counts 1", () => {
    expect(
      roundEvidence(
        [
          [1.6, 0.4],
          [1.2, 1],
        ],
        4,
        2
      )
    ).toEqual([1.2, 0.85])
    expect(roundEvidence([], 4, 2)).toEqual([1, 1])
    expect(roundEvidence([[3, 0]], 1, 2)).toEqual([3, 0])
  })

  it.each<[string, (readonly number[] | null)[], number]>([
    ["no place", [], 0],
    ["an entry without evidence", [[1], null], 2],
    ["an entry for other parts", [[1, 1]], 2],
    ["an entry below zero", [[-1]], 2],
  ])("is refused with %s", (_name, entries, places) => {
    expect(roundEvidence(entries, places, 1)).toBeNull()
  })

  it("counts the first entries when there are more than places", () => {
    expect(roundEvidence([[1.5], [0.5], [9]], 2, 1)).toEqual([1])
    // One that does not count spoils nothing.
    expect(roundEvidence([[1.5], [0.5], null], 2, 1)).toEqual([1])
  })

  it("does not ring for a rule that enters twice when a round goes well", () => {
    // Well: two orders with 0.5 each. Badly: one with 1.5. In turn, so nothing changes.
    // Leaving out the rounds with two would keep the bad ones alone: 1.5 to the power of 18 is over 1,000.
    let detector = startEDetector(1)
    let highest = 0
    for (let round = 0; round < 2_000; round++) {
      const entries = round % 2 === 0 ? [[0.5], [0.5]] : [[1.5]]
      detector = addEvidence(detector, roundEvidence(entries, 1, 1))
      highest = Math.max(highest, eDetectorLevel(detector))
    }
    expect(detector).toMatchObject({ seen: 2_000, refused: 0 })
    expect(highest).toBeLessThan(2)
  })

  it("stays fair for a rule that buys again when its first order looks good, which an average over the entries does not", () => {
    // A first order with fair evidence: 0.5 when it goes well, 1.5 when it does not.
    // When it goes well the rule sends nine more orders, each with fair evidence, here
    // at its expected 1. Both ways are equally likely.
    const well = [[0.5], ...Array.from({ length: 9 }, () => [1])]
    const badly = [[1.5]]
    const fixed = (entries: number[][]): number =>
      roundEvidence(entries, 10, 1)?.[0] ?? Number.NaN
    const overEntries = (entries: number[][]): number =>
      entries.reduce((sum, [one = 0]) => sum + one, 0) / entries.length
    expect((fixed(well) + fixed(badly)) / 2).toBeCloseTo(1, 12)
    expect((overEntries(well) + overEntries(badly)) / 2).toBeCloseTo(1.225, 12)
  })
})
