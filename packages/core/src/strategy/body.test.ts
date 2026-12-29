import { describe, expect, it } from "vitest"

import { probeAnswers, ruleChecksum } from "../bot"
import type { Rule } from "../rule"
import { EVERY_MINUTE } from "../rules/learned-odds"
import { SAMPLE_RULES } from "../testing/sample-rules"
import { ruleHash } from "../rules/schema"
import { ruleWith } from "../sim/testing"
import { parseBody, toBody, toRule } from "./body"
import { contentHash } from "./canonical"

/** Rules of every kind, and the rule on duty in the bot. */
const RULES = [...SAMPLE_RULES, { id: "every-minute", rule: EVERY_MINUTE }]

const ONE = { kind: "contracts", contracts: 1 } as const

describe("a rule as a body and back", () => {
  it.each(RULES)("$id trades the same", ({ rule }) => {
    const back = toRule(toBody(rule, "btc-15m"), rule.size)
    expect(back).toEqual(rule)
    expect(ruleHash(back)).toBe(ruleHash(rule))
    expect(ruleChecksum(back)).toBe(ruleChecksum(rule))
  })

  it("has no size, so another size is no other strategy", () => {
    const small = toBody(ruleWith({ size: ONE }), "btc-15m")
    const large = toBody(
      ruleWith({ size: { kind: "dollars", dollars: 500 } }),
      "btc-15m"
    )
    expect(small).not.toHaveProperty("size")
    expect(contentHash(large)).toBe(contentHash(small))
    expect(toRule(small, ONE).size).toEqual(ONE)
  })

  it("keeps a field that was added to rules later", () => {
    const rule = { ...ruleWith(), later: { on: true } } as Rule
    expect(toRule(toBody(rule, "btc-15m"), rule.size)).toEqual(rule)
  })

  it("trades the same when a price was typed with a rounding error", () => {
    const exact = ruleWith({ filters: { price: { min: 30, max: 70 } } })
    const typed = ruleWith({
      filters: { price: { min: 30.000000001, max: 69.999999999 } },
    })
    const back = toRule(toBody(typed, "btc-15m"), typed.size)
    expect(back).toEqual(exact)
    expect(probeAnswers(back)).toEqual(probeAnswers(typed))
  })
})

describe("parseBody", () => {
  const body = toBody(ruleWith(), "btc-15m")
  const fieldOf = (input: unknown): string | null => {
    const parsed = parseBody(input)
    return parsed.ok ? null : (parsed.problems[0]?.field ?? "")
  }

  it.each(RULES)("takes $id", ({ rule }) => {
    const body = toBody(rule, "btc-15m")
    expect(parseBody(body)).toEqual({ ok: true, body })
  })

  it.each<[string, unknown, string]>([
    ["nothing", null, ""],
    ["a list", [body], ""],
    ["another shape", { ...body, schemaVersion: 2 }, "schemaVersion"],
    ["no contract type", { ...body, contractTypeId: "" }, "contractTypeId"],
    ["a size", { ...body, size: ONE }, "size"],
    ["a number out of bounds", { ...body, cooldown: -1 }, "cooldown"],
    ["an unknown field", { ...body, surprise: 1 }, ""],
  ])("refuses %s", (_name, input, field) => {
    expect(fieldOf(input)).toBe(field)
  })

  it("checks the numbers as they will trade", () => {
    const price = { min: 19.999, max: 20.001 }
    const filters = { ...body.filters, price }
    expect(fieldOf({ ...body, filters })).toBe("filters.price.min")
  })
})
