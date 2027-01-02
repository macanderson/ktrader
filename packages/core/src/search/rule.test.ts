import { describe, expect, it } from "vitest"

import {
  bitsFor,
  countBits,
  countShared,
  dropBothSides,
  forEachRow,
  intersect,
  setBit,
} from "./bits"
import { canonicalRule, HOLD, plainly, searchHash } from "./rule"
import type { Condition, SearchRule } from "./rule"

const price = (
  comparison: Condition["comparison"],
  threshold: number
): Condition => ({
  variable: "price@1",
  lookback: 0,
  transform: { kind: "now" },
  comparison,
  threshold,
})
const spread: Condition = { ...price("at_most", 2), variable: "spread@1" }

const hashOf = (rule: SearchRule): string | null => {
  const one = canonicalRule(rule)
  return one && searchHash(one)
}

describe("the one form of a rule", () => {
  it("is the same in any order, and with a condition said twice", () => {
    const one = hashOf(plainly([price("at_least", 80), spread]))
    expect(hashOf(plainly([spread, price("at_least", 80)]))).toBe(one)
    expect(
      hashOf(plainly([spread, price("at_least", 80), price("at_least", 80)]))
    ).toBe(one)
  })

  it("keeps the narrower of two conditions on one side", () => {
    expect(
      hashOf(plainly([price("at_least", 70), price("at_least", 80)]))
    ).toBe(hashOf(plainly([price("at_least", 80)])))
  })

  it("is none for conditions that never hold together", () => {
    expect(
      canonicalRule(plainly([price("at_least", 80), price("at_most", 70)]))
    ).toBeNull()
  })

  it("is another one for another cut, order, exit or number of buys", () => {
    const rule = plainly([price("at_least", 80)])
    const hashes = [
      rule,
      plainly([price("at_least", 81)]),
      plainly([price("above", 80)]),
      { ...rule, order: { kind: "wait" as const } },
      { ...rule, exit: { ...HOLD, stop: 10 } },
      { ...rule, most: 3 },
    ].map(hashOf)
    expect(new Set(hashes).size).toBe(hashes.length)
  })
})

describe("rows as bits", () => {
  const bitsOf = (...rows: number[]) => {
    const bits = bitsFor(100)
    for (const row of rows) setBit(bits, row)
    return bits
  }

  it("counts, meets and walks", () => {
    const [a, b] = [bitsOf(0, 31, 32, 99), bitsOf(31, 32, 64)]
    expect(countBits(a)).toBe(4)
    expect(countShared(a, b)).toBe(2)
    const rows: number[] = []
    forEachRow(intersect(bitsFor(100), [a, b]), (row) => rows.push(row))
    expect(rows).toEqual([31, 32])
  })

  it("buys neither side where a rule wants both", () => {
    const rows: number[] = []
    forEachRow(dropBothSides(bitsOf(4, 5, 8, 11)), (row) => rows.push(row))
    expect(rows).toEqual([8, 11])
  })
})
