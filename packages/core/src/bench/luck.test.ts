/** How many legs luck alone puts above zero. Every trade is made up. */
import { expect, it } from "vitest"

import { feePerContract } from "../fees"
import { createRandom } from "../math/random"
import type { Random } from "../math/random"
import { STANDARD_FEES } from "../risk/account"
import { type DayTally, lossesAhead, summarizeDays } from "../sim/stats"
import { CENT, CONTRACT, type Price, PRICE_ONE } from "../units"
import { aboveZeroByLuck, benchLuck } from "./luck"
import { isAboveZero } from "./totals"

/** The prices and the trades a day that the table is the mean of. */
const PRICES = [10, 20, 30, 40, 50, 60, 70, 80, 90, 95, 98].map(
  (cents) => cents * CENT
)
const TRADES = [2, 5, 10, 20, 40]

/** Days on which a leg buys `trades` single contracts at `price` and holds them. What one is worth is its price and its fee, so there is no edge. */
function daysWithoutAnEdge(
  { price, trades }: { price: Price; trades: number },
  random: Random
): () => DayTally {
  const cost = price + feePerContract(price, STANDARD_FEES, "taker")
  const chance = cost / PRICE_ONE
  // How likely it is to win so many of the day's trades or fewer.
  const upTo: number[] = []
  let now = (1 - chance) ** trades
  for (let wins = 0; wins <= trades; wins++) {
    upTo.push((upTo.at(-1) ?? 0) + now)
    now *= ((trades - wins) / (wins + 1)) * (chance / (1 - chance))
  }
  const qty = trades * CONTRACT
  return () => {
    const drawn = random.uniform()
    const at = upTo.findIndex((one) => drawn <= one)
    const wins = at === -1 ? trades : at
    return {
      ...{ day: "", trades, markets: trades, wins, losses: trades - wins },
      ...{ qty, squares: trades * CONTRACT ** 2, paid: price * qty },
      worstLoss: wins < trades ? cost : 0,
      fees: (cost - price) * qty,
      pnl: (wins * PRICE_ONE - trades * cost) * CONTRACT,
    }
  }
}

it("is what legs without an edge come to, counted as the bench counts them", () => {
  const random = createRandom(20270102)
  const legs = 600
  for (const count of [2, 3, 5, 10, 30, 60]) {
    let above = 0
    let widened = 0
    for (const price of PRICES)
      for (const trades of TRADES) {
        const next = daysWithoutAnEdge({ price, trades }, random)
        for (let leg = 0; leg < legs; leg++) {
          const days = Array.from({ length: count }, next)
          if (isAboveZero(summarizeDays(days))) above++
          if (lossesAhead(days) > 0) widened++
        }
      }
    const all = PRICES.length * TRADES.length * legs
    // The losses still ahead are in the margin of every leg in profit.
    expect(widened / all).toBeGreaterThan(0.3)
    const chance = above / all
    // Three standard errors, and what the table rounds.
    const room = 3 * Math.sqrt((chance * (1 - chance)) / all) + 0.0005
    expect(
      Math.abs(chance - aboveZeroByLuck(count)),
      `${String(count)} days: ${String(chance)}`
    ).toBeLessThan(room)
  }
})

it("goes by the days of each leg, and grows with them", () => {
  const on = (days: number, legs = 1) =>
    Array.from({ length: legs }, () => ({ days }))
  expect(benchLuck([])).toBe(0)
  expect(benchLuck([...on(1, 40), ...on(2, 40)])).toBe(0)
  // Thirty legs with three days each: about none.
  expect(benchLuck(on(3, 30))).toBe(0.03)
  expect(benchLuck([...on(9, 50), ...on(1_000, 50)])).toBe(1.4)
  const chances = Array.from({ length: 400 }, (_, days) =>
    aboveZeroByLuck(days)
  )
  expect(chances).toEqual([...chances].sort((a, b) => a - b))
  expect(chances[0]).toBe(0)
})
