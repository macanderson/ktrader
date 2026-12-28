import { describe, expect, it } from "vitest"

import { SIZE_TIERS } from "../flow"
import type { FlowStats, SizeTier } from "../flow"
import type { MarketSpec, Print } from "../market"
import { createRandom } from "../testing/random"
import { cost, DOLLAR, opposite } from "../units"
import { createFlowTracker } from "./stats"
import { busyTape, market, OPEN, print, shuffled } from "./testing"
import { COLD_START, countSizes, newSizeHistory } from "./tiers"

const spec = market()
const SECOND = 1_000

function tracker(batches: Print[][], markets: MarketSpec[] = [spec]) {
  const flow = createFlowTracker()
  flow.follow(markets)
  for (const batch of batches) flow.add(batch)
  return flow
}

function statsOf(prints: Print[], spanMs: number, now: number): FlowStats {
  const stats = tracker([prints]).stats(spec.ticker, spanMs, now)
  if (!stats) throw new Error("the market is followed")
  return stats
}

const flowOf = (yes = 0, no = 0, orders = 0) => ({
  yes: yes * DOLLAR,
  no: no * DOLLAR,
  orders,
})

describe("flow over a look-back", () => {
  const now = OPEN + 600 * SECOND
  const ago = (seconds: number) => now - seconds * SECOND
  const prints = [
    // $4,000 to win $4,000.
    print(ago(500), "yes", 50, 8_000),
    // $1,200 to win $800, so $800 is what counts.
    print(ago(200), "no", 40, 2_000),
    // $700 to win $300.
    print(ago(40), "no", 30, 1_000),
    print(ago(10), "yes", 25, 100),
    // $9,700 to win $300 at 97¢.
    print(ago(5), "yes", 97, 10_000),
  ]
  const tiers = (over: Partial<FlowStats["tiers"]>) => ({
    retail: flowOf(),
    mid: flowOf(),
    whale: flowOf(),
    mega: flowOf(),
    ...over,
  })

  it("adds up everything since the open", () => {
    expect(statsOf(prints, 0, now)).toEqual({
      ticker: spec.ticker,
      ts: now,
      spanMs: 0,
      tiers: tiers({
        retail: flowOf(25, 0, 1),
        mid: flowOf(0, 1_900, 2),
        whale: flowOf(4_000, 0, 1),
      }),
      imbalance: (4_025 - 1_100) / 5_125,
      sweeps: 0,
      ordersPerSecond: 5 / 600,
      tailCost: 9_700 * DOLLAR,
    })
  })

  it("leaves out what is older than the look-back", () => {
    expect(statsOf(prints, 300 * SECOND, now)).toMatchObject({
      tiers: tiers({ retail: flowOf(25, 0, 1), mid: flowOf(0, 1_900, 2) }),
      imbalance: (25 - 1_100) / 1_125,
      ordersPerSecond: 4 / 300,
    })
    expect(statsOf(prints, 60 * SECOND, now)).toMatchObject({
      tiers: tiers({ retail: flowOf(25, 0, 1), mid: flowOf(0, 700, 1) }),
      imbalance: (25 - 300) / 325,
      ordersPerSecond: 3 / 60,
    })
    expect(statsOf(prints, 15 * SECOND, now)).toMatchObject({
      tiers: tiers({ retail: flowOf(25, 0, 1) }),
      imbalance: 1,
      ordersPerSecond: 2 / 15,
    })
  })

  it("starts just after the edge of the look-back and ends exactly at now", () => {
    const edge = [
      print(ago(60), "yes", 50, 1),
      print(ago(60) + 1, "yes", 50, 1),
      print(now, "yes", 50, 1),
      print(now + 1, "yes", 50, 1),
    ]
    expect(statsOf(edge, 60 * SECOND, now).tiers.retail.orders).toBe(2)
    expect(statsOf(edge, 0, now).tiers.retail.orders).toBe(3)
  })

  it("is neutral when nothing traded", () => {
    expect(statsOf([], 60 * SECOND, now)).toMatchObject({
      tiers: tiers({}),
      imbalance: 0,
      ordersPerSecond: 0,
    })
  })

  it("counts a sweep only where three price levels mean something", () => {
    const sweep = (cents: number) =>
      [0, 1, 2].map((level) => print(ago(9), "yes", cents + level, 10))
    expect(statsOf(sweep(40), 0, now).sweeps).toBe(1)
    expect(statsOf(sweep(96), 0, now).sweeps).toBe(0)
  })

  it("does not turn the first trades after the open into a stampede", () => {
    const start = [
      print(OPEN + 50, "yes", 50, 1),
      print(OPEN + 60, "no", 50, 1),
    ]
    expect(statsOf(start, 15 * SECOND, OPEN + 100).ordersPerSecond).toBe(2)
    expect(statsOf(start, 15 * SECOND, OPEN + 5_000).ordersPerSecond).toBe(0.4)
  })
})

describe("the flow tracker", () => {
  it("loses no money between the size classes and the near-certain bets", () => {
    const tape = busyTape(3, 20_000, 900 * SECOND)
    const total = tape.reduce(
      (sum, { taker, price, qty }) =>
        sum + cost(taker === "yes" ? price : opposite(price), qty),
      0
    )
    const stats = statsOf(tape, 0, spec.closeTs)
    const inTiers = SIZE_TIERS.reduce(
      (sum, tier) => sum + stats.tiers[tier].yes + stats.tiers[tier].no,
      0
    )
    expect(stats.tailCost).toBeGreaterThan(0)
    expect(stats.tiers.whale.orders).toBeGreaterThan(0)
    expect(inTiers + stats.tailCost).toBe(total)
  })

  it("gives the same totals for late, repeated and out-of-order prints", () => {
    const tape = busyTape(4, 5_000, 300 * SECOND)
    const random = createRandom(5)
    const mixed = shuffled([...tape, ...tape.slice(1_000, 2_000)], random)
    const batches: Print[][] = []
    while (mixed.length > 0)
      batches.push(mixed.splice(0, 1 + Math.floor(random.uniform() * 300)))
    const clean = tracker([tape])
    const messy = tracker(batches)
    for (const spanMs of [15, 60, 300, 0].map((s) => s * SECOND))
      expect(messy.stats(spec.ticker, spanMs, OPEN + 250 * SECOND)).toEqual(
        clean.stats(spec.ticker, spanMs, OPEN + 250 * SECOND)
      )
  })

  it("moves an order to its new class when it grows", () => {
    const flow = tracker([[print(OPEN, "yes", 50, 1_600)]])
    const classes = (now: number) => {
      const tiers = flow.stats(spec.ticker, 0, now)?.tiers
      return SIZE_TIERS.filter((tier: SizeTier) => tiers?.[tier].orders)
    }
    // Asked while the second is still running, and after it has been added up.
    const moments = [OPEN, OPEN + 5 * SECOND]
    for (const now of moments) expect(classes(now)).toEqual(["mid"])
    const [grown] = flow.add([print(OPEN, "yes", 50, 1_600)])
    expect(grown).toMatchObject({ tier: "whale", cost: 1_600 * DOLLAR })
    for (const now of moments) expect(classes(now)).toEqual(["whale"])
    const bands = flow.sizes()[spec.seriesTicker]?.bands ?? []
    expect(bands.reduce((sum, count) => sum + count, 0)).toBe(1)
  })

  it("nets the big orders only", () => {
    const flow = tracker([
      [
        print(OPEN + 1_000, "yes", 50, 20_000),
        print(OPEN + 2_000, "no", 50, 3_000),
        print(OPEN + 3_000, "no", 50, 1_000),
        print(OPEN + 4_000, "yes", 95, 90_000),
      ],
    ])
    const now = OPEN + 11_000
    expect(flow.bigNet(spec.ticker, 60, now)).toBe(8_500 * DOLLAR)
    expect(flow.bigNet(spec.ticker, 10, now)).toBe(-1_500 * DOLLAR)
    expect(flow.bigNet(spec.ticker, 60, OPEN + 1_000)).toBe(10_000 * DOLLAR)
  })

  it("follows several markets, keeps them when the list repeats and drops the rest", () => {
    const hour = market({ ticker: "KXBTCD-26DEC2811-T49999.99", kind: "above" })
    const first = print(OPEN, "yes", 50, 10)
    const flow = tracker(
      [
        [
          first,
          print(OPEN, "no", 50, 20, { ticker: hour.ticker }),
          print(OPEN, "no", 50, 20, { ticker: "KXBTCD-26DEC2811-T1" }),
        ],
      ],
      [spec, hour]
    )
    const orders = (ticker: string) =>
      flow.stats(ticker, 0, OPEN)?.tiers.retail.orders
    expect(orders(spec.ticker)).toBe(1)
    expect(orders(hour.ticker)).toBe(1)
    expect(orders("KXBTCD-26DEC2811-T1")).toBeUndefined()
    flow.follow([{ ...spec, floorStrike: 51_000 }])
    expect(flow.add([first])).toEqual([])
    expect(orders(spec.ticker)).toBe(1)
    expect(orders(hour.ticker)).toBeUndefined()
    expect(flow.bigNet(hour.ticker, 60, OPEN)).toBe(0)
  })

  it("starts from the sizes it was given and learns new ones", () => {
    const random = createRandom(6)
    const seen = countSizes(
      newSizeHistory(),
      Array.from({ length: 20_000 }, () => ({
        ts: OPEN,
        effective: Math.round((20 * DOLLAR) / (1 - random.uniform())),
      }))
    )
    const series = spec.seriesTicker
    const flow = createFlowTracker({ [series]: seen })
    expect(flow.limits(series).mid).toBeGreaterThan(1_500 * DOLLAR)
    expect(flow.limits("KXBTCD")).toEqual(COLD_START)
    flow.follow([spec])
    expect(flow.add([print(OPEN, "yes", 50, 2_000)])[0]?.tier).toBe("retail")
    expect(flow.sizes()[series]?.bands).not.toEqual(seen.bands)
  })

  it("does not go through the whole market again for every update", () => {
    const tape = busyTape(7, 10_000, 100 * SECOND)
    const flow = tracker([])
    let from = 0
    let orders = 0
    let looks = 0
    // Four updates a second, each with every look-back.
    for (let now = OPEN + 250; now <= OPEN + 100 * SECOND; now += 250) {
      let to = from
      while ((tape[to]?.ts ?? Infinity) <= now) to += 1
      for (const order of flow.add(tape.slice(from, to))) {
        const { tail } = order
        const get = () => {
          looks += 1
          return tail
        }
        Object.defineProperty(order, "tail", { get })
        orders += 1
      }
      from = to
      for (const spanMs of [15, 60, 300, 0].map((s) => s * SECOND))
        flow.stats(spec.ticker, spanMs, now)
    }
    expect(looks).toBeGreaterThan(orders)
    // It takes about 10 looks at each order. Adding up everything each time would take over 500.
    expect(looks / orders).toBeLessThan(20)
  })
})
