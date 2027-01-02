import { describe, expect, it } from "vitest"

import { bookStateOf } from "./book-state-variables"
import type { MarketEvent } from "./events"
import { columnOf, registryOf } from "./registry"
import { createSeconds } from "./seconds"
import {
  ALL_SETTINGS,
  inOrder,
  laterReads,
  madeUpFacts,
  madeUpMarket,
  neverCloses,
  NOON,
} from "./testing"
import { change, complete, ms, trade, valuesOf, whole } from "./testing.by-hand"

/** A change of the book is half a second old when a bot can use it, so one of second 2 counts from second 3 on. */
const registry = registryOf(ALL_SETTINGS, bookStateOf(ALL_SETTINGS))
const valuesAt = (some: readonly MarketEvent[], at: number) =>
  valuesOf(registry, some, at)
const columns = registry.variables.map(columnOf)

/** Bids: 10, 9, 30 and 5 contracts at 45, 44, 41 and 35 cents, and 999 at 1 cent. Asks: 20 and 7 at 47 and 48. */
const deep = [
  whole(0),
  change(1, "bid", 4_100, 3_000),
  change(1, "bid", 3_500, 500),
  change(1, "bid", 100, 99_900),
]

describe("the levels behind the best price", () => {
  it("have their size by their place, and 0 where nobody waits", () => {
    expect(valuesAt(deep, 3)).toMatchObject({
      ...{ bid_volume_level_2: 9, bid_volume_level_3: 30 },
      ...{ bid_volume_level_4: 5, bid_volume_level_5: 999 },
      ...{ ask_volume_level_2: 7, ask_volume_level_3: 0 },
      ...{ bid_levels: 5, ask_levels: 2 },
    })
    // The best bid goes, and each one behind it moves up. A price that is empty is no level.
    const less = [...deep, change(3, "bid", 4_500, -1_000)]
    expect(valuesAt(less, 4)).toMatchObject({
      ...{ bid_volume_level_2: 30, bid_volume_level_5: 0, bid_levels: 4 },
    })
  })

  it("have gaps between them, the widest of those that are near", () => {
    expect(valuesAt(deep, 3)).toMatchObject({
      ...{ bid_gap_behind_best: 100, ask_gap_behind_best: 100 },
      // From 41 to 35 cents. The one cent is further behind than counts.
      ...{ bid_widest_gap_10c: 600, ask_widest_gap_10c: 100 },
    })
    // A level exactly 10 cents behind the best is near, and one a tenth of a cent further is not.
    const edge = [...deep, change(1, "ask", 5_700, 100)]
    expect(valuesAt(edge, 3).ask_widest_gap_10c).toBe(900)
    const beyond = [...deep, change(1, "ask", 5_710, 100)]
    expect(valuesAt(beyond, 3).ask_widest_gap_10c).toBe(100)
  })

  it("name the largest of those that are near, and the nearer of two that are equal", () => {
    expect(valuesAt(deep, 3)).toMatchObject({
      ...{ bid_largest_volume_10c: 30, bid_largest_distance_10c: 400 },
      ...{ ask_largest_volume_10c: 20, ask_largest_distance_10c: 0 },
    })
    const equal = [...deep, change(2, "bid", 4_400, 2_100)]
    expect(valuesAt(equal, 3)).toMatchObject({
      ...{ bid_largest_volume_10c: 30, bid_largest_distance_10c: 100 },
    })
  })

  it("say how fast the book gets deeper", () => {
    // Up to 0 and 1 cent behind the best ask wait 20 and 27: 7 for a cent.
    expect(valuesAt(deep, 3).ask_slope_10c).toBe(7)
    // 10, 19, 49 and 54 at 0, 1, 4 and 10 cents. Means 3.75 and 33.
    const points = [
      [0, 10],
      [1, 19],
      [4, 49],
      [10, 54],
    ] as const
    const above = points.reduce((sum, [x, y]) => sum + (x - 3.75) * (y - 33), 0)
    const below = points.reduce((sum, [x]) => sum + (x - 3.75) ** 2, 0)
    expect(valuesAt(deep, 3).bid_slope_10c).toBeCloseTo(above / below, 9)
  })

  it("have no gap and no slope when there is one, and no largest when there is none", () => {
    const one = [whole(0), change(1, "ask", 4_800, -700)]
    expect(valuesAt(one, 2)).toMatchObject({
      ...{ ask_gap_behind_best: null, ask_widest_gap_10c: null },
      ...{ ask_slope_10c: null, ask_largest_volume_10c: 20, ask_levels: 1 },
    })
    const none = [...one, change(1.1, "ask", 4_700, -2_000)]
    expect(valuesAt(none, 2)).toMatchObject({
      ...{ ask_levels: 0, ask_volume_level_2: 0, ask_gap_behind_best: null },
      ...{ ask_largest_volume_10c: null, ask_largest_distance_10c: null },
      ...{ buy_price_10: null, sell_price_10: 4_500, is_book_whole: 1 },
    })
  })
})

describe("the price of many contracts at once", () => {
  it("is the average of what is taken, level by level", () => {
    const at = valuesAt(deep, 3)
    expect(at).toMatchObject({ buy_price_10: 4_700, sell_price_10: 4_500 })
    // 10 at 45, 9 at 44, 30 at 41, 5 at 35 and the last 46 at 1 cent.
    expect(at.sell_price_100).toBe(
      (10 * 4_500 + 9 * 4_400 + 30 * 4_100 + 5 * 3_500 + 46 * 100) / 100
    )
  })

  it("is null when fewer wait, and known when it is exactly as many", () => {
    expect(valuesAt(deep, 3).buy_price_100).toBeNull()
    const enough = [...deep, change(1, "ask", 9_900, 7_300)]
    expect(valuesAt(enough, 3)).toMatchObject({
      buy_price_100: (20 * 4_700 + 7 * 4_800 + 73 * 9_900) / 100,
      buy_price_1000: null,
    })
  })
})

describe("whether the book can be believed", () => {
  const gap: MarketEvent = {
    ...{ type: "gap", stream: "book", tickers: null, seenTs: ms(20.5) },
  }
  const knownOf = (some: readonly MarketEvent[], at: number) =>
    Object.entries(valuesAt(some, at)).flatMap(([name, value]) =>
      value === null ? [] : [name]
    )

  it("says that it is not whole, and then nothing else is known", () => {
    for (const [some, at] of [
      [[...deep, gap, change(21, "bid", 4_500, 100)], 22],
      // A change that the book cannot hold says that one before it was missed.
      [[...deep, change(20, "ask", 4_700, -9_900)], 22],
      [[...deep, gap, whole(25)], 25],
    ] as const) {
      expect(valuesAt(some, at).is_book_whole).toBe(0)
      expect(knownOf(some, at)).toEqual(["is_book_whole"])
    }
    const again = valuesAt([...deep, gap, whole(25)], 26)
    expect(again).toMatchObject({ is_book_whole: 1, bid_levels: 2 })
    // When it changed last before the gap is no longer known, and it has not changed since.
    expect(again.book_age).toBeNull()
  })

  it("does not say so before the first book: a reader that just began would call a good book bad", () => {
    expect(knownOf([complete, trade(1, "yes", 4_700, 100)], 3)).toEqual([])
    expect(knownOf([gap, whole(25)], 25)).toEqual([])
    expect(valuesAt([gap, whole(25)], 26).is_book_whole).toBe(1)
  })

  it.each([
    ["crossed", 4_800],
    ["locked", 4_700],
  ])(
    "says that it is %s, and gives no number of it until it is mended",
    (_, bid) => {
      const fault = [...deep, change(20, "bid", bid, 100)]
      expect(valuesAt(fault, 20).is_book_crossed).toBe(0)
      expect(valuesAt(fault, 21)).toMatchObject({
        ...{ is_book_crossed: 1, is_book_whole: 1, book_age: 1 },
      })
      expect(knownOf(fault, 21)).toEqual([
        "is_book_whole",
        "is_book_crossed",
        "book_age",
      ])
      const mended = [
        ...fault,
        change(21, "ask", 4_700, -2_000),
        change(21, "ask", 4_800, -700),
        change(21, "ask", 4_900, 100),
      ]
      expect(valuesAt(mended, 22)).toMatchObject({
        ...{ is_book_crossed: 0, ask_levels: 1, bid_volume_level_2: 10 },
      })
    }
  )
})

describe("the age of the book", () => {
  it("counts from its newest change, at any price, that is as old as stated", () => {
    const some = [...deep, change(7.25, "bid", 100, 100)]
    expect(valuesAt(some, 7).book_age).toBe(6)
    expect(valuesAt(some, 9).book_age).toBe(1.75)
    // A trade is no change of the book, and the same book again is none either.
    const same = [trade(9, "yes", 4_700, 100), whole(0)]
    expect(valuesAt([...some, ...same], 11).book_age).toBe(3.75)
  })

  it("is unknown when it is longer than anything looks back, in every second from then on", () => {
    const seconds = createSeconds({
      registry,
      tallies: () => [],
      closeOf: neverCloses,
    })
    for (const event of deep) seconds.hear(event)
    const place = columns.indexOf("book_age_v1")
    const rows = seconds.advance(ms(3_000))
    const ages = rows.map(({ ts, raw }) => [(ts - NOON) / 1_000, raw[place]])
    // 600 s and half a second back from second 601 is the last that holds the change of second 1.
    expect(ages.filter(([, age]) => age !== null).at(-1)).toEqual([601, 600])
    expect(ages.at(-1)).toEqual([602, null])
  })
})

describe("no look-ahead", () => {
  const events = inOrder([
    madeUpFacts(),
    ...madeUpMarket({ seed: 12, seconds: 120 }),
    // Enough for the largest order, far behind the best prices.
    change(30, "bid", 100, 200_000),
    change(30, "ask", 9_900, 200_000),
  ])
  const moments = [62, 80, 101, 119].map((at) => NOON + at * 1_000)

  it("reads nothing that a bot does not have yet", () => {
    for (const t of moments)
      expect(laterReads(registry, events, () => [], t)).toEqual([])
  })

  it("and the same test finds each of them as soon as it reads the book a moment too early", () => {
    // Each says an age a millisecond older than the one it reads, so what it reads is that much too fresh.
    const found = moments.flatMap((t) =>
      laterReads(
        registry,
        events,
        () => [],
        t,
        ({ inputs }) => ({ book: (inputs.book ?? 0) + 0.001 })
      )
    )
    // One change more leaves a whole book whole.
    expect(columns.filter((column) => !found.includes(column))).toEqual([
      "is_book_whole_v1",
    ])
  })

  it("finds that one when the whole book comes a moment too early", () => {
    // Each arrives a tenth of a second after its time.
    expect(valuesAt([whole(4.5)], 5).is_book_whole).toBe(1)
    expect(valuesAt([whole(4.501)], 5).is_book_whole).toBeNull()
  })
})
