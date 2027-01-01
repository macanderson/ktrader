import { expect, it } from "vitest"

import { createRandom } from "../math/random"
import { CENT, CONTRACT } from "../units"
import { luckOf } from "./luck"
import type { Thrown } from "./luck"

const THROWS = 9_999
const random = () => createRandom(7)

/** Ten contracts of YES at `cents` without a fee, out of an account of $100. */
const bought = (
  at: number,
  cents: number,
  more: Partial<Thrown> = {}
): Thrown => ({
  ...{ ticker: `M-${at}-00`, result: `M-${at}` },
  ...{ fromTs: at - 0.5, closeTs: at },
  side: "yes",
  ...{ qty: 10 * CONTRACT, cost: 10 * CONTRACT * cents * CENT },
  ...{ chance: cents / 100, worth: 100_000_000 },
  ...more,
})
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

it("takes coins that close at the same moment for one throw, and not for a proof each", () => {
  const coins = Array.from({ length: 5 }, (_, at) =>
    bought(at, 50, { fromTs: 0, closeTs: 1 })
  )
  expect(luckOf(coins, wins(coins), random(), THROWS)).toBeCloseTo(0.5, 2)
})

it("takes what was held at the same time for one throw, also when it closes apart", () => {
  // A level of an hour beside the four quarters of that hour, and then a quarter of the next one.
  const hour = bought(9, 50, { fromTs: 0, closeTs: 4 })
  const quarters = [1, 2, 3, 4].map((at) => bought(at, 50))
  const held = [...quarters, hour]
  expect(luckOf(held, wins(held), random(), THROWS)).toBeCloseTo(0.5, 2)
  const more = [...held, bought(5, 50, { fromTs: 4 })]
  expect(luckOf(more, wins(more), random(), THROWS)).toBeCloseTo(0.25, 2)
  // Quarters that only follow each other are a throw each.
  expect(luckOf(quarters, wins(quarters), random(), THROWS)).toBeCloseTo(
    1 / 16,
    2
  )
})

it("finds no edge in a bot that earns only its fees back", () => {
  // 600 at 50¢ with a fee of 1.75¢, of which 51.75% win: nothing is left.
  const qty = 10 * CONTRACT
  const cost = qty * 51.75 * CENT
  const flat = Array.from({ length: 600 }, (_, at) => bought(at, 50, { cost }))
  const log = flat.reduce(
    (sum, { worth }, at) =>
      sum + Math.log(1 + ((at < 310.5 ? qty * 100 * CENT : 0) - cost) / worth),
    0
  )
  const luck = luckOf(flat, log, random(), 999) ?? 0
  expect(luck).toBeGreaterThan(0.4)
  expect(luck).toBeLessThan(0.6)
})

it("gives the better side of a contract that was bought on both what pays the cost back", () => {
  // Twenty of YES and ten of NO, 52¢ each: YES pays when it has a chance of 56%.
  const both = [
    bought(1, 50, { qty: 20 * CONTRACT, cost: 20 * CONTRACT * 52 * CENT }),
    bought(1, 50, { side: "no", cost: 10 * CONTRACT * 52 * CENT }),
  ]
  const log = Math.log(1 + (20 * 100 - 30 * 52) / 10_000)
  expect(luckOf(both, log, random(), 99_999)).toBeCloseTo(0.56, 2)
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
