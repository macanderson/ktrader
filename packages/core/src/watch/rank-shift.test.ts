import { describe, expect, it } from "vitest"

import { createRandom } from "../testing/random"
import type { Random } from "../testing/random"
import { addEvidence, isAlarm, startEDetector } from "./e-detector"
import { rankAmong, shiftEvidence, startRanks, tieBreak } from "./rank-shift"
import type { RankHistory } from "./rank-shift"

/** Where each value of a series stands when it comes in, with the same tie for all. */
function standings(values: readonly number[], tie = 0.5, step = 1): number[] {
  let history = startRanks(step)
  return values.map((value) => {
    const ranked = rankAmong(history, value, tie)
    if (ranked === null) throw new Error("a value could not be ranked")
    history = ranked.history
    return ranked.high
  })
}

/** Every order of the values. */
function orders<Value>(values: readonly Value[]): Value[][] {
  if (values.length <= 1) return [[...values]]
  return values.flatMap((first, at) =>
    orders([...values.slice(0, at), ...values.slice(at + 1)]).map((rest) => [
      first,
      ...rest,
    ])
  )
}

describe("where a value stands in its history", () => {
  it("is the share of the values so far that are higher, with half of its own place", () => {
    expect(standings([10, 30, 20, 5, 30])).toEqual([
      0.5 / 1,
      0.5 / 2,
      1.5 / 3,
      3.5 / 4,
      (0 + 0.5 * 2) / 5,
    ])
  })

  it("is equally likely to be any place, and says nothing about the next one, when the order is chance", () => {
    // Five different values come in each of their 120 orders. The places of a
    // series are one of 1, one of 2, up to one of 5: 120 lists. Each has to come once.
    const seen = new Map<string, number>()
    for (const order of orders([3, 1, 4, 1.5, 9])) {
      const places = standings(order).map((high, at) =>
        Math.round(high * (at + 1) + 0.5)
      )
      const key = places.join(" ")
      seen.set(key, (seen.get(key) ?? 0) + 1)
    }
    expect(seen.size).toBe(120)
    expect([...seen.values()].every((times) => times === 1)).toBe(true)
  })

  it("shares the places of equal values by the tie", () => {
    expect(standings([7, 7, 7, 7], 0.25)).toEqual([0.25, 0.25, 0.25, 0.25])
    expect(standings([7, 8, 7], 0.9)).toEqual([0.9, 0.45, (1 + 0.9 * 2) / 3])
  })

  it("counts values within a step as the same, and keeps one entry for each", () => {
    let history = startRanks(0.5)
    for (const value of [1.0, 1.1, 0.9, 2.26, -0.2, 1.24])
      history = rankAmong(history, value, 0.5)?.history ?? history
    expect(history).toEqual({
      step: 0.5,
      counts: [
        [-0, 1],
        [2, 4],
        [5, 1],
      ],
      seen: 6,
    })
    expect(JSON.parse(JSON.stringify(history))).toEqual({
      ...history,
      counts: [
        [0, 1],
        [2, 4],
        [5, 1],
      ],
    })
  })

  it.each<[string, number, number, number]>([
    ["a value that is no number", Number.NaN, 0.5, 1],
    ["an endless value", Number.POSITIVE_INFINITY, 0.5, 1],
    ["a tie of 0", 3, 0, 1],
    ["a tie of 1", 3, 1, 1],
    ["no step", 3, 0.5, 0],
  ])("refuses %s", (_name, value, tie, step) => {
    expect(rankAmong(startRanks(step), value, tie)).toBeNull()
  })

  it("is always above 0 and below 1", () => {
    const highs = standings([1, 2, 3, 4, 5, 5, 0, -1], 0.999)
    const lows = standings([1, 2, 3, 4, 5, 5, 0, -1], 0.001)
    for (const high of [...highs, ...lows]) {
      expect(high).toBeGreaterThan(0)
      expect(high).toBeLessThan(1)
    }
  })
})

describe("the tie", () => {
  it("is the same for the same series and place, and differs between them", () => {
    expect(tieBreak(42, 7)).toBe(tieBreak(42, 7))
    expect(tieBreak(42, 7)).not.toBe(tieBreak(42, 8))
    expect(tieBreak(42, 7)).not.toBe(tieBreak(43, 7))
  })

  it("is spread evenly between 0 and 1", () => {
    const ties = Array.from({ length: 20_000 }, (_, place) =>
      tieBreak(2026, place)
    )
    expect(Math.min(...ties)).toBeGreaterThan(0)
    expect(Math.max(...ties)).toBeLessThan(1)
    for (let tenth = 0; tenth < 10; tenth++) {
      const share =
        ties.filter((tie) => Math.floor(tie * 10) === tenth).length /
        ties.length
      // A tenth each, give or take four standard errors.
      expect(Math.abs(share - 0.1)).toBeLessThan(0.0085)
    }
    const pairs =
      ties.slice(1).reduce((sum, tie, at) => sum + tie * (ties[at] ?? 0), 0) /
      (ties.length - 1)
    // Neighbours that have nothing to do with each other multiply to a quarter on average.
    expect(Math.abs(pairs - 0.25)).toBeLessThan(0.005)
  })
})

/** The average of k × p^(k-1) over k from 0 to 1, by Simpson's rule. */
function averageOfBets(p: number): number {
  const steps = 2_000
  let sum = 0
  for (let at = 0; at <= steps; at++) {
    const k = at / steps
    const weight = at === 0 || at === steps ? 1 : at % 2 === 1 ? 4 : 2
    sum += weight * k * p ** (k - 1)
  }
  return sum / (3 * steps)
}

const up = (high: number): number =>
  shiftEvidence(high, "up")?.[0] ?? Number.NaN

describe("evidence that a series has moved", () => {
  it("is the average of the bets k × p^(k-1), each of which is fair", () => {
    for (const p of [1e-9, 0.001, 0.05, 0.3, 0.7, 0.95, 0.9899, 0.9901, 0.999])
      expect(up(p) / averageOfBets(p)).toBeCloseTo(1, 7)
  })

  it("is large for a value at the top, and never below a half", () => {
    expect(up(1e-6)).toBeGreaterThan(5_000)
    // (1 - p + p × ln p) / (p × ln² p): 0.943948 / 0.212076, and 0.153426 / 0.240227.
    expect(up(0.01)).toBeCloseTo(4.451, 3)
    expect(up(0.5)).toBeCloseTo(0.6387, 4)
    expect(up(1 - 1e-12)).toBeCloseTo(0.5, 9)
    for (let at = 1; at < 1_000; at++)
      expect(up(at / 1_000)).toBeGreaterThanOrEqual(0.5)
  })

  it("has no jump where the formula changes", () => {
    const edge = Math.exp(-0.01)
    expect(up(edge - 1e-9) / up(edge + 1e-9)).toBeCloseTo(1, 7)
  })

  it("looks down and both ways as asked", () => {
    expect(shiftEvidence(0.99, "down")?.[0]).toBeCloseTo(up(0.01), 9)
    expect(shiftEvidence(0.99, "up")?.[0]).toBeCloseTo(up(0.99), 12)
    expect(shiftEvidence(0.2, "both")?.[0]).toBeCloseTo(
      (up(0.2) + up(0.8)) / 2,
      12
    )
  })

  it.each([0, 1, -0.1, 1.5, Number.NaN])(
    "is refused for a share of %d",
    (high) => {
      expect(shiftEvidence(high, "both")).toBeNull()
    }
  )
})

/** The rounds until a detector on the series rings, or null when it does not. */
function ringsAt(
  series: readonly number[],
  side: "up" | "down" | "both",
  runLength: number,
  seed: number
): number | null {
  let history: RankHistory = startRanks(1)
  let detector = startEDetector(1)
  for (const [place, value] of series.entries()) {
    const ranked = rankAmong(history, value, tieBreak(seed, place))
    history = ranked?.history ?? history
    detector = addEvidence(
      detector,
      ranked === null ? null : shiftEvidence(ranked.high, side)
    )
    if (isAlarm(detector, runLength)) return place + 1
  }
  return null
}

const days = (random: Random, count: number, mean: number): number[] =>
  Array.from({ length: count }, () => random.poisson(mean))

describe("a detector on a count a day", () => {
  const RUNS = 300
  const A_YEAR = 365
  const TEN_YEARS = 3_650

  it("rarely rings while the days are alike", () => {
    // A year at a run length of ten years: at most a tenth of the runs may ring.
    let rang = 0
    for (let run = 0; run < RUNS; run++) {
      const series = days(createRandom(run), A_YEAR, 40)
      if (ringsAt(series, "both", TEN_YEARS, run) !== null) rang++
    }
    expect(rang / RUNS).toBeLessThanOrEqual(A_YEAR / TEN_YEARS)
  })

  it("rings within days when the chances stop coming", () => {
    // 60 days with about 40 chances, then none.
    const delays: number[] = []
    for (let run = 0; run < RUNS; run++) {
      const before = days(createRandom(500 + run), 60, 40)
      const rang = ringsAt(
        [...before, ...Array.from({ length: 30 }, () => 0)],
        "down",
        A_YEAR,
        run
      )
      if (rang !== null && rang > 60) delays.push(rang - 60)
    }
    expect(delays.length / RUNS).toBeGreaterThan(0.95)
    const sorted = delays.toSorted((a, b) => a - b)
    expect(sorted[Math.floor(sorted.length / 2)]).toBeLessThanOrEqual(6)
  })

  it("rings within weeks when the chances drop by a third", () => {
    const delays: number[] = []
    for (let run = 0; run < RUNS; run++) {
      const random = createRandom(900 + run)
      const series = [...days(random, 90, 40), ...days(random, 120, 27)]
      const rang = ringsAt(series, "down", A_YEAR, run)
      if (rang !== null && rang > 90) delays.push(rang - 90)
    }
    expect(delays.length / RUNS).toBeGreaterThan(0.9)
    const sorted = delays.toSorted((a, b) => a - b)
    expect(sorted[Math.floor(sorted.length / 2)]).toBeLessThanOrEqual(21)
  })
})
