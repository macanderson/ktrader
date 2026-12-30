/**
 * The tests of what the judge leaves out of a day, in these parts:
 *
 * 1. `addCandidateGaps`, `wasLeftOutOn`: days in a row are one gap
 * 2. `candidatePartWaitsUntil`, `candidateDayWaitsFor`: how long a day waits for a part,
 *    and for which
 * 3. `ongoingCandidateGaps`: what somebody should look at
 * 4. `daysLeftOutOf`: the days on which one candidate took no round
 */
import { ruleWith } from "@ktrader/core/sim/testing"
import { describe, expect, it } from "vitest"

import {
  addCandidateGaps,
  CANDIDATE_GRACE_MS,
  CANDIDATE_PATIENCE_MS,
  candidateDayWaitsFor,
  candidatePartWaitsUntil,
  daysLeftOutOf,
  GAP_IN_WORDS,
  ongoingCandidateGaps,
  wasLeftOutOn,
} from "./candidate-gaps"
import type { CandidateGap, LackingPart } from "./candidate-gaps"

const DAY = 86_400_000
/** A UTC day, in days since 1970. */
const PLACE = Date.UTC(2027, 0, 10) / DAY

/** A part that could still have come. */
const part = (
  series: string,
  who: CandidateGap["who"] = "every",
  why: CandidateGap["why"] = "no_days"
): LackingPart => ({ series, who, why, canCome: true })
/** A part that could not: no day waits for it. */
const gone = (series: string): LackingPart => ({
  series,
  who: "every",
  why: "watch_waits",
  canCome: false,
})
/** What is written down of a part. */
const written = ({ series, who, why, canCome }: LackingPart) => ({
  series,
  who,
  why,
  ...(canCome && { waited: true as const }),
})

describe("the gaps", () => {
  it("writes a part down for the day on which it was left out", () => {
    const gaps = addCandidateGaps([], PLACE, [part("ONE")])
    expect(gaps).toEqual([
      { ...written(part("ONE")), first: PLACE, last: PLACE },
    ])
    expect(wasLeftOutOn(gaps, PLACE, part("ONE"))).toBe(true)
    expect(wasLeftOutOn(gaps, PLACE - 1, part("ONE"))).toBe(false)
    expect(wasLeftOutOn(gaps, PLACE + 1, part("ONE"))).toBe(false)
    // Another series, other rules and another reason are other parts.
    expect(wasLeftOutOn(gaps, PLACE, part("TWO"))).toBe(false)
    expect(wasLeftOutOn(gaps, PLACE, part("ONE", "nightly"))).toBe(false)
    expect(wasLeftOutOn(gaps, PLACE, gone("ONE"))).toBe(false)
  })

  it("says of a part that could have come that its day waited, and says nothing of one that could not", () => {
    const gaps = addCandidateGaps([], PLACE, [part("ONE"), gone("TWO")])
    expect(gaps.map(({ waited }) => waited)).toEqual([true, undefined])
    // Not as a field that holds nothing: a stored document would then not be the same.
    expect(gaps.map((gap) => "waited" in gap)).toEqual([true, false])
  })

  it("keeps days in a row in one gap, and begins a new one after a day that was whole", () => {
    let gaps: CandidateGap[] = []
    for (const place of [PLACE, PLACE + 1, PLACE + 2, PLACE + 4])
      gaps = addCandidateGaps(gaps, place, [part("ONE")])
    expect(gaps).toEqual([
      { ...written(part("ONE")), first: PLACE, last: PLACE + 2 },
      { ...written(part("ONE")), first: PLACE + 4, last: PLACE + 4 },
    ])
  })

  it("begins a new gap when a part that could not come can, and the other way round", () => {
    const canNot: LackingPart = {
      ...part("ONE", "nightly", "no_nightly_odds"),
      canCome: false,
    }
    const can: LackingPart = { ...canNot, canCome: true }
    let gaps: CandidateGap[] = []
    for (const [days, one] of [canNot, canNot, can, can, canNot].entries())
      gaps = addCandidateGaps(gaps, PLACE + days, [one])
    expect(gaps).toEqual([
      { ...written(canNot), first: PLACE, last: PLACE + 1 },
      { ...written(can), first: PLACE + 2, last: PLACE + 3 },
      { ...written(canNot), first: PLACE + 4, last: PLACE + 4 },
    ])
  })

  it("keeps the parts of one day apart, and changes nothing it was given", () => {
    const before = addCandidateGaps([], PLACE, [part("ONE")])
    const frozen = JSON.stringify(before)
    const after = addCandidateGaps(before, PLACE + 1, [
      part("ONE"),
      part("ONE", "fixed_trust", "no_trust"),
      part("TWO"),
      // The same part twice is one.
      part("TWO"),
    ])
    expect(after).toEqual([
      { ...written(part("ONE")), first: PLACE, last: PLACE + 1 },
      {
        ...written(part("ONE", "fixed_trust", "no_trust")),
        first: PLACE + 1,
        last: PLACE + 1,
      },
      { ...written(part("TWO")), first: PLACE + 1, last: PLACE + 1 },
    ])
    expect(JSON.stringify(before)).toBe(frozen)
    // A day that was taken a second time leaves the gaps as they are.
    expect(addCandidateGaps(after, PLACE + 1, [part("ONE")])).toEqual(after)
    expect(addCandidateGaps(after, PLACE + 2, [])).toEqual(after)
  })

  it("has words for every reason", () => {
    expect(Object.keys(GAP_IN_WORDS).sort()).toEqual([
      "lost_days",
      "no_calendar",
      "no_days",
      "no_nightly_odds",
      "no_trust",
      "watch_waits",
    ])
  })
})

describe("candidatePartWaitsUntil", () => {
  const dayEnd = (PLACE + 1) * DAY
  /** The first run that asked for the day, 80 minutes after its end. */
  const since = dayEnd + 80 * 60_000
  const one = part("ONE")

  it("is a week after the first run that asked, for a part that was at hand the day before", () => {
    expect(candidatePartWaitsUntil(one, [], PLACE, since)).toBe(since + 7 * DAY)
    expect(CANDIDATE_PATIENCE_MS).toBe(7 * DAY)
    // A gap that ended a day earlier, one of another part and one that begins later.
    for (const gaps of [
      addCandidateGaps([], PLACE - 2, [one]),
      addCandidateGaps([], PLACE - 1, [part("ONE", "nightly")]),
      addCandidateGaps([], PLACE - 1, [part("ONE", "every", "lost_days")]),
      addCandidateGaps([], PLACE - 1, [part("TWO")]),
      addCandidateGaps([], PLACE, [one]),
    ])
      expect(candidatePartWaitsUntil(one, gaps, PLACE, since)).toBe(
        since + 7 * DAY
      )
  })

  it("is a week after the first run that asked also when the judge comes a month late", () => {
    // The jobs that write the parts were down as long and catch up day by day too.
    const late = dayEnd + 30 * DAY
    expect(candidatePartWaitsUntil(one, [], PLACE, late)).toBe(late + 7 * DAY)
  })

  it("is half a day after the end of the day for a part that the day before waited for in vain", () => {
    const sinceYesterday = addCandidateGaps([], PLACE - 1, [one])
    const forThreeDays = [PLACE - 3, PLACE - 2, PLACE - 1].reduce<
      CandidateGap[]
    >((gaps, place) => addCandidateGaps(gaps, place, [one]), [])
    expect(forThreeDays).toHaveLength(1)
    for (const gaps of [sinceYesterday, forThreeDays])
      expect(candidatePartWaitsUntil(one, gaps, PLACE, since)).toBe(
        dayEnd + DAY / 2
      )
    expect(CANDIDATE_GRACE_MS).toBe(DAY / 2)
  })

  it("is a week for a part that could not come the day before: nobody has waited for it yet", () => {
    const canNot: LackingPart = { ...one, canCome: false }
    const gaps = addCandidateGaps([], PLACE - 1, [canNot])
    expect(wasLeftOutOn(gaps, PLACE - 1, one)).toBe(true)
    expect(candidatePartWaitsUntil(one, gaps, PLACE, since)).toBe(
      since + 7 * DAY
    )
  })
})

describe("candidateDayWaitsFor", () => {
  const dayEnd = (PLACE + 1) * DAY
  const since = dayEnd + 80 * 60_000
  const coming = part("ONE")

  it("takes a day at once when everything is at hand", () => {
    expect(candidateDayWaitsFor([], [], PLACE, since, since)).toEqual([])
  })

  it("waits for a part up to its last moment, and not a moment longer", () => {
    for (const gaps of [[], addCandidateGaps([], PLACE - 1, [coming])]) {
      const until = candidatePartWaitsUntil(coming, gaps, PLACE, since)
      const awaited = [{ part: coming, until }]
      for (const now of [since, until - 1])
        expect(candidateDayWaitsFor([coming], gaps, PLACE, since, now)).toEqual(
          awaited
        )
      expect(candidateDayWaitsFor([coming], gaps, PLACE, since, until)).toEqual(
        []
      )
    }
  })

  it("never waits for a part that cannot come", () => {
    expect(
      candidateDayWaitsFor([gone("TWO")], [], PLACE, since, since)
    ).toEqual([])
    // And names the one that can.
    expect(
      candidateDayWaitsFor([gone("TWO"), coming], [], PLACE, since, since).map(
        ({ part: { series } }) => series
      )
    ).toEqual(["ONE"])
  })

  it("names the part with the longest wait first, wherever it stands", () => {
    const fresh = part("THREE")
    const gaps = addCandidateGaps([], PLACE - 1, [coming])
    const namesAt = (lacking: LackingPart[], now: number) =>
      candidateDayWaitsFor(lacking, gaps, PLACE, since, now).map(
        ({ part: { series } }) => series
      )
    // Both are waited for: half a day for the one, a week for the other.
    expect(namesAt([coming, fresh], since)).toEqual(["THREE", "ONE"])
    expect(namesAt([fresh, coming], since)).toEqual(["THREE", "ONE"])
    // The short wait is over, and the day still waits.
    expect(namesAt([coming, fresh], dayEnd + CANDIDATE_GRACE_MS)).toEqual([
      "THREE",
    ])
  })
})

describe("ongoingCandidateGaps", () => {
  it("names the gaps that reach the last day and waited in vain", () => {
    const gaps: CandidateGap[] = [
      { ...written(part("ONE")), first: PLACE, last: PLACE + 1 },
      { ...written(part("TWO")), first: PLACE, last: PLACE },
      { ...written(gone("THREE")), first: PLACE, last: PLACE + 1 },
      {
        ...written(part("FOUR", "fixed_trust", "no_trust")),
        first: PLACE + 1,
        last: PLACE + 1,
      },
      // A part that its candidates can never have. Nobody can help it, so nobody is told.
      {
        ...written({
          ...part("FIVE", "nightly", "no_nightly_odds"),
          canCome: false,
        }),
        first: PLACE,
        last: PLACE + 1,
      },
    ]
    expect(
      ongoingCandidateGaps({ through: (PLACE + 2) * DAY, gaps }).map(
        ({ series }) => series
      )
    ).toEqual(["ONE", "FOUR"])
    expect(ongoingCandidateGaps({ through: (PLACE + 3) * DAY, gaps })).toEqual(
      []
    )
    expect(ongoingCandidateGaps({ through: null, gaps })).toEqual([])
  })
})

describe("daysLeftOutOf", () => {
  const plain = { rule: ruleWith(), series: ["ONE", "TWO"] }
  const blended = {
    rule: ruleWith({ entry: { kind: "edge", minEdge: 5, odds: "blended" } }),
    series: ["ONE"],
  }
  const gaps: CandidateGap[] = [
    { ...written(part("ONE")), first: PLACE, last: PLACE + 2 },
    { ...written(part("TWO")), first: PLACE + 2, last: PLACE + 4 },
    { ...written(part("THREE")), first: PLACE, last: PLACE + 9 },
    {
      ...written(part("ONE", "fixed_trust", "no_trust")),
      first: PLACE + 6,
      last: PLACE + 7,
    },
    {
      ...written(part("ONE", "nightly", "no_nightly_odds")),
      first: PLACE + 8,
      last: PLACE + 9,
    },
  ]

  it("counts a day once, whatever number of its series were left out", () => {
    // ONE on three days and TWO on three, one of them the same.
    expect(daysLeftOutOf(gaps, plain, PLACE, PLACE + 9)).toBe(5)
  })

  it("counts only the days from the first to the last that were asked for", () => {
    expect(daysLeftOutOf(gaps, plain, PLACE + 1, PLACE + 3)).toBe(3)
    expect(daysLeftOutOf(gaps, plain, PLACE + 5, PLACE + 9)).toBe(0)
    expect(daysLeftOutOf(gaps, plain, PLACE + 3, PLACE + 2)).toBe(0)
  })

  it("counts the gaps of its own series that hold for its rule", () => {
    // Its three days without a saved day, and the two without the trust that it reads.
    expect(daysLeftOutOf(gaps, blended, PLACE, PLACE + 9)).toBe(5)
    expect(daysLeftOutOf([], blended, PLACE, PLACE + 9)).toBe(0)

    const unkept: CandidateGap[] = [
      {
        ...written(part("ONE", "skips_news", "no_calendar")),
        first: PLACE,
        last: PLACE + 2,
      },
    ]
    const skips = {
      rule: ruleWith({ filters: { skipNews: true } }),
      series: ["ONE"],
    }
    expect(daysLeftOutOf(unkept, skips, PLACE, PLACE + 9)).toBe(3)
    expect(daysLeftOutOf(unkept, plain, PLACE, PLACE + 9)).toBe(0)
  })

  it("counts a gap of a hundred years without counting its days", () => {
    const long: CandidateGap[] = [
      { ...written(part("ONE")), first: PLACE, last: PLACE + 36_524 },
      { ...written(part("TWO")), first: PLACE + 10, last: PLACE + 20 },
    ]
    expect(daysLeftOutOf(long, plain, PLACE, PLACE + 40_000)).toBe(36_525)
  })
})
