/** What a rule with a pace of its own (`Rule.pace`) may say, how it is named and how it is put into words. */
import { describe, expect, it } from "vitest"

import type { Pace, Rule } from "../rule"
import { ruleWith } from "../sim/testing"
import { ruleInWords } from "./describe"
import {
  ENTRIES_BY_CHANGE,
  ENTRIES_BY_TURN,
  EXITS_BY_CHANGE,
  EXITS_BY_TURN,
} from "./pace-test"
import { parseRule } from "./schema"
import { backtestHash, plainRule, tradeHash } from "./trade-hash"

const ALL = [ENTRIES_BY_TURN, ENTRIES_BY_CHANGE, EXITS_BY_TURN, EXITS_BY_CHANGE]
const withPace = (rule: Rule, changes: Partial<Pace>): Rule => ({
  ...rule,
  pace: { entries: "change", exits: "change", perMinute: 20, ...changes },
})
const problemsOf = (rule: unknown): string[] => {
  const parsed = parseRule(rule)
  return parsed.ok ? [] : parsed.problems.map(({ field }) => field)
}

describe("the pace of a rule", () => {
  it("is read back as it was written in the four rules of the test", () => {
    for (const rule of ALL) expect(parseRule(rule)).toEqual({ ok: true, rule })
  })

  it("differs in nothing but itself within each pair", () => {
    const plain = ({ pace: _, ...rule }: Rule) => rule
    expect(plain(ENTRIES_BY_CHANGE)).toEqual(plain(ENTRIES_BY_TURN))
    expect(plain(EXITS_BY_CHANGE)).toEqual(plain(EXITS_BY_TURN))
  })

  it("is refused where the rule or the bot could not keep to it", () => {
    const free = ruleWith({})
    expect(problemsOf(withPace(free, {}))).toEqual([])
    // Nobody hears the whole book of these, and a rule without turns has none to wait for.
    expect(problemsOf(withPace({ ...free, market: "above" }, {}))).toContain(
      "pace"
    )
    expect(problemsOf(withPace(free, { entries: "turn" }))).toEqual(["pace"])
    expect(problemsOf(withPace(free, { moveBy: 1 }))).toEqual(["pace.moveBy"])
    expect(problemsOf(withPace(free, { perMinute: 3 }))).toEqual([
      "pace.perMinute",
    ])
  })

  it("gives a rule another name for its trades, and the cap none for a test that counts no orders", () => {
    expect(new Set(ALL.map(tradeHash)).size).toBe(ALL.length)
    const roomier = withPace(ENTRIES_BY_CHANGE, {
      exits: "turn",
      perMinute: 60,
    })
    expect(tradeHash(roomier)).not.toBe(tradeHash(ENTRIES_BY_CHANGE))
    expect(backtestHash(roomier)).toBe(backtestHash(ENTRIES_BY_CHANGE))
  })

  it("keeps the seconds of a window apart only for a rule that buys between turns", () => {
    const later = (rule: Rule): Rule => ({
      ...rule,
      filters: { ...rule.filters, secondsLeft: { min: 110, max: 850 } },
    })
    expect(tradeHash(later(ENTRIES_BY_TURN))).toBe(tradeHash(ENTRIES_BY_TURN))
    expect(tradeHash(later(ENTRIES_BY_CHANGE))).not.toBe(
      tradeHash(ENTRIES_BY_CHANGE)
    )
    const often = { ...ENTRIES_BY_CHANGE, maxEntries: 99 }
    expect(plainRule(often).maxEntries).toBe(14)
  })

  it("is said in words, and a rule without one says nothing of it", () => {
    const { parts, sentence } = ruleInWords(EXITS_BY_CHANGE)
    expect(parts.at(-1)).toEqual({
      label: "Pace",
      text: "buys in its turns, looks whether to get out at every change, up to 20 orders and cancels a minute",
    })
    expect(sentence).toContain(
      "Looks whether to buy in its turns, and whether to get out at every change."
    )
    expect(
      ruleInWords(ruleWith({})).parts.map(({ label }) => label)
    ).not.toContain("Pace")
  })
})
