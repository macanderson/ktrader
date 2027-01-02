import { expect, it } from "vitest"

import { STRATEGIES, STRATEGY_VERSIONS } from "./catalog"
import { catalogDay } from "./catalog-days"

it("knows the day of the versions from before the store", () => {
  expect(catalogDay("learned-odds@1")).toBe(Date.UTC(2026, 11, 29))
  expect(catalogDay("above-98@3")).toBe(Date.UTC(2026, 11, 31))
})

it("has none for a version that came later or that nobody has", () => {
  for (const id of ["above-98@99", "nobody@1", "constructor"])
    expect(catalogDay(id), id).toBeNull()
})

it("never lets a version come before the one that it followed", () => {
  for (const { versions } of STRATEGIES) {
    const days = versions.map(({ id }) => catalogDay(id) ?? Infinity)
    expect(days).toEqual([...days].sort((a, b) => a - b))
  }
  expect(STRATEGY_VERSIONS.some(({ id }) => catalogDay(id) !== null)).toBe(true)
})
