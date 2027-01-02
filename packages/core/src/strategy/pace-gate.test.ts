import { describe, expect, it } from "vitest"

import {
  ENTRIES_BY_CHANGE,
  ENTRIES_BY_TURN,
  EXITS_BY_CHANGE,
  EXITS_BY_TURN,
} from "../rules/pace-test"
import { bodyHash, STRATEGY_VERSIONS } from "./catalog"
import { PASSED, paceProblem } from "./pace-gate"

describe("the gate for real money", () => {
  it("is closed for every rule that follows each change", () => {
    expect(PASSED).toEqual([])
    for (const rule of [ENTRIES_BY_CHANGE, EXITS_BY_CHANGE])
      expect(paceProblem(rule)).toMatch(/trades on paper only/)
  })

  it("stands in the way of no version that was there before, and of no rule in turns", () => {
    for (const { rule } of STRATEGY_VERSIONS)
      if (rule.pace === undefined) expect(paceProblem(rule)).toBeNull()
    for (const rule of [ENTRIES_BY_TURN, EXITS_BY_TURN])
      expect(paceProblem(rule)).toBeNull()
  })

  it("opens for the one rule that passed, at any size, and for no other", () => {
    const passed = [
      { hash: bodyHash(ENTRIES_BY_CHANGE), experiment: "an-experiment" },
    ]
    const larger = {
      ...ENTRIES_BY_CHANGE,
      size: { kind: "contracts" as const, contracts: 9 },
    }
    expect(paceProblem(ENTRIES_BY_CHANGE, passed)).toBeNull()
    expect(paceProblem(larger, passed)).toBeNull()
    expect(paceProblem(EXITS_BY_CHANGE, passed)).not.toBeNull()
    expect(
      paceProblem({ ...ENTRIES_BY_CHANGE, cooldown: 120 }, passed)
    ).not.toBeNull()
  })
})
