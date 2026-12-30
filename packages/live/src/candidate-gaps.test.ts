/**
 * The tests of what the judge leaves out of a day, in these parts:
 *
 * 1. `addCandidateGaps`, `wasLeftOutOn`: days in a row are one gap
 * 2. `candidateDayWaitsFor`, `candidatePartWaitsUntil`: how long a day waits for a part,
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

const part = (
  series: string,
  who: CandidateGap["who"] = "every",
  why: CandidateGap["why"] = "no_days"
) => ({ series, who, why })

describe("the gaps", () => {
  it("writes a part down for the day on which it was left out", () => {
    const gaps = addCandidateGaps([], PLACE, [part("ONE")])
    expect(gaps).toEqual([{ ...part("ONE"), first: PLACE, last: PLACE }])
    expect(wasLeftOutOn(gaps, PLACE, part("ONE"))).toBe(true)
    expect(wasLeftOutOn(gaps, PLACE - 1, part("ONE"))).toBe(false)
    expect(wasLeftOutOn(gaps, PLACE + 1, part("ONE"))).toBe(false)
    // Another series, other rules and another reason are other parts.
    expect(wasLeftOutOn(gaps, PLACE, part("TWO"))).toBe(false)
    expect(wasLeftOutOn(gaps, PLACE, part("ONE", "nightly"))).toBe(false)
    expect(wasLeftOutOn(gaps, PLACE, part("ONE", "every", "watch_waits"))).toBe(
      false
    )
  })

  it("keeps days in a row in one gap, and begins a new one after a day that was whole", () => {
    let gaps: CandidateGap[] = []
    for (const place of [PLACE, PLACE + 1, PLACE + 2, PLACE + 4])
      gaps = addCandidateGaps(gaps, place, [part("ONE")])
    expect(gaps).toEqual([
      { ...part("ONE"), first: PLACE, last: PLACE + 2 },
      { ...part("ONE"), first: PLACE + 4, last: PLACE + 4 },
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
      { ...part("ONE"), first: PLACE, last: PLACE + 1 },
      {
        ...part("ONE", "fixed_trust", "no_trust"),
        first: PLACE + 1,
        last: PLACE + 1,
      },
      { ...part("TWO"), first: PLACE + 1, last: PLACE + 1 },
    ])
    expect(JSON.stringify(before)).toBe(frozen)
    // A day that was taken a second time leaves the gaps as they are.
    expect(addCandidateGaps(after, PLACE + 1, [part("ONE")])).toEqual(after)
    expect(addCandidateGaps(after, PLACE + 2, [])).toEqual(after)
  })

  it("takes only the three fields of a part", () => {
    const lacking: LackingPart = { ...part("ONE"), canCome: true }
    expect(addCandidateGaps([], PLACE, [lacking])).toEqual([
      { ...part("ONE"), first: PLACE, last: PLACE },
    ])
  })

  it("has words for every reason", () => {
    expect(Object.keys(GAP_IN_WORDS).sort()).toEqual([
      "no_days",
      "no_nightly_odds",
      "no_trust",
      "watch_waits",
    ])
  })
})

describe("candidateDayWaitsFor", () => {
  const dayEnd = (PLACE + 1) * DAY
  const coming: LackingPart = { ...part("ONE"), canCome: true }
  const gone: LackingPart = {
    ...part("TWO", "every", "watch_waits"),
    canCome: false,
  }

  it("takes a day at once when everything is at hand", () => {
    expect(candidateDayWaitsFor([], [], PLACE, dayEnd)).toBeNull()
  })

  it("waits a week for a part that can still come, and not a moment longer", () => {
    const last = dayEnd + CANDIDATE_PATIENCE_MS
    expect(candidateDayWaitsFor([coming], [], PLACE, dayEnd)).toBe(coming)
    expect(candidateDayWaitsFor([coming], [], PLACE, last - 1)).toBe(coming)
    expect(candidateDayWaitsFor([coming], [], PLACE, last)).toBeNull()
    expect(CANDIDATE_PATIENCE_MS).toBe(7 * DAY)
  })

  it("never waits for a part that cannot come", () => {
    expect(candidateDayWaitsFor([gone], [], PLACE, dayEnd)).toBeNull()
    // And names the one that can.
    expect(candidateDayWaitsFor([gone, coming], [], PLACE, dayEnd)).toBe(coming)
  })

  it("waits half a day for a part that was left out the day before for the same reason", () => {
    const gaps = addCandidateGaps([], PLACE - 1, [coming])
    const last = dayEnd + CANDIDATE_GRACE_MS
    expect(candidateDayWaitsFor([coming], gaps, PLACE, last - 1)).toBe(coming)
    expect(candidateDayWaitsFor([coming], gaps, PLACE, last)).toBeNull()
    expect(CANDIDATE_GRACE_MS).toBe(DAY / 2)
    // Two days before, or for another reason or other rules, does not count.
    for (const other of [
      addCandidateGaps([], PLACE - 2, [coming]),
      addCandidateGaps([], PLACE - 1, [part("ONE", "every", "watch_waits")]),
      addCandidateGaps([], PLACE - 1, [part("ONE", "nightly")]),
      addCandidateGaps([], PLACE - 1, [part("TWO")]),
    ])
      expect(candidateDayWaitsFor([coming], other, PLACE, last)).toBe(coming)
  })

  it("waits for the part with the longest wait", () => {
    const fresh: LackingPart = { ...part("THREE"), canCome: true }
    const gaps = addCandidateGaps([], PLACE - 1, [coming])
    const afterGrace = dayEnd + CANDIDATE_GRACE_MS
    expect(candidateDayWaitsFor([coming, fresh], gaps, PLACE, afterGrace)).toBe(
      fresh
    )
  })
})

describe("candidatePartWaitsUntil", () => {
  const dayEnd = (PLACE + 1) * DAY
  const one = part("ONE")

  it("is a week after the end of the day for a part that was at hand the day before", () => {
    expect(candidatePartWaitsUntil(one, [], PLACE)).toBe(dayEnd + 7 * DAY)
    // A gap that ended a day earlier, one of another part and one that begins later.
    for (const gaps of [
      addCandidateGaps([], PLACE - 2, [one]),
      addCandidateGaps([], PLACE - 1, [part("ONE", "nightly")]),
      addCandidateGaps([], PLACE, [one]),
    ])
      expect(candidatePartWaitsUntil(one, gaps, PLACE)).toBe(dayEnd + 7 * DAY)
  })

  it("is half a day after the end of the day while the gap of the part runs", () => {
    const sinceYesterday = addCandidateGaps([], PLACE - 1, [one])
    const forThreeDays = [PLACE - 3, PLACE - 2, PLACE - 1].reduce<
      CandidateGap[]
    >((gaps, place) => addCandidateGaps(gaps, place, [one]), [])
    expect(forThreeDays).toHaveLength(1)
    for (const gaps of [sinceYesterday, forThreeDays])
      expect(candidatePartWaitsUntil(one, gaps, PLACE)).toBe(dayEnd + DAY / 2)
  })

  it("is the first moment at which the day is taken without the part", () => {
    const coming: LackingPart = { ...one, canCome: true }
    for (const gaps of [[], addCandidateGaps([], PLACE - 1, [one])]) {
      const until = candidatePartWaitsUntil(one, gaps, PLACE)
      expect(candidateDayWaitsFor([coming], gaps, PLACE, until - 1)).toBe(
        coming
      )
      expect(candidateDayWaitsFor([coming], gaps, PLACE, until)).toBeNull()
    }
  })
})

describe("ongoingCandidateGaps", () => {
  it("names the gaps that reach the last day, but not a series that the watch waits with", () => {
    const gaps: CandidateGap[] = [
      { ...part("ONE"), first: PLACE, last: PLACE + 1 },
      { ...part("TWO"), first: PLACE, last: PLACE },
      {
        ...part("THREE", "every", "watch_waits"),
        first: PLACE,
        last: PLACE + 1,
      },
      {
        ...part("FOUR", "fixed_trust", "no_trust"),
        first: PLACE + 1,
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
    { ...part("ONE"), first: PLACE, last: PLACE + 2 },
    { ...part("TWO"), first: PLACE + 2, last: PLACE + 4 },
    { ...part("THREE"), first: PLACE, last: PLACE + 9 },
    {
      ...part("ONE", "fixed_trust", "no_trust"),
      first: PLACE + 6,
      last: PLACE + 7,
    },
    {
      ...part("ONE", "nightly", "no_nightly_odds"),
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
  })

  it("counts a gap of a hundred years without counting its days", () => {
    const long: CandidateGap[] = [
      { ...part("ONE"), first: PLACE, last: PLACE + 36_524 },
      { ...part("TWO"), first: PLACE + 10, last: PLACE + 20 },
    ]
    expect(daysLeftOutOf(long, plain, PLACE, PLACE + 40_000)).toBe(36_525)
  })
})
