/**
 * The tests of the stored tests of the candidate rules, in these parts:
 *
 * 1. `readCandidateTests`: no document, a sound one, and each one that cannot be used
 * 2. `addCandidateGaps`, `wasLeftOutOn`: days in a row are one gap
 * 3. `candidateDayWaitsFor`, `candidatePartWaitsUntil`: how long a day waits for a part,
 *    and for which
 * 4. `ongoingCandidateGaps`: what somebody should look at
 * 5. `daysLeftOutOf`: the days on which one candidate took no round
 * 6. `candidateTestsListProblem`: tests that are not those of the list
 */
import { ruleWith } from "@ktrader/core/sim/testing"
import { JUDGE_FORM } from "@ktrader/core/watch/candidate-judge"
import { startJudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import type { DocumentStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import {
  addCandidateGaps,
  CANDIDATE_GRACE_MS,
  CANDIDATE_PATIENCE_MS,
  candidateDayWaitsFor,
  candidatePartWaitsUntil,
  CANDIDATES_ACCEPTED,
  candidateTestsDocument,
  candidateTestsListProblem,
  daysLeftOutOf,
  GAP_IN_WORDS,
  ongoingCandidateGaps,
  readCandidateTests,
  startCandidateTests,
  wasLeftOutOn,
} from "./candidate-tests"
import type {
  CandidateGap,
  CandidateTestsRecord,
  LackingPart,
} from "./candidate-tests"
import { blobLike } from "./jobs/testing/market"

const DAY = 86_400_000
const NAME = "watch/candidate-tests.json"
/** A UTC day, in days since 1970. */
const PLACE = Date.UTC(2027, 0, 10) / DAY

const judged = (place: number) =>
  startJudgedCandidate(
    { place, hash: `hash-${place.toString()}`, ts: PLACE * DAY },
    null
  )

/** Sound tests with two candidates, two days and a gap. */
const sound = (
  changes: Partial<CandidateTestsRecord> = {}
): CandidateTestsRecord => ({
  ...startCandidateTests(),
  through: (PLACE + 2) * DAY,
  judged: [{ ...judged(1), last: (PLACE + 1) * DAY }, judged(2)],
  gaps: [
    {
      series: "ONE",
      who: "every",
      why: "no_days",
      first: PLACE,
      last: PLACE,
    },
  ],
  ...changes,
})

/** A store that holds this as the document, whatever it is. */
async function storeWith(document: unknown): Promise<DocumentStore> {
  const store = blobLike()
  await store.write(NAME, JSON.stringify(document))
  return store
}

const part = (
  series: string,
  who: CandidateGap["who"] = "every",
  why: CandidateGap["why"] = "no_days"
) => ({ series, who, why })

describe("readCandidateTests", () => {
  it("has nothing to say while there is no document", async () => {
    expect(await readCandidateTests(blobLike())).toEqual({
      record: null,
      etag: null,
      problem: null,
    })
  })

  it("reads what the judge saved, with the mark of that version", async () => {
    const store = blobLike()
    await candidateTestsDocument.save(store, sound())
    const { record, etag, problem } = await readCandidateTests(store)
    expect(record).toEqual(sound())
    expect(problem).toBeNull()
    expect(etag).not.toBeNull()
    // The mark writes over this version and over no other.
    expect(
      await candidateTestsDocument.replace(store, sound({ gaps: [] }), etag)
    ).not.toBeNull()
    expect(
      await candidateTestsDocument.replace(store, sound(), etag)
    ).toBeNull()
  })

  it("starts with the form and the accepted share of this version", () => {
    expect(startCandidateTests()).toEqual({
      form: JUDGE_FORM,
      accepted: CANDIDATES_ACCEPTED,
      through: null,
      judged: [],
      gaps: [],
    })
  })

  it.each<[string, unknown, string]>([
    ["no JSON object", [1, 2], "cannot be read"],
    ["a field too many", { ...sound(), more: 1 }, "cannot be read"],
    ["a field too few", { ...sound(), gaps: undefined }, "cannot be read"],
    [
      "a candidate with a field too many",
      { ...sound(), judged: [{ ...judged(1), more: 1 }] },
      "cannot be read",
    ],
    [
      "a test with too few parts",
      {
        ...sound(),
        judged: [{ ...judged(1), test: { parts: [1], seen: 0, refused: 0 } }],
      },
      "cannot be read",
    ],
    [
      "a place that is none",
      { ...sound(), judged: [{ ...judged(1), place: 0 }] },
      "cannot be read",
    ],
    [
      "a reason that this version does not know",
      {
        ...sound(),
        gaps: [{ ...part("ONE"), why: "other", first: 1, last: 2 }],
      },
      "cannot be read",
    ],
    [
      "a gap on a day that no date can hold",
      {
        ...sound(),
        // The first day of the year 10000.
        gaps: [{ ...part("ONE"), first: PLACE, last: 2_932_897 }],
      },
      "cannot be read",
    ],
    ["another form", sound({ form: "j0" }), "in the form j0"],
    [
      "another accepted share",
      sound({ accepted: 0.2 }),
      "accepted share of 0.2",
    ],
    [
      "an end that is no midnight",
      sound({ through: (PLACE + 2) * DAY + 1 }),
      "no midnight",
    ],
    [
      "a round before the first day",
      sound({ through: null }),
      "no day was judged",
    ],
    [
      "a gap that ends before it begins",
      sound({
        gaps: [{ ...part("ONE"), first: PLACE, last: PLACE - 1 }],
      }),
      "ends before it begins",
    ],
  ])(
    "cannot use %s, says so, and still names the version",
    async (_, document, words) => {
      const store = await storeWith(document)
      const { record, etag, problem } = await readCandidateTests(store)
      expect(record).toBeNull()
      expect(etag).not.toBeNull()
      expect(problem).toContain(words)
      expect(problem).toContain("is not written over")
    }
  )

  it("takes a gap up to the last day that a date can hold", async () => {
    const gaps = [{ ...part("ONE"), first: 0, last: 2_932_896 }]
    const store = await storeWith(sound({ gaps }))
    expect((await readCandidateTests(store)).record?.gaps).toEqual(gaps)
    expect(new Date(2_932_896 * DAY).toISOString()).toBe(
      "9999-12-31T00:00:00.000Z"
    )
  })

  it("refuses to save tests that it could not read back", async () => {
    const store = blobLike()
    const broken = {
      ...sound(),
      judged: [{ ...judged(1), from: Number.NaN }],
    }
    await expect(
      candidateTestsDocument.save(store, broken)
    ).rejects.toThrowError()
    expect(await store.read(NAME)).toBeNull()
  })
})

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

describe("candidateTestsListProblem", () => {
  const NOT_WRITTEN_OVER =
    "Nothing is judged until that is put right, and the document is not written over. Whoever removes it has every candidate judged again from its entry, on the saved days."
  const entry = (place: number, hash = `hash-${place.toString()}`) => ({
    place,
    hash,
  })

  it("has nothing to say while every test belongs to the entry at its place", () => {
    const entries = [entry(1), entry(2), entry(3)]
    // The judge has not met the third entry yet.
    for (const tests of [[], [judged(1)], [judged(1), judged(2)]])
      expect(candidateTestsListProblem(entries, { judged: tests })).toBeNull()
    expect(candidateTestsListProblem([], { judged: [] })).toBeNull()
  })

  it.each<[string, { place: number; hash: string }[], number[], string]>([
    [
      "a list that was cut short",
      [entry(1)],
      [1, 2],
      "The list of candidates ends before place 2, and a test was kept for that place.",
    ],
    [
      "an entry that was exchanged",
      [entry(1), entry(2, "another")],
      [1, 2],
      "The entry at place 2 is not the one that its test was kept for.",
    ],
    [
      "an entry at another place",
      [entry(2), entry(1)],
      [1, 2],
      "The entry at place 1 is not the one that its test was kept for.",
    ],
    [
      "tests that are out of their order",
      [entry(1), entry(2)],
      [2, 1],
      "The tests of the candidates are out of order at place 1.",
    ],
  ])(
    "says of %s what is wrong, and that the document is not written over",
    (_, entries, places, sentence) => {
      expect(
        candidateTestsListProblem(entries, { judged: places.map(judged) })
      ).toBe(`${sentence} ${NOT_WRITTEN_OVER}`)
    }
  )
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
