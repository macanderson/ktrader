import { describe, expect, it } from "vitest"

import {
  above,
  assess,
  atLeast,
  atMost,
  below,
  between,
  type NumberRules,
  outcome,
  type PayLeg,
  type Range,
} from "./payout"

const CENTS: NumberRules = {
  noData: "all_no",
  step: { size: 0.01, isInRules: true },
  within: null,
}
const UNROUNDED: NumberRules = { ...CENTS, step: null }

const yes = (range: Range): PayLeg => ({ range, side: "yes" })
const no = (range: Range): PayLeg => ({ range, side: "no" })
const floor = (legs: PayLeg[], rules = UNROUNDED) => assess(legs, rules).floor

describe("what a group pays at least", () => {
  it("is a dollar for YES on the lower level and NO on the higher", () => {
    expect(floor([yes(above(10)), no(above(20))])).toBe(1)
    expect(floor([yes(above(20)), no(above(10))])).toBe(0)
  })

  it("is a dollar for the same level in two series", () => {
    expect(floor([yes(above(10)), no(above(10))])).toBe(1)
  })

  it("looks at the strike itself: above and at least are not the same", () => {
    // The number is exactly 10: "above 10" loses and so does NO on "at least 10".
    expect(floor([yes(above(10)), no(atLeast(10))])).toBe(0)
    expect(floor([yes(atLeast(10)), no(above(10))])).toBe(1)
    expect(floor([yes(above(10)), yes(below(10))])).toBe(0)
    expect(floor([yes(above(10)), yes(atMost(10))], UNROUNDED)).toBe(0)
    expect(
      floor([yes(above(10)), yes(atMost(10))], {
        ...UNROUNDED,
        noData: "another_number",
      })
    ).toBe(1)
  })

  it("is two dollars for a range and its two levels, and one the other way round", () => {
    const range = between(10, 19.99)
    const levels = [above(9.99), above(19.99)] as const
    expect(floor([yes(levels[0]), no(range), no(levels[1])], CENTS)).toBe(2)
    expect(floor([no(levels[0]), yes(range), yes(levels[1])], CENTS)).toBe(1)
  })

  it("does not trust a number between two steps that the rules do not rule out", () => {
    const legs = [no(above(9.99)), yes(between(10, 19.99)), yes(above(19.99))]
    // 9.995 is above 9.99 and not in the range: all three lose.
    expect(assess(legs, UNROUNDED)).toEqual({ floor: 0, isByStep: false })
    const seen = { ...CENTS, step: { size: 0.01, isInRules: false } }
    expect(assess(legs, seen)).toEqual({ floor: 1, isByStep: true })
    expect(assess(legs, CENTS)).toEqual({ floor: 1, isByStep: false })
  })

  it("takes a strike between two steps for what it does", () => {
    // "Above 7099.9999" is the same as "at least 7100" for a number in cents.
    expect(floor([yes(atLeast(7100)), no(above(7099.9999))], CENTS)).toBe(1)
    expect(floor([yes(above(7099.9999)), no(atLeast(7100))], CENTS)).toBe(1)
  })

  it("counts the case that nobody publishes a number", () => {
    const legs = [yes(below(10)), yes(atLeast(10))]
    expect(floor(legs, { ...UNROUNDED, noData: "another_number" })).toBe(1)
    expect(floor(legs, UNROUNDED)).toBe(0)
  })

  it("lets YES on every outcome be worth a dollar only when no other can come true", () => {
    const all = [yes(outcome(0)), yes(outcome(1)), yes(outcome(2))]
    const rules: NumberRules = {
      noData: "another_number",
      step: { size: 1, isInRules: true },
      within: null,
    }
    expect(floor(all, rules)).toBe(0)
    expect(floor(all, { ...rules, within: between(0, 2) })).toBe(1)
    const none = all.map(({ range }) => no(range))
    expect(floor(none, rules)).toBe(2)
  })
})
