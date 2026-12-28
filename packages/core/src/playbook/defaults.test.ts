import { describe, expect, it } from "vitest"
import { ruleWith } from "../sim/testing"
import { PLAYBOOK_RULES, playbookProblem } from "./defaults"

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

  it("says what is missing for the others", () => {
    expect(playbookProblem(ruleWith())).toBeNull()
    expect(playbookProblem(ruleWith({ market: "above" }))).toMatch(
      /15-minute windows only/
    )
    const quick = ruleWith({ exit: { after: 20 } })
    expect(playbookProblem(quick)).toMatch(/too few for this rule/)
  })
})
