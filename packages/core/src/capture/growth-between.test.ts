import { expect, it } from "vitest"

import { DOLLAR } from "../units"
import { growthADay } from "./growth-between"

const DAY = 24 * 60 * 60_000
const part = (pnl: number, worth: number) => ({
  pnl: pnl * DOLLAR,
  worth: worth * DOLLAR,
})

it("is the growth that every day would have to bring", () => {
  // $100 became $121 in two days: 10% a day, twice.
  expect(growthADay([part(21, 100)], 2 * DAY)).toBeCloseTo(0.1, 10)
  expect(growthADay([part(-19, 100)], 2 * DAY)).toBeCloseTo(-0.1, 10)
})

it("multiplies the runs, each measured against its own account", () => {
  expect(growthADay([part(10, 100), part(50, 500)], 2 * DAY)).toBeCloseTo(
    0.1,
    10
  )
})

it("is a loss of everything and never more", () => {
  expect(growthADay([part(-150, 100), part(50, 100)], DAY)).toBe(-1)
})

it("is nothing that can be said after less than a day, or without an account", () => {
  expect(growthADay([part(10, 100)], DAY - 1)).toBeNull()
  expect(growthADay([part(10, 0)], DAY)).toBeNull()
  // No trade in a day is an answer.
  expect(growthADay([], DAY)).toBe(0)
})
