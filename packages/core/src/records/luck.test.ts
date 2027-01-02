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

/** What the trades made, each on a result of its own. */
const logOf = (pnls: readonly number[], worth = 100_000_000): number =>
  pnls.reduce((sum, pnl) => sum + Math.log(1 + pnl / worth), 0)
/** Ten contracts of one window at `cents`, on so many coins. */
const coinsAt = (count: number, cents: number): Thrown[] =>
  Array.from({ length: count }, (_, at) =>
    bought(at, cents, { fromTs: 0, closeTs: 1 })
  )
const qtyOf = 10 * CONTRACT
const soldAt = (cents: number, qty = qtyOf, fees = 0): Partial<Thrown> => ({
  sold: { qty, value: qty * cents * CENT - fees, fees },
})

it("gives each contract a throw of its own where that is likelier, as when one of several wins", () => {
  const oneWins = (count: number, cents: number): number =>
    logOf([
      qtyOf * (100 - cents) * CENT,
      ...Array.from({ length: count - 1 }, () => -qtyOf * cents * CENT),
    ])
  for (const [count, cents] of [
    [5, 4],
    [6, 8],
  ] as const)
    expect(
      luckOf(coinsAt(count, cents), oneWins(count, cents), random(), THROWS)
    ).toBeCloseTo(1 - (1 - cents / 100) ** count, 1.5)
})

it("gives a side that was sold a fair chance of the price of the sale", () => {
  const sold = bought(1, 4, soldAt(10))
  const made = logOf([qtyOf * 6 * CENT])
  expect(luckOf([sold], made, random(), THROWS)).toBeCloseTo(0.4, 1.5)
  // The same for NO. The fees of both orders count: 4.5¢ for what brought 9¢.
  const fee = qtyOf * CENT
  const no = bought(1, 4, {
    ...{ side: "no", cost: qtyOf * 4.5 * CENT + fee },
    ...soldAt(10, qtyOf, fee),
  })
  const left = logOf([qtyOf * 4.5 * CENT])
  expect(luckOf([no], left, random(), THROWS)).toBeCloseTo(0.5, 1.5)
  // Where the middle price said 5¢, the sale was half as good as sure.
  expect(
    luckOf([{ ...sold, chance: 0.05 }], made, random(), THROWS)
  ).toBeCloseTo(0.5, 1.5)
})

it("takes a window that lost for no proof of an edge", () => {
  // Four coins at 4¢: one sold at 10¢, and three worth nothing.
  const [first, ...rest] = coinsAt(4, 4)
  if (!first) throw new Error("No coin.")
  const log = logOf([6, -4, -4, -4].map((cents) => qtyOf * cents * CENT))
  const luck = luckOf(
    [{ ...first, ...soldAt(10) }, ...rest],
    log,
    random(),
    999
  )
  expect(luck).toBeGreaterThan(0.4)
  // Sold at a loss, by a stop: whatever else could have come was better.
  const stopped = bought(1, 4, soldAt(2))
  expect(luckOf([stopped], logOf([-qtyOf * 2 * CENT]), random(), THROWS)).toBe(
    1
  )
})

it("throws what was sold and what was held of one trade on the same throw", () => {
  // Half sold at twice the cost, and the other half worth nothing: as good as it began.
  const half = bought(1, 40, soldAt(80, qtyOf / 2))
  expect(luckOf([half], 0, random(), THROWS)).toBeCloseTo(0.5, 1.5)
})

it("tells no more of a hundred bots without an edge that luck is at most 5% than five or so", () => {
  const draw = createRandom(3)
  const isToldAnEdge = (windows: number, coins: number): boolean => {
    const pnls: number[] = []
    const trades = Array.from({ length: windows * coins }, (_, n) => {
      const at = Math.floor(n / coins)
      const reached = draw.uniform() < 0.4
      pnls.push(qtyOf * (reached ? 6 : -4) * CENT)
      return bought(at, 4, {
        ...{ ticker: `C${n}-${at}-00`, result: `C${n}-${at}` },
        ...(reached && soldAt(10)),
      })
    })
    return (luckOf(trades, logOf(pnls), draw, 199) ?? 1) <= 0.05
  }
  for (const [windows, coins] of [
    [1, 1],
    [1, 4],
    [2, 4],
  ] as const) {
    const told = Array.from({ length: 200 }, () => isToldAnEdge(windows, coins))
    expect(told.filter(Boolean).length).toBeLessThanOrEqual(10)
  }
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
