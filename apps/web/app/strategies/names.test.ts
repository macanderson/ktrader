import { expect, it } from "vitest"

import { isStrategyRef } from "./names"

it("takes only names that the page could have written", () => {
  for (const name of [
    "version:learned-odds@2",
    "saved:1f-2",
    "run:mabc123",
    "run:mabc123/eth",
    "trial:1f-3",
  ])
    expect(isStrategyRef(name), name).toBe(true)
  for (const name of [
    "learned-odds@2",
    "rule:1",
    "saved:",
    "run:a b",
    `run:${"a".repeat(200)}`,
    null,
    7,
  ])
    expect(isStrategyRef(name), String(name)).toBe(false)
})
