import { expect, it } from "vitest"

import { PROMPT } from "./prompt"

it("tells the agent its name, and that its old one is gone", () => {
  expect(PROMPT).toMatch(/^You are K Agent,/)
  expect(PROMPT).toContain("Never call yourself kAI")
})

it("tells the agent to ask for no key and to keep none", () => {
  expect(PROMPT).toContain("never ask for an API key, a private key")
  expect(PROMPT).toContain("do not repeat it or give it to a tool")
})
