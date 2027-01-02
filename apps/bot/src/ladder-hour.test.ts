/** Which hour is on, which strike a look at it is about, and what lies on it. The trader with it is in `ladder-above-98.test.ts`. */
import type { MarketSpec, MarketView, Order, Position } from "@ktrader/core"
import { CONTRACT, DOLLAR } from "@ktrader/core"
import { orderPrefix } from "@ktrader/core/plan-legs"
import { flatPosition } from "@ktrader/core/risk/account"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { orderWith, viewWith } from "@ktrader/core/sim/testing"
import { describe, expect, it } from "vitest"

import { hoursOf, lookAtHour, lyingOnHour, ordersOnHour } from "./ladder-hour"
import type { Books } from "./saved"
import {
  CLOSE,
  HOUR,
  hourAt,
  MINUTE,
  QUARTER,
  strikeAt,
  windowAt,
} from "./testing/ladder"

const NOW = QUARTER + MINUTE
const MOST_AGE = 5_000

describe("the hours that are on", () => {
  const next = hourAt(CLOSE + HOUR)
  const traded = [...hourAt(), ...next].map((spec) => ({ spec, name: "leg" }))

  it("are one entry for each event, from its last quarter on", () => {
    expect(hoursOf(LADDER_ABOVE_98, traded, QUARTER - 1)).toEqual([])
    const [hour, ...others] = hoursOf(LADDER_ABOVE_98, traded, QUARTER)
    expect(others).toEqual([])
    expect(hour).toMatchObject({ name: "leg", hour: hourAt() })
    // The next hour begins its last quarter while the old one waits for its results.
    const events = hoursOf(LADDER_ABOVE_98, traded, CLOSE + HOUR - MINUTE).map(
      ({ spec }) => spec.eventTicker
    )
    expect(events).toEqual([hourAt()[0]?.eventTicker, next[0]?.eventTicker])
  })

  it("show a contract that is open, as long as there is one", () => {
    const [first, ...others] = hourAt()
    const isPaused = { spec: { ...first, status: "paused" } as MarketSpec }
    const specs = [isPaused, ...others.map((spec) => ({ spec }))]
    expect(hoursOf(LADDER_ABOVE_98, specs, NOW)[0]?.spec.ticker).toBe(
      others[0]?.ticker
    )
    expect(hoursOf(LADDER_ABOVE_98, [isPaused], NOW)[0]?.spec.status).toBe(
      "paused"
    )
  })
})

/** What a contract shows: YES at 99¢ with these odds in percent, and how old the price is. */
type Shown = readonly [odds: number, ageMs?: number]

interface Around {
  hour?: MarketSpec[]
  listed?: MarketSpec[]
  orders?: Order[]
  maxAge?: number | null
}

/** A look at the hour. A strike that is left out has no price yet. */
function look(
  shown: Readonly<Partial<Record<number, Shown>>>,
  {
    hour = hourAt(),
    listed = [windowAt(), ...hour],
    orders = [],
    maxAge = MOST_AGE,
  }: Around = {}
) {
  const viewOf = (spec: MarketSpec): MarketView => {
    const [odds, quoteAgeMs = 0] = shown[spec.floorStrike ?? 0] ?? [
      null,
      Infinity,
    ]
    return viewWith({
      ts: NOW,
      spec,
      bid: quoteAgeMs === Infinity ? null : 9_800,
      ask: quoteAgeMs === Infinity ? null : 9_900,
      quoteAgeMs,
      model: odds === null ? null : odds / 100,
      position: flatPosition(spec.ticker),
    })
  }
  const seen = lookAtHour(LADDER_ABOVE_98, hour, listed, viewOf, orders, maxAge)
  return (
    seen && {
      strike: seen.view.spec.floorStrike,
      isBlind: seen.isBlind,
      isPartial: seen.isPartial,
      orders: seen.view.orders,
    }
  )
}

describe("a look at an hour", () => {
  const FOUR = {
    49_900: [99.6],
    50_000: [99.8],
    50_100: [50],
    50_200: [50],
  } satisfies Record<number, Shown>
  const clear = { isBlind: false, isPartial: false, orders: [] }

  it("is about the best of the two strikes below the window's and the two above", () => {
    expect(look(FOUR)).toEqual({ strike: 50_000, ...clear })
    const outside = { ...FOUR, 49_800: [99.99], 50_300: [99.99] } as const
    expect(look(outside)).toEqual({ strike: 50_000, ...clear })
  })

  it("has the orders of the whole hour, and not only those on its strike", () => {
    const orders = [orderWith({ ticker: strikeAt(49_900) })]
    expect(look(FOUR, { orders })?.orders).toEqual(orders)
    expect(look(FOUR, { orders, listed: [] })?.orders).toEqual(orders)
  })

  it.each<[string, MarketSpec[]]>([
    ["the window is not listed", hourAt()],
    ["the window has no strike yet", [windowAt(CLOSE, null), ...hourAt()]],
    ["all levels are below its strike", [windowAt(CLOSE, 51_000), ...hourAt()]],
    ["all levels are above its strike", [windowAt(CLOSE, 49_000), ...hourAt()]],
  ])("is blind when %s", (_why, listed) => {
    expect(look(FOUR, { listed })).toMatchObject({ isBlind: true })
  })

  it("leaves out strikes whose price is too old or was never told, and says so", () => {
    const { 50_000: best, ...others } = FOUR
    expect(look(others)).toEqual({ strike: 49_900, ...clear, isPartial: true })
    const late = (age: number) => ({ ...FOUR, 50_000: [best[0], age] as Shown })
    expect(look(late(MOST_AGE))).toEqual({ strike: 50_000, ...clear })
    expect(look(late(MOST_AGE + 1))).toEqual({
      strike: 49_900,
      ...clear,
      isPartial: true,
    })
    // The owner may set no limit on the age. A price that never came is missing all the same.
    expect(look(late(HOUR), { maxAge: null })).toMatchObject({
      strike: 50_000,
      isPartial: false,
    })
    expect(look(others, { maxAge: null })).toMatchObject({
      strike: 49_900,
      isPartial: true,
    })
  })

  it("goes by all of them when none has a price that is new enough", () => {
    const old = Object.fromEntries(
      Object.entries(FOUR).map(([strike, [odds]]) => [strike, [odds, HOUR]])
    ) as Partial<Record<number, Shown>>
    expect(look(old)).toEqual({ strike: 50_000, ...clear, isPartial: true })
    expect(look({})).toMatchObject({ isBlind: false, isPartial: true })
  })

  it("is about contracts that are open, and takes no other strike for one that is not", () => {
    const hour = hourAt().map((spec) =>
      spec.floorStrike === 50_000
        ? { ...spec, status: "paused" as const }
        : spec
    )
    const shown = { ...FOUR, 49_800: [99.99] as Shown }
    expect(look(shown, { hour })).toEqual({ strike: 49_900, ...clear })
    const closed = hourAt(CLOSE, { status: "closed" })
    expect(look(FOUR, { hour: closed })).toBeNull()
  })
})

const RUN = { id: "run", legs: [{ id: "hour" }, { id: "other" }] }
const THIS_HOUR = new Set(hourAt().map(({ ticker }) => ticker))
const isOfHour = (ticker: string): boolean => THIS_HOUR.has(ticker)

/** An order of a strategy, or of the run where it is null. */
const orderOf = (
  leg: string | null,
  ticker: string,
  changes: Partial<Order> = {}
): Order =>
  orderWith({
    clientId: `${orderPrefix(RUN.id, leg)}-${ticker}-1`,
    ticker,
    price: 9_900,
    qty: 10 * CONTRACT,
    ...changes,
  })
const ledgerOf = (...orders: Order[]): Books["ledger"] =>
  Object.fromEntries(
    orders.map((order) => [
      order.clientId,
      { order, until: null, booked: 0, mayHaveClosed: 0 },
    ])
  )
const held = (ticker: string, contracts: number, cost: number): Position => ({
  ...flatPosition(ticker),
  qty: contracts * CONTRACT,
  cost: cost * DOLLAR,
})

describe("the orders that a strategy sees on an hour", () => {
  const mine = orderOf("hour", strikeAt(49_900))
  const theirs = orderOf("other", strikeAt(50_000))
  const later = orderOf("hour", strikeAt(49_900, CLOSE + HOUR))
  const over = orderOf("hour", strikeAt(50_100), { status: "canceled" })
  const ledger = ledgerOf(mine, theirs, later, over)

  it("are its own on every strike of it, as long as they are open", () => {
    expect(ordersOnHour(ledger, RUN, "hour", isOfHour)).toEqual([mine])
  })

  it("are all of them for a run of one rule", () => {
    expect(ordersOnHour(ledger, { id: "run" }, null, isOfHour)).toEqual([
      mine,
      theirs,
    ])
  })
})

describe("what lies on an hour already", () => {
  const SHARED = { oneStake: true } as const
  const [low, high] = [strikeAt(49_900), strikeAt(50_200)]
  const later = strikeAt(49_900, CLOSE + HOUR)
  const key = (leg: string) => orderPrefix(RUN.id, leg)
  const empty = { ledger: {}, parts: {}, shares: {} }
  const NOTHING = { yes: null, no: null }
  const accountWith = (...positions: Position[]) =>
    ({
      positions: Object.fromEntries(positions.map((one) => [one.ticker, one])),
    }) as unknown as Books["account"]

  it("is nothing on an hour without a trade, whatever lies on the next one", () => {
    const books = { ...empty, account: accountWith(held(later, 10, 9.9)) }
    const lying = lyingOnHour(books, RUN, "hour", SHARED, isOfHour)
    expect(lying).toEqual({ held: NOTHING, own: NOTHING })
  })

  it("is what the strategy bought on all strikes together, for each side", () => {
    const books = {
      ...empty,
      account: accountWith(
        held(low, 10, 9.9),
        held(strikeAt(50_000), 5, 4.95),
        held(high, -10, 9.9)
      ),
      parts: {
        [low]: { [key("hour")]: held(low, 10, 9.9) },
        [strikeAt(50_000)]: {
          [key("hour")]: held(strikeAt(50_000), 5, 4.95),
        },
        [high]: { [key("hour")]: held(high, -10, 9.9) },
      },
    }
    const { own } = lyingOnHour(books, RUN, "hour", SHARED, isOfHour)
    expect(own).toEqual({ yes: 14.85 * DOLLAR, no: 9.9 * DOLLAR })
  })

  it("counts what others bought and have on order as the account's, and not as the strategy's own", () => {
    const books = {
      ...empty,
      account: accountWith(held(low, 10, 9.9)),
      parts: { [low]: { [key("other")]: held(low, 10, 9.9) } },
      ledger: ledgerOf(orderOf("other", high, { qty: 5 * CONTRACT })),
    }
    const { held: all, own } = lyingOnHour(books, RUN, "hour", SHARED, isOfHour)
    expect(own).toEqual(NOTHING)
    expect(all).toEqual({ yes: 14.85 * DOLLAR, no: null })
    // The order it sends takes the place of its own that is still open.
    const itsOwn = { ...books, ledger: ledgerOf(orderOf("hour", high)) }
    expect(lyingOnHour(itsOwn, RUN, "hour", SHARED, isOfHour).held).toEqual({
      yes: 9.9 * DOLLAR,
      no: null,
    })
  })

  it("counts what the strategy bought where another one holds the other side and the account is flat", () => {
    const books = {
      ...empty,
      account: accountWith(),
      parts: {
        [low]: {
          [key("hour")]: held(low, 10, 9.9),
          [key("other")]: held(low, -10, 0.1),
        },
      },
    }
    expect(lyingOnHour(books, RUN, "hour", SHARED, isOfHour)).toEqual({
      held: NOTHING,
      own: { yes: 9.9 * DOLLAR, no: null },
    })
  })

  it("counts nothing that a person did by hand, for a set and for one rule", () => {
    const sizes = { ...SHARED, ownOnly: true } as const
    const bought = held(low, 10, 9.9)
    const mine = { yes: 9.9 * DOLLAR, no: null }
    for (const [run, leg, name] of [
      [RUN, "hour", key("hour")],
      [{ id: "run" }, null, "run"],
    ] as const) {
      const own = { [low]: { [name]: bought } }
      const books = { ...empty, shares: own, parts: leg === null ? {} : own }
      for (const account of [
        // More of the same strike and another one, the other side of it, and a sale of all that the bot bought.
        accountWith(held(low, 30, 27), held(high, 10, 9.9)),
        accountWith(held(low, -5, 0.5)),
        accountWith(),
      ])
        expect(
          lyingOnHour({ ...books, account }, run, leg, sizes, isOfHour)
        ).toEqual(leg === null ? { own: mine } : { held: mine, own: mine })
    }
  })

  it("counts what a person bought by hand as bought for a run of one rule from before `ownOnly`", () => {
    const books = { ...empty, account: accountWith(held(high, 10, 9.9)) }
    const lying = lyingOnHour(books, { id: "run" }, null, {}, isOfHour)
    expect(lying).toEqual({ own: { yes: 9.9 * DOLLAR, no: null } })
  })

  it("is what the bot paid where a person's trades only changed the account's price", () => {
    for (const [qty, side] of [
      [10, "yes"],
      [-10, "no"],
    ] as const) {
      const books = {
        ...empty,
        account: accountWith(held(high, qty, 6)),
        shares: { [high]: { run: held(high, qty, 3) } },
      }
      const lying = lyingOnHour(books, { id: "run" }, null, {}, isOfHour)
      expect(lying).toEqual({ own: { ...NOTHING, [side]: 3 * DOLLAR } })
    }
  })
})
