import { expect, it } from "vitest"

import { PROMPT } from "./prompt"

it("tells the agent its name, and that its old one is gone", () => {
  expect(PROMPT).toMatch(/^You are K Agent,/)
  expect(PROMPT).toContain("Never call yourself kAI")
})
