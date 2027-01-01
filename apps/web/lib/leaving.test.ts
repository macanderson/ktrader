import { expect, it } from "vitest"

import { LEAVING_FILE, tellsToLeave } from "./leaving"

const CHECK = "ELB-HealthChecker/2.0"

it("fails the load balancer's check only once the server is leaving", () => {
  expect(tellsToLeave(CHECK, (path) => path === LEAVING_FILE)).toBe(true)
  expect(tellsToLeave(CHECK, () => false)).toBe(false)
})

it("goes on answering everybody else while it leaves", () => {
  for (const agent of [null, "", "Mozilla/5.0", "curl/8.5.0"])
    expect(tellsToLeave(agent, () => true)).toBe(false)
})
