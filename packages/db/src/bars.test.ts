import type { MarketBars } from "@ktrader/core"
import { createRandom } from "@ktrader/core/testing/random"
import { expect, it } from "vitest"

import { packBars, unpackBars } from "./bars"

const random = createRandom(7)

function market(ticker: string, bars: number, before: number): MarketBars {
  const fill = <T extends { [i: number]: number; length: number }>(
    column: T,
    size: number
  ): T => {
    for (let i = 0; i < column.length; i++) column[i] = size * random.uniform()
    return column
  }
  return {
    ticker,
    kind: "updown",
    openTs: 1_798_400_000_000,
    closeTs: 1_798_400_900_000,
    floorStrike: 50_000.25,
    capStrike: null,
    result: "yes",
    stepMs: 10_000,
    index: fill(new Float64Array(bars), 1e5),
    history: fill(new Float64Array(before), 1e5),
    bigNet: fill(new Float32Array(bars), 1e6),
    bid: fill(new Uint16Array(bars), 1e4),
    ask: fill(new Uint16Array(bars), 1e4),
    low: fill(new Uint16Array(bars), 1e4),
    high: fill(new Uint16Array(bars), 1e4),
    odds: fill(new Uint16Array(bars), 1e4),
    expectedMove: bars > 5 ? 0.0015 : null,
    lastWindowSd: bars > 5 ? -1.25 : null,
  }
}

// Odd lengths and tickers of every length, so that something would end up misaligned if it could.
const markets = [
  market("A", 90, 60),
  market("BB", 1, 0),
  market("Zürich", 7, 3),
  market("", 0, 5),
  market("DDDD", 91, 1),
]

it("gives back exactly what was packed", () => {
  expect(unpackBars(packBars(markets))).toEqual(markets)
  expect(unpackBars(packBars([]))).toEqual([])
})

it("does not care where in memory the file landed", () => {
  const packed = packBars(markets)
  for (const shift of [1, 4, 8]) {
    const elsewhere = Buffer.alloc(packed.length + shift + 3)
    elsewhere.set(packed, shift)
    const file = elsewhere.subarray(shift, shift + packed.length)
    expect(unpackBars(file)).toEqual(markets)
  }
})

it("keeps the numbers of a market apart from those of its neighbours", () => {
  const [first, second] = unpackBars(packBars(markets))
  first?.high.fill(0)
  expect(second).toEqual(markets[1])
})

it("refuses what it cannot pack or unpack", () => {
  const uneven = { ...market("A", 5, 0), low: new Uint16Array(4) }
  expect(() => packBars([uneven])).toThrow("different lengths")

  const packed = packBars(markets)
  for (const damaged of [
    new Uint8Array(0),
    new TextEncoder().encode("<!doctype html><title>Not found</title>"),
    packed.slice(0, -1),
    packed.slice(0, packed.length / 2),
    Uint8Array.from([...packed, 0]),
  ])
    expect(() => unpackBars(damaged)).toThrow()
})
