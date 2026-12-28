import { describe, expect, it } from "vitest"

import type { ParentOrder } from "../flow"
import type { Print } from "../market"
import { createRandom } from "../testing/random"
import { CENT, CONTRACT, DOLLAR } from "../units"
import { createOrderGrouper } from "./parents"
import { busyTape, market, OPEN, print, shuffled } from "./testing"
import { COLD_START } from "./tiers"

const spec = market()

function ordersFrom(...batches: Print[][]): ParentOrder[] {
  const grouper = createOrderGrouper(spec)
  const latest = new Map<string, ParentOrder>()
  for (const batch of batches)
    for (const { now } of grouper.add(batch, COLD_START))
      latest.set(now.id, now)
  return [...latest.values()]
}

describe("grouping prints into orders", () => {
  it("adds up the prints of one YES order", () => {
    const [order, ...rest] = ordersFrom([
      print(OPEN + 5_000, "yes", 50, 100, { id: "a" }),
      print(OPEN + 5_000, "yes", 51, 50, { id: "b" }),
      print(OPEN + 5_000, "yes", 52, 50, { id: "c" }),
    ])
    expect(rest).toEqual([])
    expect(order).toEqual({
      id: "a",
      ticker: spec.ticker,
      ts: OPEN + 5_000,
      taker: "yes",
      qty: 200 * CONTRACT,
      avgPrice: 5_075,
      worstPrice: 52 * CENT,
      cost: 101.5 * DOLLAR,
      effective: 98.5 * DOLLAR,
      tier: "retail",
      prints: 3,
      levels: 3,
      sweep: true,
      tail: false,
      direction: 1,
      msToClose: 895_000,
    })
  })

  it("prices a NO order from the other side of the YES price", () => {
    const [order] = ordersFrom([
      print(OPEN, "no", 60, 1_000),
      print(OPEN, "no", 59, 1_000),
    ])
    expect(order).toMatchObject({
      avgPrice: 5_950,
      worstPrice: 59 * CENT,
      cost: 810 * DOLLAR,
      effective: 810 * DOLLAR,
      tier: "mid",
      levels: 2,
      sweep: false,
    })
  })

  it("reads direction in Bitcoin terms", () => {
    const direction = (kind: typeof spec.kind, taker: Print["taker"]) =>
      createOrderGrouper(market({ kind })).add(
        [print(OPEN, taker, 50, 1)],
        COLD_START
      )[0]?.now.direction
    expect(direction("updown", "yes")).toBe(1)
    expect(direction("above", "yes")).toBe(1)
    expect(direction("above", "no")).toBe(-1)
    expect(direction("range", "yes")).toBe(0)
    expect(direction("range", "no")).toBe(0)
  })

  it("keeps apart different sides and different moments", () => {
    const orders = ordersFrom([
      print(OPEN, "yes", 50, 1),
      print(OPEN, "no", 49, 1),
      print(OPEN + 1, "yes", 50, 1),
    ])
    expect(orders).toHaveLength(3)
  })

  it("does not call a near-certain bet a whale, whatever it cost", () => {
    const [order] = ordersFrom([print(OPEN, "yes", 99.9, 165_000)])
    expect(order).toMatchObject({
      cost: 164_835 * DOLLAR,
      effective: 165 * DOLLAR,
      tier: "retail",
      tail: true,
    })
  })

  it("marks both ends of the price scale, from exactly 10¢ and 90¢", () => {
    const tail = (taker: Print["taker"], cents: number) =>
      ordersFrom([print(OPEN, taker, cents, 7)])[0]?.tail
    expect(tail("yes", 90)).toBe(true)
    expect(tail("yes", 89.9)).toBe(false)
    expect(tail("yes", 10)).toBe(true)
    expect(tail("yes", 10.1)).toBe(false)
    expect(tail("no", 10)).toBe(true)
    expect(tail("no", 90)).toBe(true)
    expect(tail("no", 50)).toBe(false)
  })

  it("skips block trades, other markets and empty prints", () => {
    expect(
      ordersFrom([
        print(OPEN, "yes", 50, 1, { block: true }),
        print(OPEN, "yes", 50, 1, { ticker: "KXBTCD-26DEC2811-T49999.99" }),
        print(OPEN, "yes", 50, 0),
      ])
    ).toEqual([])
  })
})

describe("prints that arrive badly", () => {
  it("counts a repeated print once", () => {
    const grouper = createOrderGrouper(spec)
    const first = print(OPEN, "yes", 50, 10)
    expect(grouper.add([first, first], COLD_START)[0]?.now.prints).toBe(1)
    expect(grouper.add([first], COLD_START)).toEqual([])
    // The same trade can carry a time one millisecond off when it comes from another endpoint.
    expect(grouper.add([{ ...first, ts: first.ts + 1 }], COLD_START)).toEqual(
      []
    )
  })

  it("adds a late print to its order and says what the order was before", () => {
    const grouper = createOrderGrouper(spec)
    const [first] = grouper.add([print(OPEN, "yes", 50, 1_000)], COLD_START)
    grouper.add([print(OPEN + 900, "no", 50, 5)], COLD_START)
    const [grown] = grouper.add([print(OPEN, "yes", 50, 1_000)], COLD_START)
    expect(first?.before).toBeNull()
    expect(grown?.before).toBe(first?.now)
    expect(first?.now).toMatchObject({ prints: 1, tier: "mid" })
    expect(grown?.now).toMatchObject({
      id: first?.now.id,
      prints: 2,
      cost: 1_000 * DOLLAR,
      tier: "whale",
    })
  })

  it("returns the oldest order first, whatever the ids say", () => {
    const later = print(OPEN + 5, "yes", 50, 1, { id: "a" })
    const earlier = print(OPEN, "yes", 50, 1, { id: "b" })
    const orders = ordersFrom([later, earlier])
    expect(orders.map((order) => order.ts)).toEqual([OPEN, OPEN + 5])
  })

  it("gives an order the same id whichever end of the tape comes first", () => {
    const tape = busyTape(4, 2_000, 5_000)
    const ids = (orders: ParentOrder[]) => orders.map((order) => order.id)
    const oldestFirst = ordersFrom(tape)
    expect(oldestFirst.some((order) => order.prints > 1)).toBe(true)
    expect(ids(ordersFrom(tape.toReversed()))).toEqual(ids(oldestFirst))
  })

  it("gives the same orders whatever the arrival order and the batches", () => {
    const tape = busyTape(1, 3_000, 60_000)
    const random = createRandom(2)
    const mixed = shuffled([...tape, ...tape.slice(0, 500)], random)
    const batches: Print[][] = []
    while (mixed.length > 0)
      batches.push(mixed.splice(0, 1 + Math.floor(random.uniform() * 200)))
    // Which print came first decides the id and nothing else. Here an order can be split over batches.
    const comparable = (orders: ParentOrder[]) =>
      orders
        .map(({ id: _, ...order }) => order)
        .sort((a, b) => a.ts - b.ts || a.taker.localeCompare(b.taker))
    expect(comparable(ordersFrom(...batches))).toEqual(
      comparable(ordersFrom(tape))
    )
  })
})
