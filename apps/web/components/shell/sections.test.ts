import { describe, expect, it } from "vitest"

import { isCurrent, MORE_SECTIONS, SECTIONS, TAB_SECTIONS } from "./sections"

describe("isCurrent", () => {
  it("is the page itself or something below it", () => {
    expect(isCurrent("/markets", "/markets")).toBe(true)
    expect(isCurrent("/markets", "/markets/btc-above-60")).toBe(true)
    expect(isCurrent("/markets", "/marketsx")).toBe(false)
    expect(isCurrent("/markets", "/")).toBe(false)
  })

  it("counts the page of one bot to the list of all", () => {
    expect(isCurrent("/bots", "/bot")).toBe(true)
    expect(isCurrent("/bots", "/bots")).toBe(true)
  })

  it("is not Home on every page, although every path starts with its slash", () => {
    expect(isCurrent("/", "/")).toBe(true)
    expect(isCurrent("/", "/markets")).toBe(false)
  })
})

it("a phone reaches every page, by tab or through More", () => {
  expect(TAB_SECTIONS.map(({ label }) => label)).toEqual([
    "Home",
    "Markets",
    "Bots",
    "Strategies",
  ])
  expect(
    [...TAB_SECTIONS, ...MORE_SECTIONS].map(({ href }) => href).sort()
  ).toEqual(SECTIONS.map(({ href }) => href).sort())
})
