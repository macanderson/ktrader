import { describe, expect, it } from "vitest"

import {
  isAnthropic,
  isKey,
  isModelName,
  providerName,
  readEndpoint,
} from "./provider"

describe("readEndpoint", () => {
  it.each([
    ["anthropic", "https://api.anthropic.com", "https://api.anthropic.com"],
    [
      "anthropic",
      " https://api.anthropic.com/v1/ ",
      "https://api.anthropic.com",
    ],
    [
      "anthropic",
      "https://a.example/claude/v1/messages",
      "https://a.example/claude",
    ],
    ["openai", "https://openrouter.ai/api/v1/", "https://openrouter.ai/api/v1"],
    ["openai", "https://a.example/v1/chat/completions", "https://a.example/v1"],
    ["openai", "https://A.example:8443", "https://a.example:8443"],
  ] as const)("reads an address of %s: %s", (api, typed, endpoint) => {
    expect(readEndpoint(api, typed)).toEqual({ endpoint })
  })

  it.each([
    "",
    "api.anthropic.com",
    "http://api.example.com/v1",
    "file:///etc/passwd",
    "https://user:password@api.example.com",
    "https://api.example.com/v1?key=1",
    "https://api.example.com/v1#here",
  ])("does not take %j", (typed) => {
    expect(readEndpoint("openai", typed)).toHaveProperty("problem")
  })
})

it("knows Anthropic by its address and its API, and names the others", () => {
  const at = (api: "anthropic" | "openai", endpoint: string) => ({
    api,
    endpoint,
  })
  expect(isAnthropic(at("anthropic", "https://api.anthropic.com"))).toBe(true)
  expect(isAnthropic(at("openai", "https://api.anthropic.com"))).toBe(false)
  expect(
    isAnthropic(at("anthropic", "https://api.anthropic.com.example"))
  ).toBe(false)
  expect(providerName(at("openai", "https://openrouter.ai/api/v1"))).toBe(
    "OpenRouter"
  )
  expect(providerName(at("openai", "https://api.example.com/v1"))).toBe(
    "api.example.com"
  )
})

it("takes no key and no name with a space or a line break", () => {
  expect(isKey("sk-made-up-0123456789")).toBe(true)
  expect(isModelName("~anthropic/claude-opus-latest")).toBe(true)
  for (const broken of ["", "a b".repeat(5), "made-up-key\nx-other: 1", 12])
    expect([isKey(broken), isModelName(broken)]).toEqual([false, false])
})
