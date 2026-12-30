/**
 * The tests of the stored tests of the candidate rules, in these parts:
 *
 * 1. `readCandidateTests`: no document, a sound one, and each one that cannot be used
 * 2. `candidateTestsListProblem`: tests that are not those of the list
 */
import { JUDGE_FORM } from "@ktrader/core/watch/candidate-judge"
import { startJudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import type { DocumentStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import type { CandidateGap } from "./candidate-gaps"
import {
  CANDIDATES_ACCEPTED,
  candidateTestsDocument,
  candidateTestsListProblem,
  readCandidateTests,
  startCandidateTests,
} from "./candidate-tests"
import type { CandidateTestsRecord } from "./candidate-tests"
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
