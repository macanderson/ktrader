import { describe, expect, it } from "vitest"

import { createRandom } from "../testing/random"
import type { Random } from "../testing/random"
import {
  addEvidence,
  isAlarm,
  runLengthFor,
  startEDetector,
} from "./e-detector"
import {
  BET_FRACTIONS,
  BET_PARTS,
  earnEvidence,
  oddsEvidence,
  roundsToSee,
  shortfallEvidence,
} from "./evidence"

const DOLLAR = 1
const QUARTER_HOUR = 15 * 60_000

/** What is expected of the evidence when each surplus comes with its chance. */
const expectedOf = (
  ways: readonly (readonly [surplus: number, chance: number])[]
): number[] =>
  BET_FRACTIONS.map((_, part) =>
    ways.reduce(
      (sum, [surplus, chance]) =>
        sum +
        chance * (shortfallEvidence(surplus, DOLLAR)?.[part] ?? Number.NaN),
      0
    )
  )

describe("evidence that a stream has fallen below its line", () => {
  it("has one part for each fraction", () => {
    expect(BET_PARTS).toBe(8)
    expect(shortfallEvidence(0.3, DOLLAR)).toHaveLength(BET_PARTS)
  })

  it("is fair on the line, speaks for the stream above it and against it below", () => {
    // A contract bought at 60 cents: it makes 40 cents or loses 60.
    for (const one of expectedOf([
      [0.4, 0.6],
      [-0.6, 0.4],
    ]))
      expect(one).toBeCloseTo(1, 12)
    for (const one of expectedOf([
      [0.4, 0.65],
      [-0.6, 0.35],
    ]))
      expect(one).toBeLessThan(1)
    for (const one of expectedOf([
      [0.4, 0.55],
      [-0.6, 0.45],
    ]))
      expect(one).toBeGreaterThan(1)
  })

  it("is never below zero, also at the largest surplus there can be", () => {
    expect(shortfallEvidence(DOLLAR, DOLLAR)).toEqual(
      BET_FRACTIONS.map((fraction) => 1 - fraction)
    )
    expect(shortfallEvidence(-3, DOLLAR)?.[0]).toBe(2.5)
    // In another unit: cents.
    expect(shortfallEvidence(-300, 100)).toEqual(shortfallEvidence(-3, DOLLAR))
  })

  it.each<[string, number, number]>([
    ["a surplus above the largest there can be", 1.01, 1],
    ["a surplus that is no number", Number.NaN, 1],
    ["an endless loss", Number.NEGATIVE_INFINITY, 1],
    ["no largest surplus", 0.5, 0],
  ])("is refused for %s", (_name, surplus, most) => {
    expect(shortfallEvidence(surplus, most)).toBeNull()
  })
})

describe("evidence that a stream earns more than its line", () => {
  // A contract bought for 81 cents with the fee: 19 cents above the line when it wins,
  // 81 below when it loses.
  const PAID = 0.81
  const expectedAt = (chance: number): number[] =>
    BET_FRACTIONS.map(
      (_, part) =>
        chance * (earnEvidence(1 - PAID, PAID)?.[part] ?? Number.NaN) +
        (1 - chance) * (earnEvidence(-PAID, PAID)?.[part] ?? Number.NaN)
    )

  it("is the evidence of a shortfall, turned around", () => {
    expect(earnEvidence(0.03, PAID)).toEqual(shortfallEvidence(-0.03, PAID))
    expect(earnEvidence(0, PAID)).toEqual(BET_FRACTIONS.map(() => 1))
  })

  it("is fair on the line, speaks for the stream above it and against it below", () => {
    for (const expected of expectedAt(PAID)) expect(expected).toBeCloseTo(1, 12)
    for (const expected of expectedAt(0.86)) expect(expected).toBeGreaterThan(1)
    for (const expected of expectedAt(0.76)) expect(expected).toBeLessThan(1)
  })

  it("keeps half of what it has in the worst round", () => {
    expect(earnEvidence(-PAID, PAID)).toEqual(
      BET_FRACTIONS.map((fraction) => 1 - fraction)
    )
  })

  it.each([
    ["a round that fell further than it can", -PAID - 0.01, PAID],
    ["a limit of nothing", 0.1, 0],
    ["a value that is no number", Number.NaN, PAID],
  ])("is no evidence for %s", (_, surplus, least) => {
    expect(earnEvidence(surplus, least)).toBeNull()
  })
})

describe("evidence that other odds fit better than ours", () => {
  it("is fair while our odds are right, whatever theirs are", () => {
    for (const ours of [0.03, 0.5, 0.81])
      for (const theirs of [0, 0.2, 0.5, 0.97, 1]) {
        const yes = oddsEvidence(ours, theirs, true) ?? []
        const no = oddsEvidence(ours, theirs, false) ?? []
        expect(yes).toHaveLength(BET_PARTS)
        yes.forEach((one, part) => {
          expect(one).toBeGreaterThanOrEqual(0)
          expect(
            ours * one + (1 - ours) * (no[part] ?? Number.NaN)
          ).toBeCloseTo(1, 12)
        })
      }
  })

  it("grows when theirs are right", () => {
    const [ours, theirs] = [0.6, 0.5]
    const yes = oddsEvidence(ours, theirs, true) ?? []
    const no = oddsEvidence(ours, theirs, false) ?? []
    yes.forEach((one, part) => {
      const growth =
        theirs * Math.log(one) + (1 - theirs) * Math.log(no[part] ?? Number.NaN)
      expect(growth).toBeGreaterThan(0)
    })
  })

  it("stakes everything on their odds in its first part", () => {
    expect(oddsEvidence(0.6, 0.45, true)?.[0]).toBeCloseTo(0.45 / 0.6, 12)
    expect(oddsEvidence(0.6, 0.45, false)?.[0]).toBeCloseTo(0.55 / 0.4, 12)
    expect(oddsEvidence(0.6, 0.6, true)).toEqual(BET_FRACTIONS.map(() => 1))
  })

  it.each<[string, number, number]>([
    ["we were sure that it happens", 1, 0.5],
    ["we were sure that it does not", 0, 0.5],
    ["our chance is no number", Number.NaN, 0.5],
    ["their chance is above 1", 0.5, 1.2],
    ["their chance is below 0", 0.5, -0.1],
  ])("is refused when %s", (_name, ours, theirs) => {
    expect(oddsEvidence(ours, theirs, true)).toBeNull()
  })
})

/**
 * One order a round of a contract at 50 cents with no fee: it makes 50 cents with the
 * chance `wins` and loses 50 otherwise. The line is zero: the rule has to make nothing or more.
 */
const order = (random: Random, wins: number): number[] | null =>
  shortfallEvidence(random.uniform() < wins ? 0.5 : -0.5, DOLLAR)

/** The rounds until the alarm, or null when it does not ring within `rounds`. */
function ringsAfter(
  random: Random,
  wins: number,
  rounds: number,
  runLength: number
): number | null {
  let detector = startEDetector(BET_PARTS)
  for (let round = 1; round <= rounds; round++) {
    detector = addEvidence(detector, order(random, wins))
    if (isAlarm(detector, runLength)) return round
  }
  return null
}

const median = (values: readonly number[]): number =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN

describe("a detector on the results of a rule", () => {
  const RUNS = 200
  const TEN_YEARS = runLengthFor(QUARTER_HOUR, 10)

  it("rarely rings while the rule makes what it has to", () => {
    // 5,000 rounds at a run length of 350,640: at most 1.4% of the runs may ring.
    const rounds = 5_000
    let rang = 0
    for (let run = 0; run < RUNS; run++)
      if (ringsAfter(createRandom(run), 0.5, rounds, TEN_YEARS) !== null) rang++
    expect(rang / RUNS).toBeLessThanOrEqual(rounds / TEN_YEARS)
  })

  it("rings after a loss of 10 cents a contract in about as many rounds as the rule of thumb says", () => {
    const thumb = roundsToSee(0.1, 0.5, TEN_YEARS)
    expect(thumb).toBe(639)
    const delays: number[] = []
    for (let run = 0; run < RUNS; run++) {
      const after = ringsAfter(
        createRandom(1_000 + run),
        0.4,
        20 * thumb,
        TEN_YEARS
      )
      if (after !== null) delays.push(after)
    }
    expect(delays).toHaveLength(RUNS)
    expect(median(delays)).toBeGreaterThan(thumb / 2)
    expect(median(delays)).toBeLessThan(thumb * 2)
  })

  it("needs thousands of rounds for a loss of 2 cents, which is why results alone are a slow sign", () => {
    // A contract at 50 cents scatters by 50 cents, and an edge is a few cents.
    expect(roundsToSee(0.02, 0.5, TEN_YEARS)).toBe(15_960)
    expect(roundsToSee(0.02, 0.5, runLengthFor(QUARTER_HOUR, 1))).toBe(13_082)
    // The price a few minutes later scatters far less, so the same loss shows far sooner there.
    expect(roundsToSee(0.02, 0.08, TEN_YEARS)).toBe(409)
    expect(roundsToSee(0, 0.5, TEN_YEARS)).toBe(Number.POSITIVE_INFINITY)
  })
})
