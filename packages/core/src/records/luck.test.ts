import { expect, it } from "vitest"

import { createRandom } from "../math/random"
import { CENT, CONTRACT } from "../units"
import { luckOf } from "./luck"
import type { Thrown } from "./luck"

const THROWS = 9_999
const random = () => createRandom(7)

/** Ten contracts of YES at `cents` without a fee, out of an account of $100. */
const bought = (at: number, cents: number, more: Partial<Thrown> = {}) =>
  ({
    ...{ ticker: `M-${at}-00`, result: `M-${at}`, closeTs: at, side: "yes" },
    ...{ qty: 10 * CONTRACT, cost: 10 * CONTRACT * cents * CENT },
    ...{ chance: cents / 100, worth: 100_000_000 },
    ...more,
  }) as Thrown
const wins = (trades: readonly Thrown[]): number =>
  trades.reduce(
    (sum, { qty, cost, worth }) =>
      sum + Math.log(1 + (qty * 100 * CENT - cost) / worth),
    0
  )

it("is the chance that nothing but wins has, when nothing but wins came", () => {
  // Eleven favorites at 99¢ that all won say next to nothing: 0.99 to the power of 11.
  const sure = Array.from({ length: 11 }, (_, at) => bought(at, 99))
  expect(luckOf(sure, wins(sure), random(), THROWS)).toBeCloseTo(0.895, 2)
  const even = Array.from({ length: 5 }, (_, at) => bought(at, 50))
  expect(luckOf(even, wins(even), random(), THROWS)).toBeCloseTo(1 / 32, 2)
})

it("takes what closes at the same moment for one throw, and not for a proof each", () => {
  const coins = Array.from({ length: 5 }, (_, at) =>
    bought(at, 50, { closeTs: 1 })
  )
  expect(luckOf(coins, wins(coins), random(), THROWS)).toBeCloseTo(0.5, 2)
})

it("lets only one side of a contract win", () => {
  const pair = [
    bought(1, 50),
    bought(1, 50, { side: "no", cost: 10 * CONTRACT * 49 * CENT }),
  ]
  // A cent a contract is sure, whichever side wins.
  const log = Math.log(1 + 0.1 / 100)
  expect(luckOf(pair, log, random(), THROWS)).toBe(1)
  expect(luckOf(pair, log + 0.001, random(), THROWS)).toBe(1 / (THROWS + 1))
})

it("is never zero, is the same for the same seed, and is unknown without a trade", () => {
  const many = Array.from({ length: 60 }, (_, at) => bought(at, 50))
  expect(luckOf(many, wins(many), random(), THROWS)).toBe(1 / (THROWS + 1))
  const some = many.slice(0, 4)
  expect(luckOf(some, 0, random(), 99)).toBe(luckOf(some, 0, random(), 99))
  expect(luckOf([], 0, random(), THROWS)).toBeNull()
})
