import { describe, expect, it } from "vitest"
import { ruleWith } from "../sim/testing"
import {
  HOURLY_PLAYBOOK_RULES,
  PLAYBOOK_RULES,
  playbookProblem,
} from "./defaults"

describe("what a playbook can judge", () => {
  it("starts with the ready-made rules that one price a minute can answer for", () => {
    expect(PLAYBOOK_RULES.map(({ id }) => id)).toEqual([
      "late-favorite",
      "first-to-30",
      "snap-back",
      "after-a-big-window",
      "learned-odds",
    ])
  })

  it("has rules of its own for the hourly price levels", () => {
    expect(HOURLY_PLAYBOOK_RULES.map(({ id }) => id)).toEqual([
      "long-shot",
      "patient-favorite",
      "hourly-learned-odds",
    ])
  })

  it("says what is missing for the others", () => {
    expect(playbookProblem(ruleWith())).toBeNull()
    expect(playbookProblem(ruleWith({ market: "above" }))).toBeNull()
    expect(playbookProblem(ruleWith({ market: "range" }))).toMatch(
      /hourly price levels only/
    )
    const quick = ruleWith({ exit: { after: 20 } })
    expect(playbookProblem(quick)).toMatch(/too few for this rule/)
  })
})
