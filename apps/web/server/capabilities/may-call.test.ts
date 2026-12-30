import { isChange, NAMES } from "@ktrader/capabilities/registry"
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

it("lets a program do at once what changes nothing, and no more", () => {
  expect([...WITHOUT_ASKING].sort()).toEqual(
    NAMES.filter((name) => !isChange(name)).sort()
  )
  for (const name of NAMES)
    expect(
      agentProblem(name, input, { ...by, asking: false }) === null,
      name
    ).toBe(!isChange(name))
})

it("lets a program ask for every change, and only a person make it", () => {
  for (const name of NAMES.filter(isChange)) {
    expect(agentProblem(name, input, { ...by, asking: true }), name).toBeNull()
    expect(personProblem(name, input, by), name).toBeNull()
  }
})

it("declares every capability the way the rule for them wants it", () => {
  for (const name of NAMES) expect(capabilityProblem(declared(name))).toBeNull()
})
