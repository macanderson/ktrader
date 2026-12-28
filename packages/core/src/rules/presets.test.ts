import { describe, expect, it } from "vitest"

import { DEFAULT_LIMITS } from "../bot"
import { DOLLAR } from "../units"
import { describeRule } from "./describe"
import { PRESETS } from "./presets"
import { parseRule, ruleHash } from "./schema"
import { kellyMoney } from "./size"
import { tradeHash } from "./trade-hash"

describe("the ready-made rules", () => {
  it.each(PRESETS)("$name is a valid rule", ({ rule }) => {
    expect(parseRule(rule)).toEqual({ ok: true, rule })
  })

  it("cover every kind of signal, and no two are the same", () => {
    const kinds = new Set(PRESETS.map(({ rule }) => rule.entry.kind))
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
      PRESETS.map(({ id }) => id),
      PRESETS.map(({ name }) => name),
      PRESETS.map(({ rule }) => ruleHash(rule)),
      PRESETS.map(({ rule }) => tradeHash(rule)),
    ])
      expect(new Set(names).size).toBe(PRESETS.length)
  })

  it.each(PRESETS)("$name is small enough for the default limits", (preset) => {
    const { size, filters, order } = preset.rule
    const most = filters.price.max / 100
    // The most it can hold at once, at the worst price, with a fee of 2 cents a contract.
    const stake =
      size.kind === "contracts"
        ? size.contracts * (most + 0.02)
        : size.kind === "dollars"
          ? size.dollars
          : size.fraction * kellyMoney(size).bankroll
    // One entry has to fit for sure. Kelly stakes a small part of its bankroll at most.
    if (size.kind !== "kelly")
      expect(stake * DOLLAR).toBeLessThan(DEFAULT_LIMITS.maxMarketLoss)
    if (size.kind === "contracts")
      expect(size.contracts).toBeLessThanOrEqual(
        DEFAULT_LIMITS.maxOrderContracts
      )
    expect(order.kind === "take" ? order.maxSlippage : 0).toBeLessThan(3)
  })

  it("say what speaks against them, in one line and without promises", () => {
    for (const { note, rule } of PRESETS) {
      expect(note.length).toBeLessThan(160)
      expect(`${note} ${describeRule(rule)}`).not.toMatch(
        /—|–|guarantee|always wins|safe|risk-free|\n/i
      )
    }
  })
})
