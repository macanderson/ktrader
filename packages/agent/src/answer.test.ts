import { expect, it } from "vitest"

import { refusalKind } from "./answer"

it.each([
  [401, "invalid x-api-key", "key"],
  [402, "This request requires more credits", "key"],
  [
    400,
    "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing.",
    "key",
  ],
  [
    400,
    "You have reached your specified API usage limits. You will regain access on 2027-02-01.",
    "key",
  ],
  [403, "Key limit exceeded (total limit).", "key"],
  [429, "You exceeded your current quota, please check your plan.", "key"],
  [429, "Number of request tokens has exceeded your rate limit", "down"],
  [400, "max_tokens: too large", "request"],
  [403, "Your region is not served.", "request"],
  [529, "Overloaded", "down"],
] as const)("%i, %s: %s", (status, said, kind) => {
  expect(refusalKind(status, said)).toBe(kind)
})
