import { describe, expect, it } from "vitest"

import { bookChangesOf } from "./book-change-variables"
import type { MarketEvent } from "./events"
import { columnOf, createRegistry, registryOf } from "./registry"
import { createSeconds } from "./seconds"
import {
  ALL_SETTINGS,
  inOrder,
  laterReads,
  madeUpFacts,
  madeUpMarket,
  neverCloses,
  NOON,
  pastDay,
  TICKER,
  withLargeSizes,
} from "./testing"
import { change, complete, ms, trade, valuesOf, whole } from "./testing.by-hand"

const DAY_SECONDS = 86_400
const own = bookChangesOf(ALL_SETTINGS)
const columns = own.map(columnOf)
/** A large size is measured by the usual one at the best price, so the two columns of that one are there, too, and the flag of a crossed book. */
const registry = registryOf(ALL_SETTINGS, [
  ...createRegistry(ALL_SETTINGS).variables.filter((one) =>
    ["bid_volume_v1", "ask_volume_v1", "is_book_crossed_v1"].includes(
      columnOf(one)
    )
  ),
  ...own,
])
/** A day before, all through the hour: 10 contracts at the best bid and 20 at the best ask. */
const usual = pastDay(registry, [
  whole(-DAY_SECONDS),
  ...Array.from({ length: 60 }, (_, i) =>
    change(1 + i - DAY_SECONDS, "bid", 100, 100)
  ),
])
/** What is half a second old counts: a thing of second 2 from second 3 on. */
const valuesAt = (some: readonly MarketEvent[], at: number) =>
  valuesOf(registry, some, at, usual)

describe("how often the book changes", () => {
  const some = [
    whole(0),
    change(10, "bid", 4_500, 500),
    change(12, "bid", 4_500, -1_500),
    // It comes and goes within one millisecond: two changes of the book, and the best ask is what it was.
    change(13, "ask", 4_600, 100),
    change(13, "ask", 4_600, -100),
    change(14, "ask", 4_600, 100),
    change(15, "ask", 4_600, -100),
  ]

  it("counts every change, and those of each best price apart", () => {
    expect(valuesAt(some, 16)).toMatchObject({
      ...{ book_changes_per_s_1s: 1, book_changes_per_s_5s: 5 / 5 },
      book_changes_per_s_15s: 6 / 15,
      ...{ best_bid_changes_per_s_1s: 0, best_bid_changes_per_s_5s: 1 / 5 },
      ...{ best_ask_changes_per_s_1s: 1, best_ask_changes_per_s_5s: 2 / 5 },
    })
  })

  it("does not know a span that began before the book was known", () => {
    expect(valuesAt(some, 16)).toMatchObject({
      ...{ book_changes_per_s_60s: null, best_bid_changes_per_s_60s: null },
    })
    const gap: MarketEvent = {
      ...{ type: "gap", stream: "book", tickers: null, seenTs: ms(15.2) },
    }
    expect(valuesAt([...some, gap, whole(15.3)], 17)).toMatchObject({
      ...{ book_changes_per_s_1s: 0, book_changes_per_s_5s: null },
      ...{ best_ask_changes_per_s_5s: null },
      // The book that came is no change of a price.
      seconds_since_best_price_change: null,
    })
  })

  it("counts the time since a best price moved, and not since its size did", () => {
    expect(valuesAt(some, 12).seconds_since_best_price_change).toBeNull()
    expect(valuesAt(some, 13).seconds_since_best_price_change).toBe(1)
    expect(valuesAt(some, 15).seconds_since_best_price_change).toBe(1)
    const later = [...some, change(18, "ask", 4_700, 100)]
    expect(valuesAt(later, 20).seconds_since_best_price_change).toBe(5)
  })

  it("says nothing of the best prices while the book is crossed", () => {
    const crossed = [...some, change(16, "bid", 4_700, 100)]
    expect(valuesAt(crossed, 17)).toMatchObject({
      ...{ best_bid_changes_per_s_1s: null, bid_pulled_share_1s: null },
      ...{ seconds_since_best_price_change: null, book_changes_per_s_1s: 1 },
    })
  })
})

describe("what trades at the best price of now", () => {
  const some = [
    complete,
    whole(0),
    trade(11, "no", 4_500, 300),
    change(11, "bid", 4_500, -1_000),
    trade(13, "no", 4_400, 400),
    // Another side, and it is no sale.
    trade(13, "yes", 4_400, 700),
    // One order at two prices: what it ate at this one counts.
    trade(14, "no", 4_500, 800),
    trade(14, "no", 4_400, 100),
  ]

  it("is counted at that price alone, by who ate it", () => {
    expect(valuesAt(some, 15)).toMatchObject({
      ...{ sold_at_best_bid_per_s_1s: 1, sold_at_best_bid_per_s_5s: 5 / 5 },
      ...{ bought_at_best_ask_per_s_5s: 0 },
      sold_at_best_bid_per_s_60s: null,
    })
    // When the better bid is back, what was sold there counts again.
    const back = [...some, change(14.2, "bid", 4_500, 100)]
    expect(valuesAt(back, 15).sold_at_best_bid_per_s_5s).toBe(11 / 5)
  })

  it("is unknown while nobody waits there", () => {
    const empty = [
      ...some,
      change(14.2, "ask", 4_700, -2_000),
      change(14.2, "ask", 4_800, -700),
    ]
    expect(valuesAt(empty, 15)).toMatchObject({
      ...{ bought_at_best_ask_per_s_5s: null, sold_at_best_bid_per_s_5s: 1 },
    })
  })
})

describe("the share that is pulled", () => {
  it("is what went from the best price and was not eaten", () => {
    const some = [
      ...[complete, whole(0), change(10, "bid", 4_500, -600)],
      trade(10, "no", 4_500, 200),
    ]
    expect(valuesAt(some, 11)).toMatchObject({
      ...{ bid_pulled_share_1s: 4 / 6, bid_pulled_share_5s: 4 / 6 },
      // Nothing went from the asks.
      ask_pulled_share_1s: null,
    })
    expect(valuesAt(some, 12).bid_pulled_share_1s).toBeNull()
  })

  it("is 0 when all of it was eaten, and 1 when nothing was", () => {
    const some = [
      ...[complete, whole(0), change(10, "ask", 4_700, -600)],
      ...[trade(10, "yes", 4_700, 600), change(12, "ask", 4_700, -100)],
    ]
    expect(valuesAt(some, 11).ask_pulled_share_1s).toBe(0)
    expect(valuesAt(some, 13).ask_pulled_share_1s).toBe(1)
    // The change of the last order is still on the way.
    const late = [...some, trade(14, "yes", 4_700, 900)]
    expect(valuesAt(late, 15).ask_pulled_share_1s).toBe(0)
  })
})

describe("how long an emptied price takes to fill up again", () => {
  /** An order buys all of three prices in second 10. */
  const swept = [
    ...[complete, whole(0), change(1, "ask", 4_900, 500)],
    ...[4_700, 4_800, 4_900].flatMap((price, i) => {
      const qty = [2_000, 700, 500][i] ?? 0
      return [trade(10, "yes", price, qty), change(10, "ask", price, -qty)]
    }),
  ]
  const some = [
    ...swept,
    change(13, "ask", 4_700, 1_500),
    // Another price is not that one.
    change(14, "ask", 4_800, 9_000),
    change(16.25, "ask", 4_700, 500),
    change(18, "ask", 4_700, -2_000),
  ]

  it("counts until as many wait there as before", () => {
    const open = { ask_refill_seconds: null, is_ask_refilled: 0 }
    for (const at of [11, 14, 16])
      expect(valuesAt(some, at)).toMatchObject(open)
    // It stays so, whatever comes after it.
    for (const at of [17, 20])
      expect(valuesAt(some, at)).toMatchObject({
        ...{ ask_refill_seconds: 6.25, is_ask_refilled: 1 },
        ...{ bid_refill_seconds: null, is_bid_refilled: null },
      })
  })

  it("is about the newest such order, for as long as it looks back", () => {
    expect(valuesAt(some, 610).is_ask_refilled).toBe(1)
    expect(valuesAt(some, 611).is_ask_refilled).toBeNull()
    const again = [
      ...some,
      change(19, "ask", 4_700, 100),
      ...[4_700, 4_800, 4_900].map((price) => trade(20, "yes", price, 100)),
      change(20, "ask", 4_700, -100),
    ]
    expect(valuesAt(again, 21).is_ask_refilled).toBe(0)
  })

  it("is unknown without one, and when the book of that moment was not heard", () => {
    const two = [
      ...[complete, whole(0), trade(10, "yes", 4_700, 2_000)],
      ...[change(10, "ask", 4_700, -2_000), trade(10, "yes", 4_800, 100)],
    ]
    expect(valuesAt(two, 11).is_ask_refilled).toBeNull()
    const gap: MarketEvent = {
      ...{ type: "gap", stream: "book", tickers: null, seenTs: ms(11.5) },
    }
    expect(valuesAt([...swept, gap, whole(12)], 13).is_ask_refilled).toBeNull()
  })

  it("is unknown while the book is crossed, and known again after that", () => {
    const crossed = [...some, change(19, "bid", 4_800, 100)]
    const unknown = { ask_refill_seconds: null, is_ask_refilled: null }
    expect(valuesAt(crossed, 19).is_ask_refilled).toBe(1)
    expect(valuesAt(crossed, 20)).toMatchObject({
      ...{ is_book_crossed: 1, ...unknown },
    })
    const after = [...crossed, change(20, "bid", 4_800, -100)]
    expect(valuesAt(after, 21)).toMatchObject({
      ...{ is_book_crossed: 0, ask_refill_seconds: 6.25, is_ask_refilled: 1 },
    })
  })

  it("is unknown when the book was locked just before the order, which took another price", () => {
    /** The bid comes to the best ask, which is gone already: its change arrives with the order. */
    const behind = (bidAt: number): MarketEvent[] => [
      ...[complete, whole(0)],
      ...[change(1, "ask", 4_900, 500), change(1, "ask", 5_000, 500)],
      change(bidAt, "bid", 4_700, 100),
      change(10, "ask", 4_700, -2_000),
      ...[4_800, 4_900, 5_000].flatMap((price, i) => {
        const qty = [700, 500, 500][i] ?? 0
        return [trade(10, "yes", price, qty), change(10, "ask", price, -qty)]
      }),
      change(12, "ask", 4_800, 700),
    ]
    expect(valuesAt(behind(9.999), 14)).toMatchObject({
      ...{
        is_book_crossed: 0,
        ask_refill_seconds: null,
        is_ask_refilled: null,
      },
    })
    // The stale price went in time, so the level that the order took is the one that is looked at.
    const inTime = behind(9.998).map((event) =>
      event.type === "change" && event.price === 4_700 && event.side === "ask"
        ? change(9.999, "ask", 4_700, -2_000)
        : event
    )
    expect(valuesAt(inTime, 14)).toMatchObject({
      ...{ ask_refill_seconds: 2, is_ask_refilled: 1 },
    })
  })
})

describe("a large size", () => {
  const AGES = {
    bid_came: "seconds_since_large_bid_came_10c_5x",
    bid_went: "seconds_since_large_bid_went_10c_5x",
    ask_came: "seconds_since_large_ask_came_10c_5x",
    ask_went: "seconds_since_large_ask_went_10c_5x",
  } as const
  const agesAt = (some: readonly MarketEvent[], at: number) => {
    const row = valuesAt(some, at)
    return Object.fromEntries(
      Object.entries(AGES).flatMap(([name, column]) =>
        row[column] === null ? [] : [[name, row[column]]]
      )
    )
  }

  it("is five times what usually waits at the best price of its side, in one change", () => {
    const some = [
      ...[whole(0), change(5, "bid", 4_400, 5_000)],
      ...[change(8, "bid", 4_400, -5_000), change(9, "ask", 4_800, 5_000)],
    ]
    expect(agesAt(some, 6)).toEqual({ bid_came: 1 })
    expect(agesAt(some, 10)).toEqual({ bid_came: 5, bid_went: 2 })
    expect(agesAt([...some, change(9, "ask", 4_800, 10_000)], 10)).toEqual({
      ...{ bid_came: 5, bid_went: 2, ask_came: 1 },
    })
    expect(agesAt([whole(0), change(5, "bid", 4_400, 4_999)], 6)).toEqual({})
  })

  it("counts near the best price, which it can be itself", () => {
    for (const [price, found] of [
      [4_600, { bid_came: 1 }],
      [3_500, { bid_came: 1 }],
      [3_400, {}],
    ] as const)
      expect(agesAt([whole(0), change(5, "bid", price, 5_000)], 6)).toEqual(
        found
      )
    const best = [
      ...[whole(0), change(5, "bid", 4_600, 5_000)],
      change(7, "bid", 4_600, -5_000),
    ]
    expect(agesAt(best, 8)).toEqual({ bid_came: 3, bid_went: 1 })
  })

  it("is unknown without days before, and after the time that it looks back", () => {
    const some = [whole(0), change(5, "bid", 4_400, 5_000)]
    expect(valuesOf(registry, some, 6)[AGES.bid_came]).toBeNull()
    expect(agesAt(some, 605)).toEqual({ bid_came: 600 })
    expect(agesAt(some, 606)).toEqual({})
  })
})

it("is null, all of it, while the book is not known", () => {
  const some = [
    ...[complete, whole(0), change(5, "bid", 4_400, 5_000)],
    { type: "gap", stream: "book", tickers: null, seenTs: ms(6) } as const,
    trade(7, "no", 4_500, 100),
  ]
  const row = valuesAt(some, 8)
  for (const { name } of own) expect([name, row[name]]).toEqual([name, null])
})

it("is the same for who listened all the time and who works out one second alone", () => {
  // Short, so that the old changes are forgotten on the way.
  const short = { ...ALL_SETTINGS, barReachSeconds: 20, spansSeconds: [5] }
  const again = createRegistry(short)
  const only = bookChangesOf(short).map(columnOf)
  const eventsFrom = (seed: number, from: number) => [
    madeUpFacts(from),
    ...withLargeSizes(madeUpMarket({ seed, seconds: 700, from })),
  ]
  const tallies = pastDay(again, eventsFrom(5, NOON - DAY_SECONDS * 1_000))
  const runnerFrom = (startTs?: number) =>
    createSeconds({
      ...{ registry: again, only, closeOf: neverCloses, startTs },
      tallies: (asset) => tallies.filter((one) => one.asset === asset),
    })
  const events = inOrder(eventsFrom(4, NOON))
  const always = runnerFrom()
  const known = new Set<number>()
  let next = 0
  for (const t of [30, 90, 200, 320, 450, 451, 520, 600, 650, 690].map(ms)) {
    for (; (events[next]?.seenTs ?? Infinity) <= t; next++)
      always.hear(events[next] as MarketEvent)
    always.advance(t + 1)
    const once = runnerFrom(t)
    for (const event of events.slice(0, next)) once.hear(event)
    once.advance(t + 1)
    const raw = always.latest(TICKER)?.raw
    expect(raw).toEqual(once.latest(TICKER)?.raw)
    raw?.forEach((one, i) => one !== null && known.add(i))
  }
  expect(known.size).toBe(only.length)
})

describe("no look-ahead", () => {
  const eventsOf = (seed: number, from = NOON) =>
    inOrder([
      madeUpFacts(from),
      ...withLargeSizes(madeUpMarket({ seed, seconds: 120, from })),
    ])
  const events = eventsOf(12)
  const past = eventsOf(13, NOON - DAY_SECONDS * 1_000)
  const moments = [64, 71, 80, 92, 101, 110, 119].map((at) => NOON + at * 1_000)
  const found = (ms: number) =>
    moments.flatMap((t) =>
      laterReads(
        registry,
        events,
        (some) => pastDay(some, past),
        t,
        ({ inputs }) => ({
          book: (inputs.book ?? 0) + ms / 1_000,
          trades: (inputs.trades ?? Infinity) + ms / 1_000,
        })
      )
    )

  it("reads nothing that a bot does not have yet", () => {
    expect(found(0)).toEqual([])
  })

  it("and the same test finds each of them as soon as it reads a moment too early", () => {
    const early = new Set(found(1))
    expect(columns.filter((column) => !early.has(column))).toEqual([])
  })
})
