import { NAMES } from "@ktrader/capabilities/registry"
import { capabilityProblem } from "@ktrader/core/platform/capability"
import { expect, it } from "vitest"

import { OWNER } from "../testing/tools"

import { agentProblem, declared } from "./may-call"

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

it("declares every capability the way the rule for them wants it", () => {
  for (const name of NAMES) expect(capabilityProblem(declared(name))).toBeNull()
})
