import { createHash } from "node:crypto"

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

/** The odds that the nightly numbers gave, for some of the markets. */
const nightly = markets.map((one, i): MarketBars =>
  i % 2 === 1
    ? one
    : {
        ...one,
        nightly: {
          odds: one.odds.map((odds) => (odds * 7) % 10_000),
          expectedMove: one.expectedMove && one.expectedMove * 1.1,
          lastWindowSd: null,
        },
      }
)

it("keeps the odds of the nightly numbers beside the others", () => {
  expect(unpackBars(packBars(nightly))).toEqual(nightly)
})

/** What these markets were packed into before there were nightly odds. */
const AS_ALWAYS =
  "742e7dc47b49d5079e7a6f047d6066697328124fbff1a8d3b21e94be10ed0483"

it("packs markets without nightly odds as it always has", () => {
  const packed = packBars(markets)
  expect(new TextDecoder().decode(packed.subarray(0, 4))).toBe("KTB2")
  expect(createHash("sha256").update(packed).digest("hex")).toBe(AS_ALWAYS)
  expect(new TextDecoder().decode(packBars(nightly).subarray(0, 4))).toBe(
    "KTB3"
  )
})

it("does not care where in memory the file landed", () => {
  const packed = packBars(markets)
  for (const shift of [1, 4, 8]) {
    const elsewhere = Buffer.alloc(packed.length + shift + 3)
    elsewhere.set(packed, shift)
    const file = elsewhere.subarray(shift, shift + packed.length)
    expect(unpackBars(file)).toEqual(markets)
  }
  const file = Buffer.concat([Buffer.alloc(3), packBars(nightly)]).subarray(3)
  expect(unpackBars(file)).toEqual(nightly)
})

it("keeps the numbers of a market apart from those of its neighbours", () => {
  const [first, second] = unpackBars(packBars(markets))
  first?.high.fill(0)
  expect(second).toEqual(markets[1])
})

it("refuses what it cannot pack or unpack", () => {
  const uneven = { ...market("A", 5, 0), low: new Uint16Array(4) }
  expect(() => packBars([uneven])).toThrow("different lengths")
  const short = {
    ...market("A", 5, 0),
    nightly: { ...market("A", 4, 0), odds: new Uint16Array(4) },
  }
  expect(() => packBars([short])).toThrow("different lengths")

  const packed = packBars(markets)
  const more = packBars(nightly)
  expect(() => unpackBars(more.slice(0, -1))).toThrow()
  expect(() => unpackBars(Uint8Array.from([...more, 0]))).toThrow()
  for (const damaged of [
    new Uint8Array(0),
    new TextEncoder().encode("<!doctype html><title>Not found</title>"),
    packed.slice(0, -1),
    packed.slice(0, packed.length / 2),
    Uint8Array.from([...packed, 0]),
  ])
    expect(() => unpackBars(damaged)).toThrow()
})

it("keeps the strike of the 15-minute window in the header, so that a reader that does not know it reads all else as before", () => {
  const levels = [...markets, ...nightly].map((one): MarketBars => ({
    ...one,
    windowStrike: 50_123.45,
  }))
  const packed = packBars(levels)
  expect(unpackBars(packed)).toEqual(levels)
  // The mark says how the columns lie. It is the one of a file without strikes, and so are the columns.
  const plain = packBars([...markets, ...nightly])
  expect(packed.slice(0, 4)).toEqual(plain.slice(0, 4))
  const columnsOf = (file: Uint8Array): Uint8Array => {
    const header = new DataView(file.buffer).getUint32(4, true)
    return file.slice(Math.ceil((8 + header) / 8) * 8)
  }
  expect(columnsOf(packed)).toEqual(columnsOf(plain))
})
