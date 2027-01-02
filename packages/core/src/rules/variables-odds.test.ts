/**
 * A rule whose odds come from a model over variables (`entry.numbers` "variables"): what it
 * has to say, who can read it, and what it does while it has no odds. The model itself is
 * tested in `models/`.
 */
import { describe, expect, it, vi } from "vitest"

import { ruleProgram } from "../factory/rule-program"
import { marketsWith, numbersOf, onNight } from "../pricing/nightly"
import type { Entry, Rule } from "../rule"
import { needsOf } from "../watch/candidate-day"
import { fromRule } from "../search/translate"
import { backtestProblem, savedDaysProblem } from "../sim/backtest"
import { NEW_RULE_STATE, stepRule } from "../sim/rule-engine"
import {
  barsFrom,
  orderWith,
  ruleWith,
  viewWith,
  NO_EXIT,
} from "../sim/testing"
import { toBody } from "../strategy/body"
import { contentHash } from "../strategy/canonical"
import { readBody } from "../strategy/upgrade"
import { ENGINE_VERSION, engineGap, engineNeeded } from "../strategy/version"
import { playWindow } from "../strategy/window"
import { CONTRACT } from "../units"
import { ruleInWords } from "./describe"
import { parseRule } from "./schema"
import { tradeHash } from "./trade-hash"

const HASH = "3f2a9c1b".repeat(8)

type Edge = Extract<Entry, { kind: "edge" }>
const PLAIN: Edge = { kind: "edge", minEdge: 1, odds: "model" }
const VARIABLES: Edge = { ...PLAIN, numbers: "variables", modelVersion: HASH }
const rule = ruleWith({ entry: VARIABLES })

const problemsOf = (
  entry: object,
  changes = {}
): [field: string, message: string][] => {
  const parsed = parseRule({ ...ruleWith(), ...changes, entry })
  return parsed.ok
    ? []
    : parsed.problems.map(({ field, message }) => [field, message])
}

describe("a rule with odds from a model over variables", () => {
  it("is read, and names the model by the hash of its document", () => {
    expect(parseRule(rule)).toEqual({ ok: true, rule })
    for (const modelVersion of [
      undefined,
      "sample-1",
      HASH.slice(1),
      `${HASH}0`,
      HASH.toUpperCase(),
    ])
      expect(problemsOf({ ...VARIABLES, modelVersion })).toEqual([
        ["entry.modelVersion", expect.stringContaining("Give the hash")],
      ])
  })

  it("takes the odds of the model as they are", () => {
    expect(problemsOf({ ...VARIABLES, odds: "blended" })).toEqual([
      ["entry.odds", expect.stringContaining('Set this to "model"')],
    ])
  })

  it("is for up-or-down contracts alone", () => {
    for (const market of ["above", "range", "ladder"] as const) {
      const ladder = market === "ladder" && {
        every: 60,
        filters: { ...rule.filters, secondsLeft: { min: 60, max: 900 } },
      }
      expect(problemsOf(VARIABLES, { market, ...ladder }), market).toEqual([
        ["entry.numbers", expect.stringContaining("Choose that market")],
      ])
    }
  })

  it("is another strategy than the same rule with other odds or another model", () => {
    const others = [
      rule,
      ruleWith({ entry: PLAIN }),
      ruleWith({ entry: { ...PLAIN, numbers: "nightly" } }),
      ruleWith({ entry: { ...VARIABLES, numbers: "package" } }),
      ruleWith({ entry: { ...VARIABLES, modelVersion: "0".repeat(64) } }),
    ]
    for (const hashOf of [
      tradeHash,
      (one: Rule) => contentHash(toBody(one, "sample-btc-15m")),
    ])
      expect(new Set(others.map(hashOf)).size).toBe(others.length)
    const body = toBody(rule, "sample-btc-15m")
    expect(readBody(JSON.parse(JSON.stringify(body)))).toEqual({
      ok: true,
      body,
    })
  })

  it("needs engine 12, so a bot with the engine before it refuses the rule", () => {
    const { order } = rule
    const pace = { perMinute: 2, entries: "change", exits: "change" } as const
    expect(engineNeeded({ entry: VARIABLES, order, pace })).toBe(12)
    // This code scores no model over variables, so it refuses the rule itself.
    expect(engineGap({ engine: ENGINE_VERSION }, rule)).toEqual({
      needed: 12,
      has: 11,
    })
    expect(engineGap({ engine: 12 }, rule)).toBeNull()
  })

  it("says so in words, with the start of the hash", () => {
    const { parts, sentence } = ruleInWords(rule)
    for (const words of [sentence, parts.map(({ text }) => text).join()]) {
      expect(words).toContain("by model 3f2a9c1b")
      expect(words).not.toContain(HASH.slice(0, 9))
      expect(words).not.toContain("package")
      expect(words).not.toContain("each night")
    }
  })
})

describe("the engine has no odds for such a rule", () => {
  const rows = Array.from({ length: 15 }, () => [40, 42] as const)
  const bars = {
    ...barsFrom(rows),
    odds: Uint16Array.from(rows, () => 9_000),
  }

  it("so it has none on a live contract until somebody puts them in place", () => {
    const seen = { nightTs: 1, model: 0.9, blended: 0.8 }
    expect(onNight(numbersOf(rule), seen)).toMatchObject({
      model: null,
      blended: null,
    })
  })

  it("so a past day tells nothing about it, whatever odds the day has", () => {
    const nightly = { ...bars, numbers: "nightly" } as const
    for (const day of [bars, nightly]) {
      const [market] = marketsWith("variables", [day])
      expect(market?.odds.every((odds) => odds === 0)).toBe(true)
    }
    const legs = [
      { id: "variables", rule },
      { id: "plain", rule: ruleWith({ entry: PLAIN }) },
    ]
    const { trades } = playWindow(bars, legs, () => [])
    expect(trades.get("variables")).toEqual([])
    // By the engine's own odds it buys on that day.
    expect(trades.get("plain")).not.toEqual([])
  })

  it("and a past day asks nothing of the learned numbers for it", () => {
    const trustIn = vi.fn(() => [])
    playWindow(bars, [{ id: "variables", rule }], trustIn)
    expect(trustIn).not.toHaveBeenCalled()
  })

  it("and the odds of another model are not those of the rule's", () => {
    const { entry } = rule
    const own = entry.kind === "edge" ? entry.modelVersion : undefined
    expect(own).toBeDefined()
    const by = (modelVersion?: string) =>
      backtestProblem(rule, [{ ...bars, numbers: "variables", modelVersion }])
    expect(by(own)).toBeNull()
    for (const other of ["0".repeat(64), undefined])
      expect(by(other)).toContain("odds from a model over variables")
  })

  it("and whoever asks for a test, a candidate or a search hears that", () => {
    for (const problem of [
      savedDaysProblem(rule),
      backtestProblem(rule, [bars]),
    ])
      expect(problem).toContain("odds from a model over variables")
    expect(needsOf(rule)).toEqual({
      numbers: undefined,
      trust: false,
      news: false,
    })
    expect(fromRule(rule)).toBe("Its odds come from a model over variables.")
    // The judge of the factory would take the odds of the bars for those of the model.
    expect(() => ruleProgram(rule, { delayMs: 500 })).toThrow(
      "odds from a model over variables"
    )
  })
})

/** What the bot sees of a rule without odds: `onNight` of what the engine has. */
describe("without odds", () => {
  /** YES at 48 to 50 cents, and odds of 90%, which buy it. */
  const with90 = (changes = {}) =>
    viewWith({ model: 0.9, blended: 0.9, ...changes })
  const without = (changes = {}) => onNight("variables", with90(changes))
  const kinds = (over: Rule, view = without()) =>
    stepRule(over, NEW_RULE_STATE, view).intents.map(({ kind }) => kind)

  it("buys nothing", () => {
    expect(kinds(rule, with90())).toEqual(["place"])
    expect(kinds(rule)).toEqual([])
  })

  it("takes back the bid that waits", () => {
    const waiting = ruleWith({
      entry: VARIABLES,
      order: {
        kind: "wait",
        offset: 0,
        cancelAfter: 60,
        cancelOnMove: null,
      },
    })
    const placed = stepRule(waiting, NEW_RULE_STATE, with90())
    const [intent] = placed.intents
    if (intent?.kind !== "place") throw new Error("No bid was placed.")
    const orders = [orderWith({ ...intent.request, clientId: "run-1" })]
    const later = (view: typeof viewWith) =>
      stepRule(waiting, placed.state, view({ orders })).intents
    expect(later(with90)).toEqual([])
    expect(later(without)).toEqual([
      {
        kind: "cancel",
        clientId: "run-1",
        reason: "The odds are not known.",
      },
    ])
  })

  it("still sells what it holds at its prices", () => {
    const selling = ruleWith({
      entry: VARIABLES,
      exit: { ...NO_EXIT, target: 5, targetStyle: "take", onReversal: true },
    })
    // Bought at 40 cents, and the bid is 48: the target is reached.
    const position = {
      ...viewWith().position,
      qty: CONTRACT,
      avgEntry: 4_000,
    }
    const { intents } = stepRule(selling, NEW_RULE_STATE, without({ position }))
    expect(intents).toMatchObject([
      { kind: "place", request: { book: "ask", reduceOnly: true } },
    ])
  })
})
