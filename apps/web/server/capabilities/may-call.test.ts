import { CAPABILITIES, NAMES } from "@ktrader/capabilities/registry"
import { capabilityProblem } from "@ktrader/core/platform/capability"
import type { Viewer } from "@ktrader/db"
import { expect, it } from "vitest"

import { OWNER } from "../testing/tools"

import { agentProblem, declared, listFor } from "./may-call"

it("lets a program do everything that there is, on paper and with real money", () => {
  for (const name of NAMES)
    for (const via of ["app", "mcp", "cli", "http"] as const)
      for (const side of ["paper", "real"] as const)
        expect(
          agentProblem(name, declared(name).onBot ? { ...OWNER, side } : null, {
            viewer: OWNER,
            via,
          }),
          name
        ).toBeNull()
})

it("lists only what the account's features include", () => {
  const namesFor = (viewer: Viewer) =>
    listFor({ viewer, via: "http" }).map(({ name }) => name)
  expect(namesFor(OWNER)).toEqual([...NAMES])
  const open = NAMES.filter((name) => CAPABILITIES[name].needs === "signed_in")
  expect(open.length).toBeGreaterThan(0)
  expect(open.length).toBeLessThan(NAMES.length)
  expect(
    namesFor({ userId: "someone", role: "member", accountId: "someones" })
  ).toEqual(open)
})

it("declares every capability the way the rule for them wants it", () => {
  for (const name of NAMES) expect(capabilityProblem(declared(name))).toBeNull()
})
