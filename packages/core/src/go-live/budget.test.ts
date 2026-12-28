import { describe, expect, it } from "vitest"

import { DOLLAR } from "../units"
import { budgetLeft } from "./budget"
import type { LiveBooks, RiskAcceptance } from "./budget"
import {
  acceptance,
  books,
  NO_CHECKSUM,
  NO_MOMENT,
  NO_ID,
  NO_NUMBER,
  NO_RECORD,
  setAt,
  shifty,
  show,
  unreadable,
} from "./testing"
import type { Path } from "./testing"
import { EARLIEST_TS } from "./values"

const BUDGET = 50 * DOLLAR

const leftAt = (booked: number): number =>
  budgetLeft(acceptance({ budget: BUDGET }), books({ booked }))

describe("what is left of the loss budget", () => {
  it("is all of it before anything is booked", () => {
    expect(leftAt(0)).toBe(BUDGET)
  })

  it("falls by exactly what was lost, down to nothing", () => {
    expect(leftAt(-1)).toBe(BUDGET - 1)
    expect(leftAt(-20 * DOLLAR)).toBe(30 * DOLLAR)
    expect(leftAt(-BUDGET + 1)).toBe(1)
    expect(leftAt(-BUDGET)).toBe(0)
  })

  it("is never below zero, however much was lost", () => {
    expect(leftAt(-BUDGET - 1)).toBe(0)
    expect(leftAt(Number.MIN_SAFE_INTEGER)).toBe(0)
  })

  it("does not rise above the budget with a profit", () => {
    expect(leftAt(1)).toBe(BUDGET)
    expect(leftAt(1_000 * DOLLAR)).toBe(BUDGET)
    expect(leftAt(Number.MAX_SAFE_INTEGER)).toBe(BUDGET)
  })

  it("is nothing under the books of another acceptance", () => {
    const other = books({ acceptanceId: "acceptance-2" })
    expect(budgetLeft(acceptance(), other)).toBe(0)
  })

  it("is nothing without an acceptance or without books", () => {
    expect(budgetLeft(null, books())).toBe(0)
    expect(budgetLeft(acceptance(), null)).toBe(0)
    expect(budgetLeft(null, null)).toBe(0)
  })

  it.each<[Path, readonly unknown[]]>([
    [["acceptance"], NO_RECORD],
    [["acceptance", "id"], NO_ID],
    [["acceptance", "acceptedTs"], NO_MOMENT],
    [
      ["acceptance", "budget"],
      [...NO_NUMBER, 0, -1, -BUDGET, `${BUDGET}`],
    ],
    [
      ["acceptance", "maxOrderContracts"],
      [...NO_NUMBER, 0, -1],
    ],
    [["acceptance", "ruleChecksum"], NO_CHECKSUM],
    [["books"], NO_RECORD],
    [["books", "acceptanceId"], NO_ID],
    [
      ["books", "booked"],
      [...NO_NUMBER, `${BUDGET}`],
    ],
  ])("is nothing when %j is missing or broken", (path, values) => {
    const good = { acceptance: acceptance(), books: books() }
    expect(budgetLeft(good.acceptance, good.books)).toBe(BUDGET)
    for (const value of values) {
      const broken = setAt(good, path, value) as {
        acceptance: RiskAcceptance
        books: LiveBooks
      }
      const left = budgetLeft(broken.acceptance, broken.books)
      expect(left, `${path.join(".")} = ${show(value)}`).toBe(0)
    }
  })

  it("is nothing when the input cannot even be read", () => {
    const broken = unreadable()
    expect(budgetLeft(broken as RiskAcceptance, books())).toBe(0)
    expect(budgetLeft(acceptance(), broken as LiveBooks)).toBe(0)
  })

  it("does not depend on when the budget was accepted", () => {
    const old = acceptance({ acceptedTs: EARLIEST_TS })
    expect(budgetLeft(old, books())).toBe(BUDGET)
  })

  it("reads every field once and goes by what it read", () => {
    // Looked at twice, the first answer would pass and the second would be used.
    for (const second of [NaN, 1_000 * DOLLAR, undefined]) {
      const given = shifty(acceptance(), "budget", [BUDGET, second])
      expect(budgetLeft(given as RiskAcceptance, books())).toBe(BUDGET)
    }
    const run = shifty(books(), "booked", [-20 * DOLLAR, NaN])
    expect(budgetLeft(acceptance(), run as LiveBooks)).toBe(30 * DOLLAR)
  })

  it("takes no field that an object only inherits", () => {
    const heir = Object.create(acceptance()) as RiskAcceptance
    expect(heir.budget).toBe(BUDGET)
    expect(budgetLeft(heir, books())).toBe(0)
    const run = Object.create(books()) as LiveBooks
    expect(budgetLeft(acceptance(), run)).toBe(0)
  })
})
