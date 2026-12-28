import { describe, expect, it } from "vitest"

import { ruleChecksum } from "../bot"
import { PRESETS } from "../rules/presets"
import { parseStrategy, strategyProblem } from "./strategy"
import type { StrategyPackage } from "./strategy"
import { STRATEGY, TYPE } from "./testing"

const rule = PRESETS.find(({ id }) => id === "learned-odds")?.rule
if (!rule) throw new Error("no preset")

const SAMPLE: StrategyPackage = {
  format: 1,
  id: STRATEGY,
  version: 1,
  name: "First sample",
  contractTypeId: TYPE,
  publisher: { kind: "ktrader" },
  modelVersion: "sample-1",
  rule,
  checksum: ruleChecksum(rule),
}

describe("a strategy package", () => {
  it("survives being saved and sent", () => {
    const sent: unknown = JSON.parse(JSON.stringify(SAMPLE))
    expect(parseStrategy(sent)).toEqual({ ok: true, strategy: SAMPLE })
    expect(strategyProblem(sent)).toBeNull()
  })

  it("can come from an account", () => {
    const publisher = { kind: "account", accountId: "account-1" }
    expect(strategyProblem({ ...SAMPLE, publisher })).toBeNull()
  })

  it.each([undefined, null, 7, "x", [], {}, { ...SAMPLE, code: "run()" }])(
    "is not %j",
    (value) => {
      expect(strategyProblem(value)).toMatch(/^[A-Z].*\.$/)
    }
  )

  it.each<[keyof StrategyPackage, readonly unknown[]]>([
    ["format", [undefined, 0, 2, "1"]],
    [
      "id",
      [undefined, "", "Sample", "a:b", "a b", "-a", "a--b", "a".repeat(65)],
    ],
    ["version", [undefined, 0, -1, 1.5, NaN, "1"]],
    ["name", [undefined, "", " ", " a", "a ", "a\nb", "a".repeat(81)]],
    ["contractTypeId", [undefined, null, "", "KX SAMPLE"]],
    [
      "publisher",
      [
        undefined,
        {},
        { kind: "other" },
        { kind: "account" },
        { kind: "account", accountId: "" },
        { kind: "ktrader", accountId: "account-1" },
      ],
    ],
    ["modelVersion", [undefined, "", "undefined", "a b"]],
    ["rule", [undefined, null, {}, "x"]],
    ["checksum", [undefined, null, 7]],
  ])("needs a sound %s", (field, values) => {
    for (const value of values)
      expect(
        strategyProblem({ ...SAMPLE, [field]: value }),
        `${field}: ${JSON.stringify(value)}`
      ).toMatch(/^The .*\.$/)
  })

  it("says which part of the rule does not work", () => {
    const broken = { ...rule, maxEntries: 0 }
    expect(strategyProblem({ ...SAMPLE, rule: broken })).toMatch(/maxEntries/)
  })

  it("does not hold another rule than the one it names", () => {
    const changed = { ...rule, maxEntries: rule.maxEntries + 1 }
    expect(strategyProblem({ ...SAMPLE, rule: changed })).toMatch(/checksum/)
    expect(
      strategyProblem({
        ...SAMPLE,
        rule: changed,
        checksum: ruleChecksum(changed),
      })
    ).toBeNull()
  })
})
