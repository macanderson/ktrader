import { expect, it } from "vitest"

import { STRATEGIES } from "../strategy/catalog"
import { ABOVE_98, ABOVE_98_BID_FIRST, ABOVE_98_STOP_65 } from "./above-98"
import { ruleChanges } from "./rule-changes"
import { FAVORITES } from "./favorites"
import { EVERY_MINUTE } from "./learned-odds"

const parts = (...rules: Parameters<typeof ruleChanges>) =>
  ruleChanges(...rules).map(({ part }) => part)

it("names the parts that differ, with both sides in words", () => {
  expect(parts(ABOVE_98, ABOVE_98_BID_FIRST)).toContain("Orders")
  const [exit, ...more] = ruleChanges(ABOVE_98_BID_FIRST, ABOVE_98_STOP_65)
  expect(more).toEqual([])
  expect(exit?.part).toBe("Sells")
  expect(exit?.to).toMatch(/65/)
  expect(exit?.from).not.toMatch(/65/)
})

it("says nothing where a rule has no such part", () => {
  const change = ruleChanges(EVERY_MINUTE, FAVORITES).find(
    ({ part }) => part === "Only with"
  )
  expect(change?.from).not.toBe(change?.to)
  expect(change?.to).toMatch(/70/)
})

it("says nothing of the size, and nothing of the same rule", () => {
  expect(ruleChanges(ABOVE_98, ABOVE_98)).toEqual([])
  expect(
    ruleChanges(ABOVE_98, {
      ...ABOVE_98,
      size: { kind: "contracts", contracts: 7 },
    })
  ).toEqual([])
})

it("tells every two versions of the catalog that follow each other apart", () => {
  for (const { versions } of STRATEGIES)
    for (const [n, version] of versions.entries()) {
      const before = versions[n - 1]
      if (before)
        expect(ruleChanges(before.rule, version.rule), version.id).not.toEqual(
          []
        )
    }
})
