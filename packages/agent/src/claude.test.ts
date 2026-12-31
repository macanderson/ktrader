import { expect, it } from "vitest"

import {
  assumedCost,
  type Claude,
  claudeFor,
  costOf,
  DEFAULT_MODEL,
  effortFor,
  KNOWN_CLAUDES,
  newestClaudes,
} from "./claude"
import { EFFORTS } from "./provider"

const claude = (
  id: string,
  createdTs: number,
  over: Partial<Claude> = {}
): Claude => ({
  id,
  name: id,
  createdTs,
  efforts: [...EFFORTS],
  thinks: true,
  ...over,
})
const LIST = [
  claude("claude-opus-5-6", 5),
  claude("claude-sonnet-6", 8),
  claude("claude-opus-6", 9),
  claude("claude-opus-4-5-20251101", 1),
]

it("follows a new Opus by itself", () => {
  expect(claudeFor(DEFAULT_MODEL, LIST).id).toBe("claude-opus-6")
  expect(newestClaudes(LIST).map(({ claude: { id } }) => id)).toEqual([
    "claude-opus-6",
    "claude-sonnet-6",
  ])
})

it("has an Opus before the list is there, and for a list without one", () => {
  expect(claudeFor(DEFAULT_MODEL, []).id).toBe(KNOWN_CLAUDES[0]?.id)
  expect(claudeFor("newest:haiku", LIST).id).toMatch(/haiku/)
})

it("asks for a model by its name, also when the list does not have it", () => {
  expect(claudeFor("claude-opus-5-6", LIST).createdTs).toBe(5)
  expect(claudeFor("claude-something-new", LIST).id).toBe(
    "claude-something-new"
  )
})

it("takes the next lower effort when a model does not know the one that is wanted", () => {
  expect(effortFor({ efforts: [...EFFORTS] }, "xhigh")).toBe("xhigh")
  expect(
    effortFor({ efforts: ["low", "medium", "high", "max"] }, "xhigh")
  ).toBe("high")
  expect(effortFor({ efforts: ["high"] }, "low")).toBe("high")
  expect(effortFor({ efforts: [] }, "medium")).toBeNull()
  expect(effortFor({ efforts: [...EFFORTS] }, null)).toBeNull()
})

it("works out what an answer cost", () => {
  const used = { read: 1_000, cached: 10_000, intoCache: 2_000, written: 500 }
  // 1,000 at $4, 2,000 at $5, 10,000 at $0.20 and 500 at $20 for a million.
  expect(costOf("claude-opus-5-6", used)).toBeCloseTo(0.026, 10)
  expect(costOf("claude-haiku-4-5-20251001", used)).toBeCloseTo(0.007, 10)
})

it("charges a long prompt to Haiku at its higher price", () => {
  const used = { read: 0, cached: 100_001, intoCache: 0, written: 0 }
  expect(costOf("claude-haiku-5-5", used)).toBeCloseTo(0.00500005, 10)
})

it("does not guess the price of a model that it does not know", () => {
  const used = { read: 1, cached: 0, intoCache: 0, written: 1 }
  expect(costOf("claude-opus-5-7", used)).toBeNull()
  expect(costOf("claude-opus-6", used)).toBeNull()
})

it("counts such a model at the dearest price, and any other at its own", () => {
  const used = { read: 1_000, cached: 0, intoCache: 0, written: 1_000 }
  expect(assumedCost("claude-opus-5-6", used)).toBeCloseTo(0.024, 10)
  // Read at $10 and written at $50 for a million.
  expect(assumedCost("claude-opus-99", used)).toBeCloseTo(0.06, 10)
})
