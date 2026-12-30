import { describe, expect, it } from "vitest"

import { EVERY_MINUTE } from "../rules/learned-odds"
import { SAMPLE_RULES } from "../testing/sample-rules"
import { ruleWith } from "../sim/testing"
import { SCHEMA_VERSION } from "./body"
import { newRuleToStore, readRule, ruleToStore } from "./upgrade"

/** The order styles that came after the first engine. */
const NEWER = [
  {
    id: "up-to-the-edge",
    rule: {
      ...EVERY_MINUTE,
      order: { kind: "take", maxSlippage: 0, upTo: "edge" },
    },
  },
  {
    id: "bid-first",
    rule: {
      ...EVERY_MINUTE,
      order: { kind: "take", maxSlippage: 10, bidFirst: 5 },
    },
  },
  {
    id: "bid-below-the-offer",
    rule: {
      ...EVERY_MINUTE,
      order: {
        kind: "take",
        maxSlippage: 10,
        bidFirst: 5,
        bidAt: "below_offer",
      },
    },
  },
  {
    id: "waits-for-the-minute",
    rule: {
      ...EVERY_MINUTE,
      entry: {
        kind: "edge",
        minEdge: 1,
        odds: "blended",
        waitsForMinute: true,
      },
    },
  },
] as const

describe("readRule", () => {
  it.each([
    ...SAMPLE_RULES,
    { id: "every-minute", rule: EVERY_MINUTE },
    ...NEWER,
  ])("gives $id back as the object it was", ({ rule }) => {
    const read = readRule(rule)
    expect(read.ok && read.rule).toBe(rule)
  })

  it("reads a rule that names the version of today, and stores it as it was", () => {
    const rule = ruleWith()
    const stored = { ...rule, schemaVersion: SCHEMA_VERSION }
    const read = readRule(stored)
    if (!read.ok) throw new Error("The rule was refused.")
    expect(read.rule).toEqual(rule)
    expect(ruleToStore(read.rule)).toBe(stored)
  })

  const rule = ruleWith()
  it.each<[string, unknown, string]>([
    ["nothing", null, ""],
    ["a list", [], ""],
    ["a newer version", { ...rule, schemaVersion: 99 }, "schemaVersion"],
    ["no version at all", { ...rule, schemaVersion: null }, "schemaVersion"],
    ["a missing field", { ...rule, filters: undefined }, "filters"],
    ["a missing size", { ...rule, size: undefined }, "size"],
    ["a field that it does not know", { ...rule, later: 1 }, ""],
    [
      "the contract type of a body",
      { ...rule, contractTypeId: "btc-15m" },
      "contractTypeId",
    ],
    ["a number out of bounds", { ...rule, cooldown: 1_000_000 }, "cooldown"],
    [
      "a limit that it does not know",
      { ...rule, order: { kind: "take", maxSlippage: 0, upTo: "price" } },
      "order.upTo",
    ],
    [
      "a bid that goes first without turns",
      { ...rule, order: { kind: "take", maxSlippage: 0, bidFirst: 5 } },
      "order.bidFirst",
    ],
    [
      "a place for a bid that is not sent",
      {
        ...rule,
        order: { kind: "take", maxSlippage: 0, bidAt: "below_offer" },
      },
      "order.bidAt",
    ],
  ])("refuses %s", (_name, stored, field) => {
    const read = readRule(stored)
    if (read.ok) throw new Error("The rule was read.")
    expect(read.problems[0]?.field).toBe(field)
  })
})

describe("a rule that is saved", () => {
  it("has no version while there is only the first", () => {
    const rule = ruleWith()
    expect(newRuleToStore(rule)).toBe(rule)
    expect(ruleToStore(rule)).toBe(rule)
  })
})
