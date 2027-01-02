import { describe, expect, it } from "vitest"

import { fieldsOf, valueAt, wordsOf } from "./values"

describe("the values of a tool's answer as words", () => {
  it.each([
    ["netDollars", -4.5, "\u2212$4.50"],
    ["paidDollars", 1_234.5, "$1,234.50"],
    ["winPercent", 62.5, "62.5%"],
    ["trades", 1_204, "1,204"],
    ["day", "2026-12-31", "Dec 31, 2026"],
    ["isMaker", true, "Yes"],
    ["side", "yes", "yes"],
    ["fee", null, "–"],
  ])("writes %s %s as %s", (field, value, words) => {
    expect(wordsOf(value, field)).toBe(words)
  })

  it("writes a moment in New York time", () => {
    expect(wordsOf("2026-12-31T19:30:00.000Z", "time")).toMatch(
      /^Dec 31, 2026, 2:30\sPM$/
    )
  })

  it("takes a unit over what the name says", () => {
    expect(wordsOf(12.34, "now", "profit")).toBe("+$12.34")
  })

  it("has no words for a list or a group of values", () => {
    expect(wordsOf([1], "days")).toBeNull()
    expect(wordsOf({ a: 1 }, "trades")).toBeNull()
  })

  it("finds a value by its way, and nothing that an object inherits", () => {
    expect(valueAt({ a: { b: [{ c: 3 }] } }, "a.b.0.c")).toBe(3)
    expect(valueAt({ a: 1 }, "constructor")).toBeUndefined()
    expect(valueAt({ a: 1 }, "a.b")).toBeUndefined()
  })

  it("names the fields that there are", () => {
    expect(fieldsOf({ a: 1, b: { c: 2, d: [] } })).toEqual([
      "a",
      "b.c",
      "b.d (a list)",
    ])
  })
})
