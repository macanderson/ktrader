import { describe, expect, it } from "vitest"

import { parseRule, ruleHash } from "../rules/schema"
import { tradeHash } from "../rules/trade-hash"
import { SAMPLE_RULES } from "./sample-rules"

describe("the rules for tests", () => {
  it.each(SAMPLE_RULES)("$id is a valid rule", ({ rule }) => {
    expect(parseRule(rule)).toEqual({ ok: true, rule })
  })

  it("cover every kind of signal, and no two are the same", () => {
    const kinds = new Set(SAMPLE_RULES.map(({ rule }) => rule.entry.kind))
    expect([...kinds].sort()).toEqual([
      "always",
      "big_orders",
      "bitcoin_move",
      "edge",
      "last_window",
      "leader",
      "price_move",
    ])
    for (const names of [
      SAMPLE_RULES.map(({ id }) => id),
      SAMPLE_RULES.map(({ rule }) => ruleHash(rule)),
      SAMPLE_RULES.map(({ rule }) => tradeHash(rule)),
    ])
      expect(new Set(names).size).toBe(SAMPLE_RULES.length)
  })
})
