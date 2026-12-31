import { describe, expect, it } from "vitest"

import { createRandom } from "../testing/random"
import type { Random } from "../testing/random"
import {
  addEvidence,
  eDetectorLevel,
  isAlarm,
  runLengthFor,
  startEDetector,
} from "./e-detector"
import {
  BET_FRACTIONS,
  BET_PARTS,
  earnEvidence,
  oddsEvidence,
  oddsRoundsToSee,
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
    ["a surplus that is no number", Number.NaN, 1],
    ["an endless loss", Number.NEGATIVE_INFINITY, 1],
    ["no largest surplus", 0.5, 0],
  ])("is refused for %s", (_name, surplus, most) => {
    expect(shortfallEvidence(surplus, most)).toBeNull()
  })
})

describe("a surplus above the largest there was said to be", () => {
  it("counts, and no bet falls below zero", () => {
    expect(shortfallEvidence(2, 1)).toEqual(
      BET_FRACTIONS.map((fraction) => 1 - 2 * fraction)
    )
    expect(shortfallEvidence(3, 1)?.slice(0, 2)).toEqual([0, 0.25])
  })

  it("is fair up to twice that limit and no longer beyond it", () => {
    // Each stream is worth nothing on average, so fair evidence is expected to be 1.
    for (const one of expectedOf([
      [2 * DOLLAR, 1 / 3],
      [-DOLLAR, 2 / 3],
    ]))
      expect(one).toBeCloseTo(1, 12)
    const [largest, ...others] = expectedOf([
      [3 * DOLLAR, 1 / 4],
      [-DOLLAR, 3 / 4],
    ])
    expect(largest).toBeCloseTo(1.125, 12)
    for (const one of others) expect(one).toBeCloseTo(1, 12)
  })

  it("lets a detector stay silent on a stream above its line", () => {
    // +3 and -1 in turn: 1 a round. Without the rounds of +3 the alarm would ring within 50 rounds.
    let detector = startEDetector(BET_PARTS)
    let highest = 0
    for (let round = 0; round < 2_000; round++) {
      detector = addEvidence(
        detector,
        shortfallEvidence(round % 2 === 0 ? 3 : -1, 1)
      )
      highest = Math.max(highest, eDetectorLevel(detector))
    }
    expect(detector).toMatchObject({ seen: 2_000, refused: 0 })
    expect(highest).toBeLessThan(2)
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

describe("evidence that our odds say more than the results hold", () => {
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
    for (const runLength of [1, 0.5, 0, Number.NaN])
      expect(roundsToSee(0.02, 0.5, runLength)).toBe(Number.POSITIVE_INFINITY)
  })
})

/** How many made-up streams each case below has. */
const STREAMS = 20
const SIX_YEARS = runLengthFor(QUARTER_HOUR, 6)

/**
 * The rounds to the alarm of each of `STREAMS` made-up streams that rang within `rounds`,
 * at six years. A round happens with the chance `truth`.
 */
function ringsOf(
  evidence: (happened: boolean, round: number) => number[] | null,
  truth: number,
  rounds: number
): number[] {
  const after: number[] = []
  for (let stream = 0; stream < STREAMS; stream++) {
    const random = createRandom(stream)
    let detector = startEDetector(BET_PARTS)
    for (let round = 1; round <= rounds; round++) {
      detector = addEvidence(
        detector,
        evidence(random.uniform() < truth, round)
      )
      if (!isAlarm(detector, SIX_YEARS)) continue
      after.push(round)
      break
    }
  }
  return after
}

describe("what a detector on our odds against theirs rings on", () => {
  // We say 60% and the price says 50%, on every round.
  const [OURS, THEIRS] = [0.6, 0.5]
  const ROUNDS = 30_000
  const odds = (happened: boolean): number[] | null =>
    oddsEvidence(OURS, THEIRS, happened)
  /** How much nearer our odds were than theirs, as squared errors: a stream with the line 0. */
  const squaredErrors = (happened: boolean): number[] | null => {
    const result = happened ? 1 : 0
    return shortfallEvidence((THEIRS - result) ** 2 - (OURS - result) ** 2, 1)
  }

  it("never rings while our odds are right, or while the truth lies beyond them", () => {
    expect(ringsOf(odds, OURS, ROUNDS)).toEqual([])
    expect(ringsOf(odds, 0.62, ROUNDS)).toEqual([])
  })

  it("rings while our odds are the nearer of the two, as surely as when theirs are right, only later", () => {
    // A truth of 56% lies four points from ours and six from theirs.
    const whileNearer = ringsOf(odds, 0.56, ROUNDS)
    const whileTheirsAreRight = ringsOf(odds, THEIRS, ROUNDS)
    expect(whileNearer).toHaveLength(STREAMS)
    expect(whileTheirsAreRight).toHaveLength(STREAMS)
    expect(median(whileNearer)).toBeGreaterThan(3 * median(whileTheirsAreRight))
  })

  it("rings about when the rule of thumb says, which asks only how far the truth is from our odds", () => {
    for (const truth of [0.56, THEIRS]) {
      const thumb = roundsToSee(
        OURS - truth,
        Math.sqrt(truth * (1 - truth)),
        SIX_YEARS
      )
      const after = median(ringsOf(odds, truth, ROUNDS))
      expect(after).toBeGreaterThan(thumb / 2)
      expect(after).toBeLessThan(thumb * 2)
    }
  })

  it("is not the sign for which odds fit better: squared errors are, and they take longer", () => {
    expect(ringsOf(squaredErrors, 0.56, ROUNDS)).toEqual([])
    const whileTheirsAreRight = ringsOf(squaredErrors, THEIRS, ROUNDS)
    expect(whileTheirsAreRight).toHaveLength(STREAMS)
    const times =
      median(whileTheirsAreRight) / median(ringsOf(odds, THEIRS, ROUNDS))
    expect(times).toBeGreaterThan(4)
    expect(times).toBeLessThan(8)
  })
})

describe("how soon results can show that an edge is gone", () => {
  const DAY = 96 // rounds of 15 minutes

  it("follows from how far our odds lie from the price, before any result", () => {
    const at = (points: number): number =>
      oddsRoundsToSee([{ ours: 0.5 + points / 100, theirs: 0.5 }], SIX_YEARS)
    expect(at(10)).toBe(601)
    expect(at(3)).toBe(6_798)
    expect(at(1)).toBe(61_272)
    // Six days, ten weeks and almost two years of 15-minute markets.
    expect(at(10) / DAY).toBeLessThan(7)
    expect(at(3) / DAY).toBeGreaterThan(70)
    expect(at(1) / DAY).toBeGreaterThan(600)
  })

  it("is the rule of thumb near even odds", () => {
    for (const ours of [0.6, 0.53, 0.45]) {
      const thumb = roundsToSee(Math.abs(ours - 0.5), 0.5, SIX_YEARS)
      const exact = oddsRoundsToSee([{ ours, theirs: 0.5 }], SIX_YEARS)
      expect(Math.abs(exact / thumb - 1)).toBeLessThan(0.03)
    }
  })

  it("adds up what each round tells, so the few rounds where the odds differ most count most", () => {
    const far = { ours: 0.6, theirs: 0.5 }
    const near = { ours: 0.51, theirs: 0.5 }
    const mixed = [far, ...Array.from({ length: 9 }, () => near)]
    expect(oddsRoundsToSee(mixed, SIX_YEARS)).toBe(5_519)
    // One round in ten at ten points tells more than the other nine together.
    expect(oddsRoundsToSee(mixed, SIX_YEARS)).toBeLessThan(
      2 * 10 * oddsRoundsToSee([far], SIX_YEARS)
    )
    const after = median(
      ringsOf(
        (happened, round) => {
          const { ours, theirs } = round % 10 === 0 ? far : near
          return oddsEvidence(ours, theirs, happened)
        },
        0.5,
        60_000
      )
    )
    expect(after).toBeGreaterThan(oddsRoundsToSee(mixed, SIX_YEARS) / 2)
    expect(after).toBeLessThan(oddsRoundsToSee(mixed, SIX_YEARS) * 2)
  })

  it("gains little from a shorter run length", () => {
    const pair = [{ ours: 0.53, theirs: 0.5 }]
    const sixYears = oddsRoundsToSee(pair, SIX_YEARS)
    const oneYear = oddsRoundsToSee(pair, runLengthFor(QUARTER_HOUR, 1))
    expect(oneYear / sixYears).toBeGreaterThan(0.85)
  })

  it("counts a price of 0 or 1, where one result can settle it", () => {
    // They say it never happens and we say 10%: each result that is a no tells ln(1 / 0.9).
    expect(oddsRoundsToSee([{ ours: 0.1, theirs: 0 }], SIX_YEARS)).toBe(
      Math.ceil(Math.log(SIX_YEARS) / Math.log(1 / 0.9))
    )
  })

  it.each<[string, { ours: number; theirs: number }[], number]>([
    ["there is no round", [], SIX_YEARS],
    ["ours and theirs never differ", [{ ours: 0.4, theirs: 0.4 }], SIX_YEARS],
    ["no pair is one of chances", [{ ours: 1, theirs: 0.5 }], SIX_YEARS],
    ["the run length is 1", [{ ours: 0.6, theirs: 0.5 }], 1],
  ])("is never when %s", (_name, pairs, runLength) => {
    expect(oddsRoundsToSee(pairs, runLength)).toBe(Number.POSITIVE_INFINITY)
  })

  it("leaves out a pair that is no pair of chances", () => {
    const good = { ours: 0.6, theirs: 0.5 }
    expect(
      oddsRoundsToSee(
        [good, { ours: Number.NaN, theirs: 0.5 }, { ours: 0.5, theirs: 1.2 }],
        SIX_YEARS
      )
    ).toBe(oddsRoundsToSee([good], SIX_YEARS))
  })
})
