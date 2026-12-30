/**
 * The tests of the list of candidate rules, in these parts:
 *
 * 1. `addCandidate`: what gets a place, what an entry holds, and each refusal with its
 *    sentence
 * 2. `candidateListProblem`: each way in which a stored list can be wrong. A changed
 *    field is tried with every hash worked out anew (`rehashed`), so only the check of
 *    that field can find it
 * 3. a damaged list: it takes no new candidate
 * 4. `candidateAs` and `countsForCandidate`
 */
import { describe, expect, it } from "vitest"

import type { Rule } from "../rule"
import { FAVORITES, FAVORITES_PAY_MORE } from "../rules/favorites"
import { LEARNED_ODDS } from "../rules/learned-odds"
import { parseRule } from "../rules/schema"
import { parseBody } from "../strategy/body"
import { bodyHash } from "../strategy/catalog"
import { sha256 } from "../strategy/sha256"
import { PRICE_ONE } from "../units"
import {
  addCandidate,
  candidateAs,
  candidateListProblem,
  countsForCandidate,
  MOST_CANDIDATE_SERIES,
  MOST_CLAIM_LENGTH,
} from "./candidate-list"
import type { CandidateEntry, CandidateWish } from "./candidate-list"

const NOW = Date.UTC(2027, 0, 5, 12)
const MINUTE = 60_000

const wish = (
  rule: unknown,
  more: Partial<CandidateWish> = {}
): CandidateWish => ({
  rule,
  series: ["KXETH15M"],
  line: 0,
  claim: "The side that costs 70¢ or more wins more often than its price says.",
  by: { kind: "agent", id: "shepherd" },
  ...more,
})

/** A list with one entry for each wish, a minute apart. Fails the test when one is refused. */
function listOf(...wishes: CandidateWish[]): CandidateEntry[] {
  let entries: CandidateEntry[] = []
  for (const [i, one] of wishes.entries()) {
    const added = addCandidate(entries, one, NOW + i * MINUTE)
    if (!added.ok) throw new Error(added.problem)
    entries = added.entries
  }
  return entries
}

/** What a refused wish answers. Fails the test when it was written down. */
function refusal(
  entries: readonly CandidateEntry[],
  one: CandidateWish,
  ts = NOW + 60 * MINUTE
) {
  const added = addCandidate(entries, one, ts)
  if (added.ok) throw new Error("It was written down.")
  return added
}

/**
 * The hash of an entry, worked out here a second time in the form "c1". With it a test
 * changes a field and keeps every hash sound, as somebody would who changes the list
 * with care: then only the check of that field can find the change.
 */
const hashAgain = (
  before: string,
  { place, ts, bodyHash: name, series, line, claim, by }: CandidateEntry
): string =>
  sha256(
    JSON.stringify([
      "c1",
      before,
      place,
      ts,
      name,
      series,
      line,
      claim,
      by.kind,
      by.id,
    ])
  )

/** The list with every hash worked out anew. */
function rehashed(entries: readonly CandidateEntry[]): CandidateEntry[] {
  let before = ""
  return entries.map((entry) => {
    before = hashAgain(before, entry)
    return { ...entry, hash: before }
  })
}

const THREE = (): CandidateEntry[] =>
  listOf(
    wish(FAVORITES),
    wish(FAVORITES_PAY_MORE, { by: { kind: "person", id: "user-1" } }),
    wish(LEARNED_ODDS, { series: ["KXSOL15M", "KXETH15M"], line: 100 })
  )

describe("addCandidate", () => {
  it("gives the first candidate place 1 and every next one the place after", () => {
    const entries = THREE()
    expect(entries.map(({ place }) => place)).toEqual([1, 2, 3])
    expect(entries.map(({ ts }) => ts)).toEqual([
      NOW,
      NOW + MINUTE,
      NOW + 2 * MINUTE,
    ])
    expect(candidateListProblem(entries)).toBeNull()
  })

  it("writes down everything that the test needs before its first round", () => {
    const [, , third] = THREE()
    expect(third).toMatchObject({
      place: 3,
      bodyHash: bodyHash(LEARNED_ODDS),
      series: ["KXETH15M", "KXSOL15M"],
      line: 100,
      claim:
        "The side that costs 70¢ or more wins more often than its price says.",
      by: { kind: "agent", id: "shepherd" },
    })
    expect(third?.hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it("leaves the list that it was given as it is", () => {
    const before = listOf(wish(FAVORITES))
    const copy = JSON.parse(JSON.stringify(before)) as CandidateEntry[]
    const added = addCandidate(before, wish(LEARNED_ODDS), NOW + MINUTE)
    expect(added.ok).toBe(true)
    expect(before).toEqual(copy)
  })

  it("keeps the rule without its size, so the same rule with another size is the same candidate", () => {
    const entries = listOf(wish(FAVORITES))
    expect(entries[0]?.body).not.toHaveProperty("size")
    const larger: Rule = {
      ...FAVORITES,
      size: { kind: "contracts", contracts: 7 },
    }
    expect(larger.size).not.toEqual(FAVORITES.size)
    const answer = refusal(entries, wish(larger))
    expect(answer.error).toBe("listed")
    expect(answer.problem).toMatch(/place 1\b/)
  })

  it("takes the same rule for the same candidate, whatever the order of its fields", () => {
    const turned = Object.fromEntries(Object.entries(FAVORITES).reverse())
    expect(Object.keys(turned)).not.toEqual(Object.keys(FAVORITES))
    expect(refusal(listOf(wish(FAVORITES)), wish(turned)).error).toBe("listed")
  })

  it("takes a changed rule for a new candidate, with a new place", () => {
    const changed: Rule = {
      ...FAVORITES,
      filters: {
        ...FAVORITES.filters,
        price: { ...FAVORITES.filters.price, min: 71 },
      },
    }
    const entries = listOf(wish(FAVORITES), wish(changed))
    expect(entries[1]?.place).toBe(2)
    expect(entries[1]?.bodyHash).not.toBe(entries[0]?.bodyHash)
  })

  it("takes the same rule on other series for another candidate, and the order of the series makes none", () => {
    const entries = listOf(
      wish(FAVORITES, { series: ["KXETH15M"] }),
      wish(FAVORITES, { series: ["KXETH15M", "KXSOL15M"] })
    )
    expect(entries.map(({ place }) => place)).toEqual([1, 2])
    const answer = refusal(
      entries,
      wish(FAVORITES, { series: ["KXSOL15M", "KXETH15M"] })
    )
    expect(answer.error).toBe("listed")
    expect(answer.problem).toMatch(/place 2\b/)
  })

  it("refuses what is no rule, and says where a rule does not work", () => {
    expect(refusal([], wish(null)).error).toBe("bad_rule")
    expect(refusal([], wish("buy low")).error).toBe("bad_rule")
    const answer = refusal([], wish({ ...FAVORITES, maxEntries: -1 }))
    expect(answer.error).toBe("bad_rule")
    expect(answer.problem).toMatch(/maxEntries/)
  })

  it.each([
    ["none", []],
    ["one twice", ["KXETH15M", "KXETH15M"]],
    ["one that is no id", ["KXETH15M", "two words"]],
    ["one that is a missing value", ["undefined"]],
    [
      "too many",
      Array.from(
        { length: MOST_CANDIDATE_SERIES + 1 },
        (_, i) => `S${i.toString()}`
      ),
    ],
  ])("refuses series that are %s", (_, series) => {
    expect(refusal([], wish(FAVORITES, { series })).error).toBe("bad_series")
  })

  it("takes as many series as it says it does", () => {
    const series = Array.from(
      { length: MOST_CANDIDATE_SERIES },
      (_, i) => `S${i.toString()}`
    )
    expect(listOf(wish(FAVORITES, { series }))[0]?.series).toHaveLength(
      MOST_CANDIDATE_SERIES
    )
  })

  it.each([
    -1,
    PRICE_ONE,
    PRICE_ONE + 1,
    // Dollars or cents with a fraction: a line is a whole `Price`.
    0.01,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    "100",
    null,
  ])("refuses the line %s", (line) => {
    const answer = refusal([], wish(FAVORITES, { line: line as number }))
    expect(answer.error).toBe("bad_line")
    expect(answer.problem).toMatch(/1\/10,000 of a dollar/)
  })

  it("takes a line from zero to just below a dollar", () => {
    expect(listOf(wish(FAVORITES, { line: 0 }))[0]?.line).toBe(0)
    expect(listOf(wish(FAVORITES, { line: PRICE_ONE - 1 }))[0]?.line).toBe(
      PRICE_ONE - 1
    )
  })

  it.each([
    ["an empty one", ""],
    ["one with a space before it", " It wins."],
    ["one with a line break after it", "It wins.\n"],
    ["one that is too long", "a".repeat(MOST_CLAIM_LENGTH + 1)],
  ])("refuses a claim that is %s", (_, claim) => {
    expect(refusal([], wish(FAVORITES, { claim })).error).toBe("bad_claim")
  })

  it("takes a claim of the longest length", () => {
    const claim = "a".repeat(MOST_CLAIM_LENGTH)
    expect(listOf(wish(FAVORITES, { claim }))[0]?.claim).toBe(claim)
  })

  it("refuses a candidate that does not say who wrote it down", () => {
    for (const by of [
      { kind: "agent", id: "" },
      { kind: "agent", id: "null" },
      { kind: "program", id: "shepherd" },
    ])
      expect(
        refusal([], wish(FAVORITES, { by: by as CandidateWish["by"] })).error
      ).toBe("bad_writer")
  })

  it("keeps nothing of the writer but the kind and the id", () => {
    const by = { kind: "agent" as const, id: "shepherd", token: "secret" }
    expect(listOf(wish(FAVORITES, { by }))[0]?.by).toEqual({
      kind: "agent",
      id: "shepherd",
    })
  })

  it("refuses a time before the newest entry, and says to try again", () => {
    const entries = listOf(wish(FAVORITES))
    const early = refusal(entries, wish(LEARNED_ODDS), NOW - 1)
    expect(early.error).toBe("bad_time")
    expect(early.problem).toMatch(/later time than now. Try again in a minute/)
  })

  it("refuses a time that is no moment", () => {
    // Seconds in the place of milliseconds, half a millisecond, and no number.
    for (const ts of [NOW / 1_000, NOW + 0.5, Number.NaN]) {
      const answer = refusal(listOf(wish(FAVORITES)), wish(LEARNED_ODDS), ts)
      expect(answer.error, ts.toString()).toBe("bad_time")
      expect(answer.problem).toMatch(/no usable time/)
    }
  })

  it("refuses a rule that works as it was typed and not as the engine rounds it", () => {
    // 19.999 and 20.001 cents are both 20 cents to the engine, and a lowest price at
    // the highest lets nothing through.
    const tight = {
      ...FAVORITES,
      filters: {
        ...FAVORITES.filters,
        price: { min: 19.999, max: 20.001 },
      },
    }
    expect(parseRule(tight).ok).toBe(true)

    const answer = refusal([], wish(tight))
    expect(answer.error).toBe("bad_rule")
    expect(answer.problem).toMatch(/^The rule does not work at filters\.price/)
  })

  it("holds every rule in a form that the check of a stored rule passes", () => {
    for (const { body } of THREE()) {
      const checked = parseBody(body)
      expect(checked.ok && checked.body).toEqual(body)
    }
  })

  it("refuses a claim with the character with code zero, which no store keeps", () => {
    const answer = refusal([], wish(FAVORITES, { claim: "It wins.\0More." }))
    expect(answer.error).toBe("bad_claim")
    expect(answer.problem).toMatch(/code zero/)
  })

  it("takes two candidates in the same millisecond, in the order they came", () => {
    const first = addCandidate([], wish(FAVORITES), NOW)
    if (!first.ok) throw new Error(first.problem)
    const second = addCandidate(first.entries, wish(LEARNED_ODDS), NOW)
    expect(second.ok && second.entry.place).toBe(2)
  })

  it("names an entry the same way every time", () => {
    expect(THREE()).toEqual(THREE())
    // Held here, so that a change to the form of the hash does not pass unnoticed:
    // every stored list would then fail `candidateListProblem`.
    expect(listOf(wish(FAVORITES))[0]?.hash).toBe(FIRST_HASH)
  })
})

/** The hash of the first entry of `listOf(wish(FAVORITES))`, in the form "c1". */
const FIRST_HASH =
  "59dfd2be6d7f77cc854ec6df09c372cbf5dddcb6f79dff6c973ae0ddb073fbb6"

describe("candidateListProblem", () => {
  it("finds nothing in an empty list", () => {
    expect(candidateListProblem([])).toBeNull()
  })

  const change = (
    at: number,
    changed: (entry: CandidateEntry) => CandidateEntry
  ): CandidateEntry[] =>
    THREE().map((entry, index) => (index === at ? changed(entry) : entry))

  it.each<[string, (entry: CandidateEntry) => CandidateEntry]>([
    ["its time", (entry) => ({ ...entry, ts: entry.ts + 1 })],
    ["its line", (entry) => ({ ...entry, line: 200 })],
    ["its claim", (entry) => ({ ...entry, claim: "It always wins." })],
    ["its series", (entry) => ({ ...entry, series: ["KXXRP15M"] })],
    [
      "who wrote it",
      (entry) => ({
        ...entry,
        by: {
          kind: entry.by.kind === "person" ? "agent" : "person",
          id: entry.by.id,
        },
      }),
    ],
    [
      "the id of who wrote it",
      (entry) => ({ ...entry, by: { ...entry.by, id: "someone-else" } }),
    ],
    [
      "its rule",
      (entry) => ({ ...entry, body: { ...entry.body, cooldown: 77 } }),
    ],
    [
      "its rule and the name of the rule",
      (entry) => {
        const body = { ...entry.body, cooldown: 77 }
        return {
          ...entry,
          body,
          bodyHash: bodyHash({ ...body, size: FAVORITES.size }),
        }
      },
    ],
    ["its hash", (entry) => ({ ...entry, hash: "0".repeat(64) })],
  ])("finds an entry that was changed in %s", (_, changed) => {
    for (const at of [0, 1, 2])
      expect(candidateListProblem(change(at, changed))).toMatch(
        new RegExp(`place ${(at + 1).toString()}\\b`)
      )
  })

  it("names the rule when the rule was changed", () => {
    expect(
      candidateListProblem(
        change(1, (entry) => ({
          ...entry,
          body: { ...entry.body, cooldown: 77 },
        }))
      )
    ).toMatch(/rule was changed/)
  })

  it("finds an entry that was taken out, wherever it stood but at the end", () => {
    const [first, second, third] = THREE()
    if (!first || !second || !third) throw new Error("Three entries.")
    expect(candidateListProblem([second, third])).toMatch(/place 1\b/)
    expect(candidateListProblem([first, third])).toMatch(/place 2\b/)
  })

  it("finds an entry that was taken out even when the places were counted anew", () => {
    const [first, , third] = THREE()
    if (!first || !third) throw new Error("Three entries.")
    expect(candidateListProblem([first, { ...third, place: 2 }])).toMatch(
      /place 2\b.*hash/
    )
  })

  it("finds two entries that changed places", () => {
    const [first, second, third] = THREE()
    if (!first || !second || !third) throw new Error("Three entries.")
    expect(candidateListProblem([second, first, third])).not.toBeNull()
    expect(
      candidateListProblem([
        { ...second, place: 1 },
        { ...first, place: 2 },
        third,
      ])
    ).not.toBeNull()
  })

  it("finds an entry that was put in between", () => {
    const [first, second, third] = THREE()
    if (!first || !second || !third) throw new Error("Three entries.")
    const other = listOf(wish(FAVORITES, { series: ["KXXRP15M"] }))[0]
    if (!other) throw new Error("One entry.")
    expect(
      candidateListProblem([
        first,
        { ...other, place: 2, ts: first.ts },
        { ...second, place: 3 },
        { ...third, place: 4 },
      ])
    ).toMatch(/place 2\b/)
  })

  it("works the hashes out as this file does a second time", () => {
    expect(rehashed(THREE())).toEqual(THREE())
  })

  // Every hash is sound in these lists, so only the check of the field itself can
  // find what is wrong.
  it.each<[string, RegExp, (entry: CandidateEntry) => Partial<CandidateEntry>]>(
    [
      [
        "a time before the entry ahead of it",
        /has a time that is no time, or one before/,
        () => ({ ts: NOW - 1 }),
      ],
      [
        "a time that is no moment",
        /has a time that is no time/,
        ({ ts }) => ({ ts: ts + 0.5 }),
      ],
      [
        "series out of order",
        /sorted list without repeats/,
        () => ({ series: ["KXSOL15M", "KXETH15M"] }),
      ],
      [
        "a series twice",
        /sorted list without repeats/,
        () => ({ series: ["KXETH15M", "KXETH15M"] }),
      ],
      ["no series", /sorted list without repeats/, () => ({ series: [] })],
      ["half a line", /a line, a claim or a writer/, () => ({ line: 12.5 })],
      [
        "a line of a whole dollar",
        /a line, a claim or a writer/,
        () => ({ line: PRICE_ONE }),
      ],
      [
        "a claim with a space ahead",
        /a line, a claim or a writer/,
        () => ({ claim: " It wins." }),
      ],
      [
        "a claim with the character with code zero",
        /a line, a claim or a writer/,
        () => ({ claim: "It wins.\0" }),
      ],
      [
        "a writer of no kind",
        /a line, a claim or a writer/,
        ({ by }) => ({ by: { ...by, kind: "robot" as "agent" } }),
      ],
      [
        "a writer without an id",
        /a line, a claim or a writer/,
        ({ by }) => ({ by: { ...by, id: "" } }),
      ],
    ]
  )("finds %s, though every hash is sound", (_, sentence, changed) => {
    for (const at of [1, 2]) {
      const list = rehashed(
        change(at, (entry) => ({ ...entry, ...changed(entry) }))
      )
      const problem = candidateListProblem(list)
      expect(problem).toMatch(new RegExp(`place ${(at + 1).toString()}\\b`))
      expect(problem).toMatch(sentence)
    }
  })

  it("finds a rule that stands in the list twice, though every hash is sound", () => {
    const [first, second] = THREE()
    if (!first || !second) throw new Error("Two entries.")
    const twice = rehashed([
      first,
      second,
      { ...first, place: 3, ts: second.ts },
    ])
    expect(candidateListProblem(twice)).toMatch(
      /place 3\b.*holds already, on the same series/
    )
    // On other series it is another candidate.
    expect(
      candidateListProblem(
        rehashed([
          first,
          second,
          { ...first, place: 3, ts: second.ts, series: ["KXXRP15M"] },
        ])
      )
    ).toBeNull()
  })

  it("cannot see that the newest entries were cut off: what is left is a sound list", () => {
    expect(candidateListProblem(THREE().slice(0, 2))).toBeNull()
    expect(candidateListProblem(THREE().slice(0, 1))).toBeNull()
  })

  it("holds after the list was stored as JSON and read again", () => {
    const stored = JSON.parse(JSON.stringify(THREE())) as CandidateEntry[]
    expect(stored).toEqual(THREE())
    expect(candidateListProblem(stored)).toBeNull()
  })

  it("says that a rule of a schema that nobody knows cannot be named", () => {
    expect(
      candidateListProblem(
        change(0, (entry) => ({
          ...entry,
          body: { ...entry.body, schemaVersion: 99 as 1 },
        }))
      )
    ).toMatch(/place 1\b/)
  })
})

describe("a damaged list", () => {
  it("takes no new candidate", () => {
    const [first, , third] = THREE()
    if (!first || !third) throw new Error("Three entries.")
    const answer = refusal(
      [first, third],
      wish(FAVORITES, { series: ["KXXRP15M"] })
    )
    expect(answer.error).toBe("damaged_list")
    expect(answer.problem).toMatch(/place 2\b/)
    expect(answer.problem).toMatch(/Nothing is written down/)
  })
})

describe("candidateAs", () => {
  it("finds the entry of a rule on its series, and no other", () => {
    const entries = THREE()
    expect(
      candidateAs(entries, bodyHash(LEARNED_ODDS), ["KXETH15M", "KXSOL15M"])
        ?.place
    ).toBe(3)
    expect(
      candidateAs(entries, bodyHash(LEARNED_ODDS), ["KXETH15M"])
    ).toBeNull()
    expect(candidateAs(entries, "no-such-rule", ["KXETH15M"])).toBeNull()
    expect(candidateAs([], bodyHash(FAVORITES), ["KXETH15M"])).toBeNull()
  })
})

describe("countsForCandidate", () => {
  it("counts a market that opened at the entry's time or later, and none that was open before", () => {
    const [entry] = listOf(wish(FAVORITES))
    if (!entry) throw new Error("One entry.")
    expect(countsForCandidate(entry, entry.ts - 1)).toBe(false)
    expect(countsForCandidate(entry, entry.ts)).toBe(true)
    expect(countsForCandidate(entry, entry.ts + 1)).toBe(true)
    // A market of a quarter of an hour that opened ten minutes before the entry.
    expect(countsForCandidate(entry, entry.ts - 10 * MINUTE)).toBe(false)
  })
})
