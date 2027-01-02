import { describe, expect, it } from "vitest"

import { FINE_TAILS } from "../ticks"
import { bookChangesOf } from "./book-change-variables"
import { bookStateOf } from "./book-state-variables"
import { moreBookOf } from "./book-variables"
import type { MarketEvent, MarketFacts } from "./events"
import { BookHistory } from "./history"
import { columnOf, createRegistry, registryOf } from "./registry"
import {
  ALL_SETTINGS,
  inOrder,
  laterReads,
  madeUpFacts,
  madeUpMarket,
  NOON,
  TEST_SETTINGS,
  TICKER,
} from "./testing"
import { change, complete, ms, trade, valuesOf, whole } from "./testing.by-hand"

/** A change of the book is half a second old when a bot can use it, so one of second 2 counts from second 3 on. */
const registry = registryOf(ALL_SETTINGS, moreBookOf(ALL_SETTINGS))
const valuesAt = (some: readonly MarketEvent[], at: number) =>
  valuesOf(registry, some, at)
const facts = (own: Partial<MarketFacts> = {}) => madeUpFacts(NOON, own)

/** 10 and 9 contracts at 45 and 44 cents, 20 and 7 at 47 and 48. */
const book = whole(0)

describe("the book's own price", () => {
  it("is the middle, in log-odds too, and leans to the side with less", () => {
    const at = valuesAt([book], 2)
    expect(at).toMatchObject({
      book_middle: 4_600,
      book_log_odds: Math.log(0.46 / 0.54),
      top_imbalance: (10 - 20) / 30,
    })
    // Twice as many wait at the ask, so it is twice as near to the bid.
    expect(at.microprice).toBeCloseTo(4_500 + 200 / 3, 9)
  })

  it("moves with a change once that is as old as stated, and not before", () => {
    const some = [book, change(2, "bid", 4_600, 3_000)]
    expect(valuesAt(some, 2).book_middle).toBe(4_600)
    expect(valuesAt(some, 3)).toMatchObject({
      book_middle: 4_650,
      microprice: (4_600 * 2_000 + 4_700 * 3_000) / 5_000,
      top_imbalance: (30 - 20) / 50,
    })
  })

  it("is unknown while a side is empty, and the imbalance is then all of one side", () => {
    const noBids = [
      book,
      change(2, "bid", 4_500, -1_000),
      change(2.1, "bid", 4_400, -900),
    ]
    expect(valuesAt(noBids, 3)).toMatchObject({
      ...{ book_middle: null, book_log_odds: null, microprice: null },
      ...{ spread_steps: null, top_imbalance: -1 },
      ...{ bid_depth_1c: 0, ask_depth_1c: 27, depth_imbalance_1c: -1 },
    })
    const nobody = [
      ...noBids,
      change(2.2, "ask", 4_700, -2_000),
      change(2.3, "ask", 4_800, -700),
    ]
    expect(valuesAt(nobody, 3)).toMatchObject({
      ...{ top_imbalance: null, ask_depth_10c: 0, depth_imbalance_10c: null },
    })
  })
})

it("counts the steps between the best prices by the prices that the contract has", () => {
  const steps = (own: Partial<MarketFacts>, ...some: MarketEvent[]) =>
    valuesAt([facts(own), ...some], 5).spread_steps
  expect(steps({}, book)).toBe(2)
  expect(steps({}, book, change(1, "bid", 4_600, 100))).toBe(1)
  // Tenths of a cent up to 10 cents, whole cents from there: 9.8, 9.9, 10, 11 and 12 cents.
  const low: MarketEvent = {
    ...{ type: "book", ticker: TICKER, ts: ms(1), seenTs: ms(1) },
    ...{ bids: [[970, 100]], asks: [[1_200, 100]] },
  }
  expect(steps({ bands: FINE_TAILS }, low)).toBe(5)
  // Nobody has said which prices there are.
  expect(valuesAt([book], 5)).toMatchObject({
    ...{ spread_steps: null, book_middle: 4_600 },
  })
})

describe("the depth", () => {
  const deep = [
    book,
    // 2, 5 and 10 cents behind the best bid, each to the cent, and one a tenth of a cent further.
    change(1, "bid", 4_300, 300),
    change(1, "bid", 4_000, 500),
    change(1, "bid", 3_500, 1_100),
    change(1, "bid", 3_490, 99_900),
    change(1, "ask", 5_700, 1_000),
  ]

  it("counts what waits up to so many cents behind the best price of its own side", () => {
    expect(valuesAt(deep, 3)).toMatchObject({
      ...{ bid_depth_1c: 19, bid_depth_2c: 22 },
      ...{ bid_depth_5c: 27, bid_depth_10c: 38 },
      ...{ ask_depth_1c: 27, ask_depth_5c: 27, ask_depth_10c: 37 },
      depth_imbalance_1c: (19 - 27) / (19 + 27),
      depth_imbalance_10c: (38 - 37) / (38 + 37),
    })
  })

  it("is the book as it stood, without what came, went or emptied a price since", () => {
    const since = [
      change(4.6, "bid", 4_300, -300),
      change(4.7, "bid", 4_500, 2_000),
      change(4.8, "ask", 4_700, -2_000),
      change(4.85, "ask", 4_900, 400),
    ]
    const before = valuesAt(deep, 5)
    expect(valuesAt([...deep, ...since], 5)).toEqual(before)
    // The best ask is 48 cents now, and 57 is less than 10 behind it.
    expect(valuesAt([...deep, ...since], 6)).toMatchObject({
      ...{ bid_depth_1c: 39, bid_depth_2c: 39, bid_depth_10c: 55 },
      ...{ ask_depth_1c: 11, ask_depth_10c: 21 },
    })
  })

  it("counts a change that is exactly as old as stated", () => {
    const some = [...deep, change(4.5, "bid", 4_500, 100)]
    expect(valuesAt(some, 5).bid_depth_1c).toBe(20)
    const later = [...deep, change(4.501, "bid", 4_500, 100)]
    expect(valuesAt(later, 5).bid_depth_1c).toBe(19)
  })

  it("is exact at every moment that is remembered, and unknown outside of that", () => {
    const history = new BookHistory(2_000)
    const step = (i: number, delta: number, price = 4_400) =>
      history.change({
        ...{ type: "change", ticker: TICKER, ts: i * 100, seenTs: i * 100 },
        ...{ side: "bid", price, delta },
      })
    const qtyAt = (i: number) => history.levels(i * 100)?.bid.get(4_400) ?? null
    expect(qtyAt(0)).toBeNull()
    history.whole({
      ...{ type: "book", ticker: TICKER, ts: 0, seenTs: 0 },
      ...{ bids: [[4_400, 7]], asks: [[4_700, 7]] },
    })
    expect(history.levels(-1)).toBeNull()
    // Many times as many changes as are kept, so that old ones are forgotten on the way.
    for (let i = 1; i <= 5_000; i++) {
      step(i, i)
      // Each step adds its number: 7 + 1 + 2 + ... + i.
      const before = Math.max(0, i - 15)
      expect(qtyAt(before)).toBe(7 + (before * (before + 1)) / 2)
    }
    step(5_001, 1, 4_700)
    expect(history.levels(500_100)).toBeNull()
    expect(qtyAt(5_000)).not.toBeNull()
    history.lose()
    expect(qtyAt(5_000)).toBeNull()
  })
})

describe("the order flow imbalance", () => {
  const perS = (pushed: number) => pushed / 5

  it("adds what comes to the bid and leaves the ask, and takes off the other way", () => {
    const some = [
      complete,
      book,
      change(6, "bid", 4_500, 600),
      // Behind the best price nobody pushes.
      change(6, "bid", 4_300, 5_000),
      change(7, "ask", 4_700, 400),
      // Buyers eat 9 contracts of the ask.
      trade(8, "yes", 4_700, 900),
      change(8, "ask", 4_700, -900),
    ]
    expect(valuesAt(some, 10).order_flow_imbalance_per_s_5s).toBe(
      perS(6 - 4 + 9)
    )
  })

  it("counts all that waits at a price when that becomes the best or stops to be it", () => {
    const up = [book, change(7, "bid", 4_600, 300)]
    expect(valuesAt(up, 10).order_flow_imbalance_per_s_5s).toBe(perS(3))
    const down = [book, change(7, "bid", 4_500, -1_000)]
    expect(valuesAt(down, 10).order_flow_imbalance_per_s_5s).toBe(perS(-10))
    const askUp = [book, change(7, "ask", 4_700, -2_000)]
    expect(valuesAt(askUp, 10).order_flow_imbalance_per_s_5s).toBe(perS(20))
  })

  it("is zero when nothing happened and unknown before the book was", () => {
    expect(valuesAt([book], 10)).toMatchObject({
      order_flow_imbalance_per_s_5s: 0,
      order_flow_imbalance_per_s_15s: null,
    })
  })
})

it("is null, every one of them, whenever the book is not whole", () => {
  const some = [facts(), book, change(2, "bid", 4_500, 300)]
  const gap: MarketEvent = {
    ...{ type: "gap", stream: "book", tickers: null, seenTs: ms(20.5) },
  }
  const isKnown = (events: readonly MarketEvent[], at: number) =>
    Object.entries(valuesAt(events, at)).flatMap(([name, value]) =>
      value === null ? [] : [name]
    )
  // All but the spans that look back to before noon.
  expect(isKnown(some, 19)).toHaveLength(registry.variables.length - 1)
  // The first book is half a second old at 0.5, so the second of noon has none.
  expect(isKnown(some, 0)).toEqual([])
  const lost = [...some, gap, change(21, "bid", 4_500, 100)]
  expect(isKnown(lost, 20)).not.toEqual([])
  expect(isKnown(lost, 22)).toEqual([])
  // Known again with the next whole book, and then it is that one.
  const again = [...lost, whole(25, 7_000)]
  expect(isKnown(again, 25)).toEqual([])
  expect(valuesAt(again, 26)).toMatchObject({
    ...{ bid_depth_1c: 79, top_imbalance: 50 / 90 },
    ...{ order_flow_imbalance_per_s_1s: null },
  })
  // A change that the book cannot hold says that one before it was missed.
  expect(isKnown([...some, change(20, "ask", 4_700, -9_900)], 22)).toEqual([])
  // For a moment the best bid is not below the best ask: one of the two has gone.
  const crossed = [...some, change(20, "bid", 4_700, 100)]
  expect(isKnown(crossed, 22)).toEqual([])
  // Its change comes: 1 contract came to the bid and 20 went from the ask, and both count.
  const settled = [...crossed, change(21.7, "ask", 4_700, -2_000)]
  expect(isKnown(settled, 22)).toEqual([])
  expect(valuesAt(settled, 23)).toMatchObject({
    ...{ book_middle: 4_750, order_flow_imbalance_per_s_5s: (1 + 20) / 5 },
    ...{ order_flow_imbalance_per_s_1s: 20 },
  })
})

describe("no look-ahead", () => {
  const events = inOrder([
    madeUpFacts(),
    ...madeUpMarket({ seed: 12, seconds: 120 }),
  ])
  const seconds = [62, 80, 101, 119].map((at) => NOON + at * 1_000)

  it("reads nothing that a bot does not have yet", () => {
    for (const t of seconds)
      expect(laterReads(registry, events, () => [], t)).toEqual([])
  })

  it("and the same test finds each of them as soon as it reads the book a moment too early", () => {
    // Each says an age a millisecond older than the one it reads, so what it reads is that much too fresh.
    const found = seconds.flatMap((t) =>
      laterReads(
        registry,
        events,
        () => [],
        t,
        ({ inputs }) => ({
          ...inputs,
          book: (inputs.book ?? 0) + 0.001,
        })
      )
    )
    const columns = registry.variables.map(columnOf)
    expect(columns.filter((column) => !found.includes(column))).toEqual([])
  })
})

it("stands behind all variables from before, so that none of them changed", () => {
  const all = createRegistry(ALL_SETTINGS).variables.map(columnOf)
  const own = registry.variables.map(columnOf)
  expect(own).toHaveLength(21)
  // Those of the shape of the book and of its changes came after them.
  const later = [...bookStateOf(ALL_SETTINGS), ...bookChangesOf(ALL_SETTINGS)]
  const added = later.map(columnOf)
  expect(all.slice(-own.length - added.length)).toEqual([...own, ...added])
  // Without the age of a contract's facts nobody knows its steps of price.
  expect(
    createRegistry(TEST_SETTINGS)
      .variables.slice(-20 - added.length)
      .map(columnOf)
  ).toEqual([...own.slice(0, 20), ...added])
})
