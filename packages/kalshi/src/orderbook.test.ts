import { describe, expect, it } from "vitest"

import { LiveBook } from "./orderbook"

const book = () =>
  new LiveBook(
    "T",
    [
      [4_200, 1_000],
      [4_300, 500],
      [100, 9_000],
      [50, 0],
    ],
    [
      [4_600, 700],
      [4_500, 200],
    ],
    1
  )

describe("LiveBook", () => {
  it("sorts both sides best first and leaves out empty levels", () => {
    expect(book().read()).toEqual({
      ticker: "T",
      ts: 1,
      bids: [
        { price: 4_300, qty: 500 },
        { price: 4_200, qty: 1_000 },
        { price: 100, qty: 9_000 },
      ],
      asks: [
        { price: 4_500, qty: 200 },
        { price: 4_600, qty: 700 },
      ],
    })
  })

  it("follows the best price as levels come and go", () => {
    const live = book()
    expect(live.top("bid")).toEqual({ price: 4_300, qty: 500 })
    expect(live.change("bid", 4_300, -500, 2)).toBe(true)
    expect(live.top("bid")).toEqual({ price: 4_200, qty: 1_000 })
    live.change("bid", 4_400, 25, 3)
    expect(live.top("bid")).toEqual({ price: 4_400, qty: 25 })
    live.change("ask", 4_500, -200, 4)
    live.change("ask", 4_600, -700, 5)
    expect(live.top("ask")).toBeNull()
    expect(live.ts).toBe(5)
  })

  it("says when a change cannot be right, and stays as it was", () => {
    const live = book()
    const before = live.read()
    expect(live.change("bid", 4_300, -501, 9)).toBe(false)
    expect(live.change("ask", 4_700, -1, 9)).toBe(false)
    expect(live.read()).toEqual(before)
  })

  it("is crossed when a bid reaches the lowest offer", () => {
    const live = book()
    expect(live.isCrossed).toBe(false)
    live.change("bid", 4_500, 100, 2)
    expect(live.isCrossed).toBe(true)
    live.change("ask", 4_500, -200, 3)
    expect(live.isCrossed).toBe(false)
    expect(new LiveBook("T", [], [[100, 1]], 1).isCrossed).toBe(false)
  })

  it("hands out copies", () => {
    const live = book()
    const copy = live.read()
    live.change("bid", 4_300, 100, 2)
    expect(copy.bids[0]?.qty).toBe(500)
  })

  it("agrees with a plain recount after 20,000 random changes", () => {
    const live = new LiveBook("T", [], [], 0)
    const plain = { bid: new Map<number, number>(), ask: new Map() }
    let seed = 7
    const random = (below: number): number => {
      seed = (seed * 48_271) % 2_147_483_647
      return seed % below
    }
    for (let i = 1; i <= 20_000; i++) {
      const side = random(2) === 0 ? "bid" : "ask"
      const price = 100 * (1 + random(99))
      const have = Number(plain[side].get(price) ?? 0)
      // Half of the changes empty a level, which is what moves the best price.
      const delta = have > 0 && random(2) === 0 ? -have : 1 + random(1_000)
      expect(live.change(side, price, delta, i)).toBe(true)
      plain[side].set(price, have + delta)
      const filled = [...plain[side]].filter(([, qty]) => Number(qty) > 0)
      const prices = filled.map(([at]) => Number(at))
      const best = side === "bid" ? Math.max(...prices) : Math.min(...prices)
      expect(live.top(side)?.price ?? null).toBe(
        prices.length > 0 ? best : null
      )
    }
    for (const side of ["bid", "ask"] as const) {
      const sign = side === "bid" ? -1 : 1
      const expected = [...plain[side]]
        .map(([price, qty]) => ({ price: Number(price), qty: Number(qty) }))
        .filter(({ qty }) => qty > 0)
        .sort((a, b) => sign * (a.price - b.price))
      const { bids, asks } = live.read()
      expect(side === "bid" ? bids : asks).toEqual(expected)
    }
  })
})
