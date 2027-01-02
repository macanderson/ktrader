/**
 * The registry. First the proof of "no look-ahead", which takes every entry by itself. Then that an old registry can
 * be made again, the first variables counted by hand, and what the id says and the settings refuse.
 */
import { describe, expect, it } from "vitest"

import type { MarketEvent } from "./events"
import { columnOf, createRegistry, registryOf } from "./registry"
import type { Registry, Variable } from "./registry"
import { createSeconds } from "./seconds"
import {
  change,
  complete,
  ms,
  seen,
  trade,
  valuesOf,
  whole,
} from "./testing.by-hand"
import {
  columnsOf,
  laterReads,
  madeUpMarket,
  ALL_SETTINGS,
  inOrder,
  madeUpFacts,
  madeUpMinutes,
  neverCloses,
  NOON,
  pastDay,
  TEST_SETTINGS,
  TICKER,
  withLargeSizes,
} from "./testing"
import { TooFreshError } from "./view"

const DAY = 86_400_000
const registry = createRegistry(ALL_SETTINGS)
const eventsOf = (seed: number, from = NOON) =>
  inOrder([
    madeUpFacts(from),
    ...madeUpMinutes(3, from),
    ...withLargeSizes(madeUpMarket({ seed, seconds: 200, from })),
  ])
const events = eventsOf(1)
/** The two days before, at the same hour. A bar has a size from the first and a usual speed from the second. */
const [twoAgo, yesterday] = [3, 2].map((seed) =>
  eventsOf(seed, NOON - (seed - 1) * DAY)
)
function talliesOf(some: Registry) {
  const first = pastDay(some, twoAgo ?? [])
  return [...first, ...pastDay(some, yesterday ?? [], first)]
}

const honest: Variable = {
  name: "index_now",
  version: 1,
  of: "index",
  inputs: { index: 3 },
  rawUnit: "dollars",
  unit: "usual",
  meaning: "The index.",
  raw: (view) => view.index(3),
}

const LARGE = { reach: 60, side: "bid", least: 1, within: 1_000 } as const

describe("no variable reads what a bot does not have yet", () => {
  it("and every one of the registry is known at some of the moments that are tried", () => {
    const seconds = createSeconds({
      registry,
      tallies: (asset) =>
        talliesOf(registry).filter((one) => one.asset === asset),
      closeOf: neverCloses,
    })
    const seen = new Set<string>()
    for (const event of events)
      for (const { kind, raw, value } of seconds.hear(event))
        seconds.columns[kind].forEach((column, i) => {
          if (raw[i] !== null && value[i] !== null) seen.add(column)
        })
    expect(columnsOf(registry).filter((column) => !seen.has(column))).toEqual(
      []
    )
  })

  it.each([20, 61, 119, 126, 133, 150, 178, 199])("%i seconds in", (at) => {
    const t = NOON + at * 1_000
    expect(laterReads(registry, events, talliesOf, t)).toEqual([])
  })

  // Ages that are no whole seconds: as fractions, some spans from them come out a hair too long.
  it.each([2.005, 3.018, 4.01])("with an index %s seconds old", (index) => {
    const uneven = createRegistry({
      ...ALL_SETTINGS,
      ageSeconds: { ...ALL_SETTINGS.ageSeconds, book: 0.307, index },
    })
    for (const at of [100, 101, 120, 150])
      expect(laterReads(uneven, events, talliesOf, NOON + at * 1_000)).toEqual(
        []
      )
  })

  it("a variable that asks for something fresher than it states fails", () => {
    const run = (variable: Variable) => () =>
      laterReads(
        registryOf(TEST_SETTINGS, [variable]),
        events,
        () => [],
        NOON + 60_000
      )
    expect(run(honest)).not.toThrow()
    expect(run({ ...honest, raw: (view) => view.index(1) })).toThrow(
      'The variable index_now_v1 reads "index" as it stood 1 seconds before and states an age of 3.'
    )
    for (const raw of [
      (view) => view.indexPath(9, 1, 1).length,
      (view) => view.indexAge(1),
      (view) => view.indexOf("TESTI", 1),
    ] satisfies Variable["raw"][])
      expect(run({ ...honest, raw })).toThrow(TooFreshError)
    for (const raw of [
      (view) => view.top(5)?.bid?.qty ?? null,
      (view) => view.topFlow(9, 5)?.came.bid ?? null,
      (view) => view.depth(5, 100)?.bid ?? null,
      (view) => view.ladder(5)?.bid.length ?? null,
      (view) => (view.isCrossed(5) ? 1 : 0),
      (view) => (view.isBookWhole(5) ? 1 : 0),
      (view) => view.bookChangeAge(5, 60),
      (view) => view.bookChanges(9, 5),
      (view) => view.bestChanges(9, 5)?.bid ?? null,
      (view) => view.bestChangeAge(5, 60),
      (view) => view.largeChangeAges(5, LARGE).came,
      (view) => view.refill("yes", 5, 60)?.seconds ?? null,
      (view) => view.qtyAtPrice(4_700, "yes", 9, 5),
      (view) => view.orders(9, 5)?.buy.qty ?? null,
      (view) => view.lastTrades(100, 5, 60)?.seconds ?? null,
      (view) => view.orderList(9, 5)?.length ?? null,
      (view) => (view.ordersBack(5, 60).isWhole ? 1 : 0),
      (view) => view.blockQty(9, 5),
      (view) => view.qtySince(NOON, 5),
      (view) => view.facts(5)?.openTs ?? null,
      (view) => view.minute(5)?.bid ?? null,
      (view) => view.minuteQty(5, 1),
      (view) => view.minuteRange(5, NOON)?.low ?? null,
      (view) => view.now(),
      // The facts name the index of a market, so they are read, too.
      (view) => view.index(5),
    ] satisfies Variable["raw"][])
      expect(run({ ...honest, of: "market", raw })).toThrow(TooFreshError)
  })

  it("the check itself finds what is fresher than was said", () => {
    const fresh = registryOf(TEST_SETTINGS, [
      { ...honest, inputs: { index: 1 }, raw: (view) => view.index(1) },
      { ...honest, name: "index_before" },
    ])
    const said = () => ({ index: 3 })
    const t = NOON + 60_000
    expect(laterReads(fresh, events, () => [], t)).toEqual([])
    expect(laterReads(fresh, events, () => [], t, said)).toEqual([
      "index_now_v1",
    ])
  })

  it("the edge is exact: what is as old as stated counts", () => {
    const t = NOON + 60_000
    const reading = (ts: number): MarketEvent[] => [
      { type: "index", index: "TESTI", ts, value: 7, seenTs: t },
    ]
    const at = (some: MarketEvent[]) => {
      const seconds = createSeconds({
        registry: registryOf(TEST_SETTINGS, [honest]),
        tallies: () => [],
        closeOf: neverCloses,
      })
      for (const event of some) seconds.hear(event)
      seconds.advance(t + 1)
      return seconds.latest("TESTI")?.raw[0]
    }
    expect(at(reading(t - 3_000))).toBe(7)
    expect(at(reading(t - 2_999))).toBeNull()
  })
})

/**
 * A bot reads the tallies of the registry that it began with, and the nightly job makes each new day of it with the code
 * of today. So an id that a bot has must come out again. When this fails: keep the old entry beside the new one, add
 * entries without changing the order of the others, and count seconds in a new way beside the old one and not in its
 * place. Only while no bot reads a tally may another id be written here.
 */
it("makes a registry again from the columns that it had, whatever was added since", () => {
  const columns = registry.variables.map(columnOf)
  expect(createRegistry(ALL_SETTINGS, columns).id).toBe(registry.id)
  // The 116 of the first registry. Whatever was added since stands behind them.
  const first = columns.slice(0, 116)
  expect(createRegistry(TEST_SETTINGS, first).id).toMatchInlineSnapshot(
    `"ages 0.5/0.5/1; spans 1,5,15,60; big 0.95; small 0.5; past 7 days 600 s late; counts from the first change or trade to the last before the close; bars 15x1,3,10; reach 600; variables 116 f7312b0c"`
  )
  // The 248 from before those of the book's own price and depth.
  expect(
    createRegistry(ALL_SETTINGS, columns.slice(0, 248)).id
  ).toMatchInlineSnapshot(
    `"ages 0.5/0.5/1; spans 1,5,15,60; big 0.95; small 0.5; past 7 days 600 s late; counts from the first change or trade to the last before the close; bars 15x1,3,10; reach 600; index spans 30,60; leading TESTI; facts 1; minutes 2; minute spans 1,2; stock hours 964ef232; variables 248 ff23fc7b"`
  )
  // The 269 from before those of the shape of the book.
  expect(
    createRegistry(ALL_SETTINGS, columns.slice(0, 269)).id
  ).toMatchInlineSnapshot(
    `"ages 0.5/0.5/1; spans 1,5,15,60; big 0.95; small 0.5; past 7 days 600 s late; counts from the first change or trade to the last before the close; bars 15x1,3,10; reach 600; index spans 30,60; leading TESTI; facts 1; minutes 2; minute spans 1,2; stock hours 964ef232; variables 269 dec6a93a"`
  )
  // And the 298 from before those of its changes.
  expect(
    createRegistry(ALL_SETTINGS, columns.slice(0, 298)).id
  ).toMatchInlineSnapshot(
    `"ages 0.5/0.5/1; spans 1,5,15,60; big 0.95; small 0.5; past 7 days 600 s late; counts from the first change or trade to the last before the close; bars 15x1,3,10; reach 600; index spans 30,60; leading TESTI; facts 1; minutes 2; minute spans 1,2; stock hours 964ef232; variables 298 7410b303"`
  )
  const older = first.filter((column) => !column.startsWith("index_"))
  const again = createRegistry(TEST_SETTINGS, older)
  expect(again.variables.map(columnOf)).toEqual(older)
  expect(again.id).toMatchInlineSnapshot(
    `"ages 0.5/0.5/1; spans 1,5,15,60; big 0.95; small 0.5; past 7 days 600 s late; counts from the first change or trade to the last before the close; bars 15x1,3,10; reach 600; variables 108 d7043724"`
  )
})

const valuesAt = (some: readonly MarketEvent[], at: number) =>
  valuesOf(registry, some, at)

describe("the first variables, counted by hand", () => {
  it("volume and spread at the best prices", () => {
    const some = [whole(0), change(2, "bid", 4_600, 300)]
    // The change of second 2 is half a second old at 2.5, so second 3 is the first with it.
    expect(valuesAt(some, 2)).toMatchObject({
      bid_volume: 10,
      ask_volume: 20,
      spread: 200,
    })
    expect(valuesAt(some, 3)).toMatchObject({ bid_volume: 3, spread: 100 })
    const empty = [whole(0), change(2, "bid", 4_500, -1_000)]
    expect(
      valuesAt([...empty, change(2.1, "bid", 4_400, -900)], 3)
    ).toMatchObject({ bid_volume: 0, spread: null })
  })

  it("volume that comes and that is pulled, without what trades ate", () => {
    const some = [
      complete,
      whole(0),
      // Behind the best price: nobody sees it there.
      change(7, "bid", 4_300, 500),
      change(7, "bid", 4_500, 600),
      // Sellers take 4 contracts, and 7 more are taken away.
      trade(8, "no", 4_500, 400),
      change(8, "bid", 4_500, -400),
      change(8.1, "bid", 4_500, -700),
      change(8.2, "ask", 4_700, -2_000),
    ]
    expect(valuesAt(some, 10)).toMatchObject({
      bid_volume_came_per_s_5s: 6 / 5,
      bid_volume_pulled_per_s_5s: 7 / 5,
      // The next price is the best now. What waits there did not come just now.
      ask_volume_came_per_s_5s: 0,
      ask_volume_pulled_per_s_5s: 20 / 5,
      ask_volume: 7,
      // Nobody knows the book from before noon.
      bid_volume_came_per_s_15s: null,
    })
  })

  it("orders and contracts a second, buys and sells apart, and their change", () => {
    const some = [
      complete,
      whole(0),
      trade(1, "yes", 4_700, 100),
      // One order that took two prices.
      trade(7, "yes", 4_700, 200),
      trade(7, "yes", 4_800, 300),
      trade(8, "no", 4_500, 1_000),
      // Too fresh at second 10.
      trade(9.6, "no", 4_500, 5_000),
    ]
    expect(valuesAt(some, 11)).toMatchObject({
      buy_orders_per_s_5s: 1 / 5,
      buy_contracts_per_s_5s: 5 / 5,
      buy_contracts_per_s_change_5s: 5 / 5 - 1 / 5,
      sell_orders_per_s_5s: 2 / 5,
      sell_contracts_per_s_5s: 60 / 5,
    })
    expect(valuesAt(some, 10)).toMatchObject({ sell_contracts_per_s_5s: 2 })
  })

  it("the speed of the index and its change", () => {
    const some = [100, 100, 101, 102, 105].map((value, i): MarketEvent => ({
      type: "index",
      index: "TESTI",
      ts: ms(i),
      value,
      ...seen(i),
    }))
    expect(valuesAt(some, 5)).toMatchObject({
      index_move_per_s_1s: 105 / 102 - 1,
      index_move_per_s_change_1s: 105 / 102 - 1 - (102 / 101 - 1),
      index_move_per_s_5s: null,
    })
    // A reading that is missing is missing: the one before does not stand in for it.
    const holed = some.filter((_, i) => i !== 4)
    expect(valuesAt(holed, 5).index_move_per_s_1s).toBeNull()
  })

  it("large and small orders, by the sizes of the series' own past days", () => {
    // Yesterday: 100 buys of 1 to 100 contracts at 50 cents.
    const sizes = Array.from({ length: 100 }, (_, i) => ({
      ...trade(i / 10, "yes", 5_000, 100 * (i + 1)),
    })).map((event): MarketEvent =>
      event.type === "print"
        ? {
            ...event,
            print: { ...event.print, ts: event.print.ts - DAY },
            seenTs: event.seenTs - DAY,
          }
        : event
    )
    const tallies = pastDay(registry, sizes)
    const seconds = createSeconds({
      registry,
      tallies: (asset) => tallies.filter((one) => one.asset === asset),
      closeOf: neverCloses,
    })
    const today = [
      complete,
      trade(1, "yes", 5_000, 9_900),
      trade(1.1, "yes", 5_000, 100),
      trade(1.2, "yes", 5_000, 7_000),
    ]
    for (const event of today) seconds.hear(event)
    seconds.advance(ms(6) + 1)
    const row = seconds.latest(TICKER)
    const value = (name: string) =>
      row?.value[seconds.columns.market.indexOf(`${name}_v1`)]
    expect(value("buy_big_share_of_orders_5s")).toBe(1 / 3)
    expect(value("buy_big_share_of_contracts_5s")).toBe(99 / 170)
    expect(value("buy_small_share_of_orders_5s")).toBe(1 / 3)
    expect(value("sell_big_share_of_orders_5s")).toBeNull()
  })

  it("volume bars: how long, which way and how far", () => {
    // Yesterday, 60 seconds with a contract bought each second: a bar holds 15.
    const steady = (shift: number): MarketEvent[] => [
      { ...complete, seenTs: NOON + shift },
      ...Array.from({ length: 60 }, (_, i) =>
        trade(i + 0.5, "yes", 5_000, 100)
      ).map((event): MarketEvent =>
        event.type === "print"
          ? {
              ...event,
              print: { ...event.print, ts: event.print.ts + shift },
              seenTs: event.seenTs + shift,
            }
          : event
      ),
    ]
    const tallies = pastDay(registry, steady(-DAY))
    const usual = tallies[0]?.hours[12]?.["buy_contracts_per_s_1s_v1"]
    expect(usual?.sum).toBe(58)
    const seconds = createSeconds({
      registry,
      tallies: (asset) => tallies.filter((one) => one.asset === asset),
      closeOf: neverCloses,
    })
    const perBar = Math.round((58 / (usual?.seconds ?? 0)) * 15 * 100)
    for (const event of [
      complete,
      trade(1, "no", 4_000, 100_000),
      trade(3, "yes", 5_000, 50),
      trade(5, "yes", 5_200, 50),
    ])
      seconds.hear(event)
    seconds.advance(ms(7) + 1)
    const row = seconds.latest(TICKER)
    const raw = (name: string) =>
      row?.raw[seconds.columns.market.indexOf(`${name}_v1`)]
    expect(raw("volume_bars_seconds_1")).toBe(4)
    expect(raw("volume_bars_move_1")).toBe(1_200)
    expect(raw("volume_bars_lean_1")).toBe((100 - (perBar - 100)) / perBar)
  })
})

describe("the registry", () => {
  it("has an id that changes with every setting, every name and every version", () => {
    const ids = [
      registry,
      createRegistry({ ...ALL_SETTINGS, bigAbove: 0.9 }),
      createRegistry({
        ...ALL_SETTINGS,
        ageSeconds: { ...ALL_SETTINGS.ageSeconds, index: 2 },
      }),
      createRegistry({ ...ALL_SETTINGS, indexSpansSeconds: [30, 90] }),
      createRegistry({ ...ALL_SETTINGS, leadingIndexes: ["OTHERI"] }),
      createRegistry({
        ...ALL_SETTINGS,
        ageSeconds: { ...ALL_SETTINGS.ageSeconds, facts: 2 },
      }),
      createRegistry({
        ...ALL_SETTINGS,
        ageSeconds: { ...ALL_SETTINGS.ageSeconds, minutes: 3 },
      }),
      createRegistry({ ...ALL_SETTINGS, minuteSpans: [1, 3] }),
      createRegistry({
        ...ALL_SETTINGS,
        stockHours: { week: ALL_SETTINGS.stockHours?.week ?? [], days: {} },
      }),
      registryOf(ALL_SETTINGS, registry.variables.slice(1)),
      registryOf(ALL_SETTINGS, [
        ...registry.variables.slice(1),
        { ...honest, version: 2 },
      ]),
      registryOf(ALL_SETTINGS, [...registry.variables.slice(1), honest]),
    ].map(({ id }) => id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(createRegistry(ALL_SETTINGS).id).toBe(registry.id)
  })

  it("has one id for the same trading hours, in whatever order a file names them", () => {
    const { week, days } = ALL_SETTINGS.stockHours ?? { week: [], days: {} }
    const turned = Object.fromEntries(Object.entries(days).reverse())
    expect(Object.keys(turned)).not.toEqual(Object.keys(days))
    const idOf = (stockHours: typeof ALL_SETTINGS.stockHours) =>
      createRegistry({ ...ALL_SETTINGS, stockHours }).id
    expect(idOf({ days: turned, week })).toBe(registry.id)
    expect(idOf({ week, days: { ...days, "2030-01-03": [] } })).not.toBe(
      registry.id
    )
  })

  it("refuses two of one name and version, and one that does not say what it reads", () => {
    expect(() => registryOf(TEST_SETTINGS, [honest, honest])).toThrow(
      columnOf(honest)
    )
    expect(() =>
      registryOf(TEST_SETTINGS, [{ ...honest, inputs: {} }])
    ).toThrow("does not say what it reads")
  })

  it("refuses settings that leave out an age", () => {
    expect(() =>
      createRegistry({
        ...TEST_SETTINGS,
        ageSeconds: { index: 1 } as typeof TEST_SETTINGS.ageSeconds,
      })
    ).toThrow("ageSeconds needs book, trades and index")
  })
})
