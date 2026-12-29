import { describe, expect, it } from "vitest"

import { ruleChecksum } from "../bot"
import { EVERY_MINUTE, LEARNED_ODDS } from "../rules/learned-odds"
import { parseRule } from "../rules/schema"
import {
  bodyHash,
  findStrategy,
  findVersion,
  STRATEGIES,
  STRATEGY_VERSIONS,
  versionName,
  versionOf,
} from "./catalog"

describe("the list of strategies", () => {
  it("has a name of its own for every version", () => {
    const ids = STRATEGY_VERSIONS.map(({ id }) => id)
    const hashes = STRATEGY_VERSIONS.map(({ hash }) => hash)
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(hashes).size).toBe(hashes.length)
  })

  it("counts the versions of each strategy from 1", () => {
    for (const { id, versions } of STRATEGIES)
      expect(versions.map((one) => [one.id, one.strategyId, one.n])).toEqual(
        versions.map((_, index) => [`${id}@${index + 1}`, id, index + 1])
      )
  })

  it.each(STRATEGY_VERSIONS)("holds a rule that can trade: $id", ({ rule }) => {
    expect(parseRule(rule).ok).toBe(true)
  })

  // A version is never edited. When one of these fails, add a version instead.
  it.each([
    ["learned-odds@1", "r1-1b6d588ca912fe0f84f8644cd82d"],
    ["learned-odds@2", "r1-0847eec978deb71d3b1611a67156"],
    ["learned-odds@3", "r1-1283cd2029a5481415563c7d9019"],
    ["learned-odds@4", "r1-0777cd13f675da1e3104c1d205a5"],
    ["patient-favorite@1", "r1-08edf12cac8474089108ecd39002"],
  ])("still trades %s as it was tested", (id, checksum) => {
    expect(ruleChecksum(findVersion(id)!.rule)).toBe(checksum)
  })

  it("says what each one bets on in one line and without promises", () => {
    for (const { note } of [...STRATEGIES, ...STRATEGY_VERSIONS]) {
      expect(note.length).toBeLessThan(200)
      expect(note).not.toMatch(/—|–|guarantee|always wins|safe|risk-free|\n/i)
    }
  })

  it("only pays 70¢ or more in the favorites version", () => {
    const { rule } = findVersion("learned-odds@4")!
    expect(rule).toEqual({
      ...EVERY_MINUTE,
      filters: { ...EVERY_MINUTE.filters, price: { min: 70, max: 98 } },
    })
  })
})

describe("the version of a rule", () => {
  it("is found whatever the size", () => {
    const large = {
      ...LEARNED_ODDS,
      size: { kind: "contracts", contracts: 500 } as const,
    }
    expect(versionOf(large)?.id).toBe("learned-odds@1")
    expect(bodyHash(large)).toBe(bodyHash(LEARNED_ODDS))
  })

  it("is nothing for a rule of the owner's own", () => {
    expect(versionOf({ ...LEARNED_ODDS, cooldown: 77 })).toBeNull()
  })

  it("is not found under a wrong id", () => {
    expect(findVersion("learned-odds@99")).toBeNull()
    expect(findStrategy("late-favorite")).toBeNull()
  })

  it("has a name that says which strategy it belongs to", () => {
    expect(versionName(findVersion("learned-odds@2")!)).toBe(
      "Learned odds 2: every minute"
    )
  })
})
