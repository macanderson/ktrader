import { describe, expect, it } from "vitest"

import type { Rule } from "../rule"
import { FAVORITES, FAVORITES_PAY_MORE } from "../rules/favorites"
import { LEARNED_ODDS } from "../rules/learned-odds"
import { bodyHash } from "../strategy/catalog"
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

  it("refuses a time before the newest entry, and one that is no moment", () => {
    const entries = listOf(wish(FAVORITES))
    expect(refusal(entries, wish(LEARNED_ODDS), NOW - 1).error).toBe("bad_time")
    // Seconds in the place of milliseconds.
    expect(refusal([], wish(FAVORITES), NOW / 1_000).error).toBe("bad_time")
    expect(refusal([], wish(FAVORITES), NOW + 0.5).error).toBe("bad_time")
    expect(refusal([], wish(FAVORITES), Number.NaN).error).toBe("bad_time")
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

  it("finds a rule that stands in the list twice, though each entry is whole", () => {
    // Two lists that were each written honestly, put one after the other by hand.
    const [first] = listOf(wish(FAVORITES))
    if (!first) throw new Error("One entry.")
    expect(candidateListProblem([first, { ...first, place: 2 }])).not.toBeNull()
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
