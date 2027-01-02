import type { HeldWorth } from "@ktrader/core/risk/worth"
import { CENT, CONTRACT } from "@ktrader/core/units"
import { describe, expect, it } from "vitest"

import type { Holding } from "./live"
import type { PositionMark, PositionMarks } from "./marks"
import {
  depthWords,
  gapWords,
  positionRows,
  strikeLevel,
} from "./position-rows"

const TICKER = "KXBTC15M-26DEC281430-30"
const worth = (over: Partial<HeldWorth> = {}): HeldWorth => ({
  ...{ side: "no", qty: 10 * CONTRACT, entry: 37 * CENT },
  ...{ exit: null, ifSold: null, ifWon: 6_130_000, ifLost: -3_870_000 },
  ...over,
})
const holding = (over: Partial<Holding> = {}): Holding => ({
  ticker: TICKER,
  kind: "updown",
  position: {
    ...{ ticker: TICKER, qty: -10 * CONTRACT, cost: 3_700_000 },
    ...{ realized: 0, fees: 170_000 },
  },
  worth: worth(),
  quote: null,
  closeTs: 2_000,
  isOver: false,
  target: null,
  ...over,
})
const depth = (levels: number, contracts: number) => ({
  levels,
  qty: contracts * CONTRACT,
})
const mark = (over: Partial<PositionMark> = {}): PositionMark => ({
  ticker: TICKER,
  qty: -10 * CONTRACT,
  sides: {
    yes: {
      ...{ bid: 61 * CENT, ask: 63 * CENT },
      ...{ bids: depth(2, 800), asks: depth(3, 700) },
    },
    no: {
      ...{ bid: 37 * CENT, ask: 39 * CENT },
      ...{ bids: depth(3, 700), asks: depth(2, 800) },
    },
  },
  worth: worth({ exit: 37 * CENT, ifSold: -333_170 }),
  coin: "Bitcoin",
  spot: 93_906,
  strike: { floor: 94_000, cap: null },
  gap: { level: 94_000, dollars: -94, share: -0.001, side: "no" },
  entry: {
    ...{ spot: 94_470, ts: 1_000 },
    gap: { level: 94_000, dollars: 470, share: 0.005, side: "yes" },
  },
  closeTs: 2_000,
  ...over,
})
const marks = (...all: PositionMark[]): PositionMarks => ({
  now: 1_500,
  marks: all,
  problems: [],
})

describe("positionRows", () => {
  it("takes the book, the worth, the coin and the strike from the server's reading", () => {
    const read = mark()
    const [row] = positionRows([holding()], marks(read))
    expect(row).toMatchObject({
      worth: read.worth,
      sides: read.sides,
      coin: "Bitcoin",
      spot: 93_906,
      strike: read.strike,
      gap: read.gap,
      entry: read.entry,
    })
  })

  it("keeps this browser's own prices where it reads them, with the server's book beside them", () => {
    const live = holding({
      quote: { bid: 58 * CENT, ask: 60 * CENT },
      worth: worth({ exit: 40 * CENT, ifSold: -41_000 }),
    })
    const [row] = positionRows([live], marks(mark()))
    expect(row?.worth).toBe(live.worth)
    expect(row?.sides).toEqual({
      yes: {
        ...{ bid: 58 * CENT, ask: 60 * CENT },
        ...{ bids: depth(2, 800), asks: depth(3, 700) },
      },
      no: {
        ...{ bid: 40 * CENT, ask: 42 * CENT },
        ...{ bids: depth(3, 700), asks: depth(2, 800) },
      },
    })
  })

  it("shows the browser's prices without a book until the server has answered", () => {
    const live = holding({ quote: { bid: 58 * CENT, ask: null } })
    const [row] = positionRows([live], null)
    expect(row?.sides).toEqual({
      yes: { bid: 58 * CENT, ask: null, bids: null, asks: null },
      no: { bid: null, ask: 42 * CENT, bids: null, asks: null },
    })
    expect(row).toMatchObject({ spot: null, gap: null, entry: null })
  })

  it("does not take the sums of a reading that was about another number of contracts", () => {
    const grown = holding()
    const [row] = positionRows(
      [grown],
      marks(mark({ qty: -5 * CONTRACT, worth: worth({ qty: 5 * CONTRACT }) }))
    )
    expect(row?.worth).toBe(grown.worth)
    expect(row?.sides).not.toBeNull()
  })

  it("has no prices for a contract that closed and waits for its result", () => {
    const over = holding({ isOver: true })
    const [row] = positionRows([over], marks(mark()))
    expect(row).toMatchObject({ sides: null, worth: over.worth })
    // Where the coin stood at the buy still says how the trade was meant.
    expect(row?.entry?.spot).toBe(94_470)
  })

  it("knows the price to beat from this browser when the server knows no strike", () => {
    const [row] = positionRows(
      [holding({ target: 94_000, decimals: 4 })],
      marks(mark({ strike: null, gap: null }))
    )
    expect(row).toMatchObject({
      strike: { floor: 94_000, cap: null },
      gap: null,
      decimals: 4,
    })
  })

  it("has a row for a holding that the server did not read", () => {
    const other = holding({ ticker: "TEST-1" })
    const [row] = positionRows([other], marks(mark()))
    expect(row).toMatchObject({ sides: null, coin: null, strike: null })
  })
})

describe("the words of a row", () => {
  it("say the distance with its sign, in dollars and percent", () => {
    expect(gapWords({ dollars: 470.12, share: 0.005001 })).toBe(
      "+$470.12, +0.50%"
    )
    expect(gapWords({ dollars: -94, share: -0.001 })).toBe("−$94.00, −0.10%")
    expect(gapWords({ dollars: 0, share: 0 })).toBe("$0.00, 0.00%")
    expect(gapWords({ dollars: -0.0125, share: -0.0119 }, 4)).toBe(
      "−$0.0125, −1.19%"
    )
  })

  it("say what waits on one side of a book", () => {
    expect(depthWords(depth(2, 800))).toBe("800 at 2 prices")
    expect(depthWords(depth(1, 2.5))).toBe("2.5 at 1 price")
    expect(depthWords(depth(0, 0))).toBe("none")
  })

  it("name one level for a strike with one edge, and none for a range", () => {
    expect(strikeLevel({ floor: 94_000, cap: null })).toBe(94_000)
    expect(strikeLevel({ floor: null, cap: 91_000 })).toBe(91_000)
    expect(strikeLevel({ floor: 94_000, cap: 94_250 })).toBeNull()
  })
})
