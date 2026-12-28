import { describe, expect, it } from "vitest"

import { isCurrent, MORE_SECTIONS, SECTIONS, TAB_SECTIONS } from "./sections"

describe("isCurrent", () => {
  it("is the page itself or something below it", () => {
    expect(isCurrent("/levels", "/levels")).toBe(true)
    expect(isCurrent("/levels", "/levels/today")).toBe(true)
    expect(isCurrent("/levels", "/levelsx")).toBe(false)
    expect(isCurrent("/levels", "/")).toBe(false)
  })

  it("is not Now on every page, although every path starts with its slash", () => {
    expect(isCurrent("/", "/")).toBe(true)
    expect(isCurrent("/", "/levels")).toBe(false)
  })
})

it("a phone reaches every page, by tab or through More", () => {
  expect(TAB_SECTIONS.map(({ label }) => label)).toEqual([
    "Now",
    "Levels",
    "Flow",
    "Bot",
  ])
  expect(
    [...TAB_SECTIONS, ...MORE_SECTIONS].map(({ href }) => href).sort()
  ).toEqual(SECTIONS.map(({ href }) => href).sort())
})
