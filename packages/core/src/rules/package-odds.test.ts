/**
 * A rule whose odds come from a package of contract types (`entry.numbers` "package"): what
 * it has to say, who can read it, and that nothing of this repository works out odds for it.
 * How the bot asks the package is tested in `apps/bot/src/package-odds.test.ts`.
 */
import { describe, expect, it } from "vitest"

import { ruleProgram } from "../factory/rule-program"
import { numbersOf, onNight, marketsWith } from "../pricing/nightly"
import type { Entry } from "../rule"
import { fromRule } from "../search/translate"
import { backtestProblem, savedDaysProblem } from "../sim/backtest"
import { barsFrom, ruleWith } from "../sim/testing"
import { toBody } from "../strategy/body"
import { contentHash } from "../strategy/canonical"
import { readBody } from "../strategy/upgrade"
import { engineNeeded } from "../strategy/version"
import { playWindow } from "../strategy/window"
import { ruleInWords } from "./describe"
import { parseRule } from "./schema"
import { tradeHash } from "./trade-hash"

type Edge = Extract<Entry, { kind: "edge" }>
const PLAIN: Edge = { kind: "edge", minEdge: 1, odds: "blended" }
const PACKAGE: Edge = {
  ...PLAIN,
  numbers: "package",
  modelVersion: "sample-1",
}
const rule = ruleWith({ entry: PACKAGE })

const problemsOf = (entry: object, changes = {}): (string | undefined)[] => {
  const parsed = parseRule({ ...ruleWith(), ...changes, entry })
  return parsed.ok ? [] : parsed.problems.map(({ field }) => field)
}

describe("a rule with odds from a package", () => {
  it("is read, and names the version of the model that it was made for", () => {
    expect(parseRule(rule)).toEqual({ ok: true, rule })
    expect(problemsOf({ ...PLAIN, numbers: "package" })).toEqual([
      "entry.modelVersion",
    ])
    for (const modelVersion of ["", "a b", 1])
      expect(problemsOf({ ...PACKAGE, modelVersion })).toEqual([
        "entry.modelVersion",
      ])
  })

  it("is the only one that names a model", () => {
    for (const numbers of [undefined, "nightly"])
      expect(problemsOf({ ...PACKAGE, numbers })).toEqual([
        "entry.modelVersion",
      ])
  })

  it("is not one for all levels of an hour, whose tails no package has", () => {
    const secondsLeft = { min: 60, max: 900 }
    const ladder = {
      market: "ladder",
      every: 60,
      filters: { ...rule.filters, secondsLeft },
    }
    expect(problemsOf({ ...PACKAGE, odds: "model" }, ladder)).toContain(
      "entry.numbers"
    )
  })

  it("is another strategy than the same rule with other odds or another model", () => {
    const others = [
      rule,
      ruleWith({ entry: PLAIN }),
      ruleWith({ entry: { ...PLAIN, numbers: "nightly" } }),
      ruleWith({ entry: { ...PACKAGE, modelVersion: "sample-2" } }),
    ]
    for (const hashOf of [
      tradeHash,
      (one: typeof rule) => contentHash(toBody(one, "sample-btc-15m")),
    ])
      expect(new Set(others.map(hashOf)).size).toBe(others.length)
    const body = toBody(rule, "sample-btc-15m")
    expect(readBody(JSON.parse(JSON.stringify(body)))).toEqual({
      ok: true,
      body,
    })
  })

  it("needs the newest engine, whatever else it asks for, and no other rule does", () => {
    const { order } = rule
    expect(engineNeeded({ entry: PACKAGE, order })).toBe(11)
    const pace = { perMinute: 2, entries: "change", exits: "change" } as const
    expect(engineNeeded({ entry: PACKAGE, order, pace })).toBe(11)
    expect(engineNeeded({ entry: PLAIN, order, pace })).toBe(10)
    const nightly = { ...PLAIN, numbers: "nightly" } as const
    expect(engineNeeded({ entry: nightly, order })).toBe(5)
  })

  it("says so in words, and not that its numbers are learned each night", () => {
    const { parts, sentence } = ruleInWords(rule)
    for (const words of [sentence, parts.map(({ text }) => text).join()]) {
      expect(words).toContain(", worked out by the model sample-1 of a package")
      expect(words).not.toContain("each night")
    }
  })
})

describe("nothing here works out odds for such a rule", () => {
  const rows = Array.from({ length: 15 }, () => [40, 42] as const)
  const bars = {
    ...barsFrom(rows),
    odds: Uint16Array.from(rows, () => 9_000),
  }

  it("so it has none on a live contract until its package was asked", () => {
    const seen = { nightTs: 1, model: 0.9, blended: 0.8 }
    expect(onNight(numbersOf(rule), seen)).toMatchObject({
      model: null,
      blended: null,
    })
  })

  it("so a past day tells nothing about it", () => {
    const [market] = marketsWith("package", [bars])
    expect(market?.odds.every((odds) => odds === 0)).toBe(true)
    const own = { odds: "model" } as const
    const legs = [
      { id: "package", rule: { ...rule, entry: { ...PACKAGE, ...own } } },
      { id: "plain", rule: { ...rule, entry: { ...PLAIN, ...own } } },
    ]
    const { trades } = playWindow(bars, legs, () => [])
    expect(trades.get("package")).toEqual([])
    // By the engine's own odds it buys on that day.
    expect(trades.get("plain")).not.toEqual([])
  })

  it("so the search has no condition for it", () => {
    for (const odds of ["model", "blended"] as const)
      expect(fromRule({ ...rule, entry: { ...PACKAGE, odds } })).toBe(
        "Its odds come from a package of contract types."
      )
  })

  it("and whoever asks for a test hears why there is none", () => {
    for (const problem of [
      savedDaysProblem(rule),
      backtestProblem(rule, [bars]),
    ])
      expect(problem).toContain("odds from a package of contract types")
    expect(() => ruleProgram(rule, { delayMs: 500 })).toThrow(
      "odds from a package of contract types"
    )
  })
})
