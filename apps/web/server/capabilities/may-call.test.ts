import { isChange, NAMES, needsYes } from "@ktrader/capabilities/registry"
import { capabilityProblem } from "@ktrader/core/platform/capability"
import { expect, it } from "vitest"

import { NOW, OWNER } from "../testing/tools"

import {
  agentProblem,
  declared,
  personProblem,
  WITHOUT_ASKING,
} from "./may-call"

const by = { viewer: OWNER, via: "app", now: NOW } as const
const input = { side: "paper" }

it("lets a program do at once everything that needs no yes, and no more", () => {
  expect([...WITHOUT_ASKING].sort()).toEqual(
    NAMES.filter((name) => !needsYes(name)).sort()
  )
  for (const name of NAMES)
    for (const side of ["paper", "real"])
      expect(
        agentProblem(name, { side }, { ...by, asking: false }) === null,
        name
      ).toBe(!needsYes(name))
})

it("lets a program ask for what needs a yes, and only a person do it", () => {
  for (const name of NAMES.filter(needsYes)) {
    expect(agentProblem(name, input, { ...by, asking: true }), name).toBeNull()
    expect(agentProblem(name, input, { ...by, asking: false })).toMatchObject({
      refusal: { reason: "person_required" },
    })
  }
  for (const name of NAMES.filter(isChange))
    expect(personProblem(name, input, by), name).toBeNull()
})

it("declares every capability the way the rule for them wants it", () => {
  for (const name of NAMES) expect(capabilityProblem(declared(name))).toBeNull()
})
