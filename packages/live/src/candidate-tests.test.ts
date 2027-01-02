/**
 * The tests of the stored tests of the candidate rules, in these parts:
 *
 * 1. `readCandidateTests`: no document, a sound one, one that was counted in another way,
 *    and each one that cannot be used
 * 2. `candidateTestsListProblem`: tests that are not those of the list
 */
import {
  JUDGE_FORM,
  startJudgedCandidate,
} from "@ktrader/core/watch/candidate-judge"
import type { JudgedCandidate } from "@ktrader/core/watch/candidate-judge"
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

/** The midnight that ends the last day of the sound tests. */
const END = (PLACE + 2) * DAY
/** The sound tests with these changes to the first of the two candidates. */
const withFirst = (changes: Partial<JudgedCandidate>): CandidateTestsRecord =>
  sound({ judged: [{ ...judged(1), ...changes }, judged(2)] })

const earnedAt = (ts: number, isNew = true) => ({
  ts,
  found: 0,
  isNew,
  wealth: 30,
  bar: 20,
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
    ["no form", { ...sound(), form: undefined }, "cannot be read"],
    [
      "a place that was earned without a word on its idea",
      withFirst({
        last: END,
        earned: { ...earnedAt(END), isNew: undefined },
      } as unknown as Partial<JudgedCandidate>),
      "cannot be read",
    ],
    [
      "an end that is no midnight",
      sound({ through: (PLACE + 2) * DAY + 1 }),
      "no midnight",
    ],
    [
      "a round before the first day",
      sound({ through: null, gaps: [] }),
      "closed after the last day",
    ],
    [
      "a round that closed after the last day",
      withFirst({ last: END + 1 }),
      "closed after the last day",
    ],
    [
      "a place that was earned after the last day",
      withFirst({ last: END, earned: earnedAt(END + 1) }),
      "closed after the last day",
    ],
    [
      "a test that ended after the last day",
      withFirst({ last: END, stopped: { ts: END + 1, why: "more_contracts" } }),
      "closed after the last day",
    ],
    [
      "rounds of a candidate without the close of the last",
      withFirst({ last: null, test: { ...judged(1).test, seen: 1 } }),
      "do not say when its last one closed",
    ],
    [
      "refused rounds of a candidate without the close of the last",
      withFirst({ last: null, test: { ...judged(1).test, refused: 1 } }),
      "do not say when its last one closed",
    ],
    [
      "a place that was earned without a round",
      withFirst({ last: null, earned: earnedAt(END) }),
      "do not say when its last one closed",
    ],
    [
      "a test that ended without a round",
      withFirst({ last: null, stopped: { ts: END, why: "more_contracts" } }),
      "do not say when its last one closed",
    ],
    [
      "a place of an idea that nobody earned one for before",
      withFirst({ last: END, earned: earnedAt(END, false) }),
      "none that was the first of its idea",
    ],
    [
      "a gap that ends before it begins",
      sound({
        gaps: [{ ...part("ONE"), first: PLACE, last: PLACE - 1 }],
      }),
      "ends before it begins",
    ],
    [
      "a gap on the day after the last one",
      sound({ gaps: [{ ...part("ONE"), first: PLACE, last: PLACE + 2 }] }),
      "a gap on a day that they do not say was judged",
    ],
    [
      "a gap before a day was judged",
      sound({ through: null, judged: [judged(1)] }),
      "a gap on a day that they do not say was judged",
    ],
    [
      "a gap that says it did not wait",
      {
        ...sound(),
        gaps: [{ ...part("ONE"), first: PLACE, last: PLACE, waited: false }],
      },
      "cannot be read",
    ],
    [
      "a wait for a day that was judged",
      sound({ waits: { day: PLACE + 1, since: END } }),
      "wait for a day that was judged already",
    ],
    [
      "a wait that began before the day had ended",
      sound({ waits: { day: PLACE + 2, since: END + DAY - 1 } }),
      "since a moment before it ended",
    ],
    [
      "a wait with a field too many",
      { ...sound(), waits: { day: PLACE + 2, since: END + DAY, more: 1 } },
      "cannot be read",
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

  it.each<[string, unknown]>([
    ["in an earlier form", sound({ form: "j1" })],
    [
      // The first form did not say whether a find was the first of its idea.
      "in an earlier form, with a place that was earned",
      {
        ...sound({ form: "j1" }),
        judged: [
          {
            ...judged(1),
            last: END,
            earned: { ts: END, found: 0, wealth: 30, bar: 20 },
          },
        ],
      },
    ],
    [
      "in a form that this version does not know",
      { form: "j9", accepted: CANDIDATES_ACCEPTED, rounds: "elsewhere" },
    ],
    ["for another accepted share", sound({ accepted: 0.2 })],
  ])(
    "begins anew when the tests were counted %s, and names the version to write over",
    async (_, document) => {
      const store = await storeWith(document)
      const { record, etag, problem } = await readCandidateTests(store)
      expect(record).toEqual(startCandidateTests())
      expect(problem).toBeNull()
      expect(etag).not.toBeNull()
      expect(
        await candidateTestsDocument.replace(store, sound(), etag)
      ).not.toBeNull()
      expect((await readCandidateTests(store)).record).toEqual(sound())
    }
  )

  it.each<[string, CandidateTestsRecord]>([
    [
      "rounds, a place and an end up to the last day",
      withFirst({
        last: END,
        test: { ...judged(1).test, seen: 3, refused: 1 },
        earned: earnedAt(END - 1),
        stopped: { ts: END, why: "more_contracts" },
      }),
    ],
    [
      "a candidate that was dropped without a round",
      withFirst({ last: null, stopped: { ts: END, why: "time_over" } }),
    ],
    [
      "a gap on the last day, in which each day waited in vain",
      sound({
        gaps: [{ ...part("ONE"), first: PLACE, last: PLACE + 1, waited: true }],
      }),
    ],
    [
      "a wait for the next day, since its end",
      sound({ waits: { day: PLACE + 2, since: END + DAY } }),
    ],
    [
      // The judge leaves out days before the first entry, so the day it waits with can
      // lie after the next.
      "a wait for a later day",
      sound({ waits: { day: PLACE + 9, since: END + 9 * DAY } }),
    ],
    [
      "a wait before the first day was judged",
      sound({
        through: null,
        judged: [judged(1)],
        gaps: [],
        waits: { day: PLACE, since: (PLACE + 1) * DAY },
      }),
    ],
  ])("reads %s", async (_, document) => {
    const store = await storeWith(document)
    expect(await readCandidateTests(store)).toMatchObject({
      record: document,
      problem: null,
    })
  })

  it("takes a gap up to the last day whose end a moment can hold", async () => {
    const gaps = [{ ...part("ONE"), first: 0, last: 2_932_895 }]
    const store = await storeWith(sound({ gaps, through: 2_932_896 * DAY }))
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
  const entry = (
    place: number,
    hash = `hash-${place.toString()}`,
    ts = PLACE * DAY
  ) => ({ place, hash, ts })

  it("has nothing to say while every test belongs to the entry at its place", () => {
    const entries = [entry(1), entry(2), entry(3)]
    // The judge has not met the third entry yet.
    for (const tests of [[], [judged(1)], [judged(1), judged(2)]])
      expect(candidateTestsListProblem(entries, { judged: tests })).toBeNull()
    expect(candidateTestsListProblem([], { judged: [] })).toBeNull()
  })

  it.each<[string, ReturnType<typeof entry>[], number[], string]>([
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
    [
      "a test that begins before its entry",
      [entry(1), entry(2, "hash-2", PLACE * DAY + 1)],
      [1, 2],
      "The test at place 2 counts markets that opened before its entry was written down.",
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
