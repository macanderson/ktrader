import { expect, it } from "vitest"

import { FINE_TAILS } from "../ticks"
import type { MarketEvent, MarketFacts, MinuteBar } from "./events"
import { columnOf, createRegistry } from "./registry"
import { checkSettings } from "./settings"
import {
  ALL_SETTINGS,
  madeUpFacts,
  madeUpMinutes,
  MORE_SETTINGS,
  NOON,
} from "./testing"
import { valuesOf } from "./testing.by-hand"

/** A bar is two seconds old when it can be read, and it arrives half a second after its minute. */
const registry = createRegistry(ALL_SETTINGS)
const open: Partial<MarketFacts> = {
  openTs: NOON,
  closeTs: NOON + 900_000,
}
const at = (
  second: number,
  own?: (minute: number) => Partial<MinuteBar>,
  facts: Partial<MarketFacts> = {}
) =>
  valuesOf(
    registry,
    [madeUpFacts(NOON, { ...open, ...facts }), ...madeUpMinutes(3, NOON, own)],
    second
  )

it("reads the prices at the end of the newest whole minute", () => {
  expect(at(61).minute_bid).toBeNull()
  expect(at(62)).toMatchObject({
    ...{ minute_bid: 4_500, minute_ask: 4_700, minute_middle: 4_600 },
    ...{ minute_spread: 200, minute_spread_share: 200 / 4_600 },
    ...{ minute_from_half: 400, minute_last_price: 4_600 },
    minute_log_odds: Math.log(0.46 / 0.54),
    open_interest: 50,
  })
  expect(at(121).minute_bid).toBe(4_500)
  expect(at(122).minute_bid).toBe(4_600)
  // A minute later a new bar should be there. An old one does not stand in for it.
  expect(at(241).minute_bid).toBe(4_700)
  expect(at(242).minute_bid).toBeNull()
})

it("knows no middle while a side is empty", () => {
  expect(at(62, () => ({ bid: null }))).toMatchObject({
    ...{ minute_bid: null, minute_ask: 4_700, minute_middle: null },
    ...{ minute_spread: null, minute_log_odds: null, price_step: null },
    ...{ taker_fee_yes: expect.any(Number) as number, taker_fee_no: null },
  })
})

it("looks back over whole minutes, and not across one that is missing", () => {
  expect(at(182)).toMatchObject({
    minute_move_1m: 150,
    minute_move_2m: 300,
    minute_contracts_1m: 30,
    minute_contracts_2m: 50,
    open_interest_change_2m: 100,
  })
  expect(at(122)).toMatchObject({
    minute_contracts_2m: 30,
    minute_move_2m: null,
  })
  const holed = madeUpMinutes(3).filter((_, i) => i !== 1)
  const facts = madeUpFacts(NOON, open)
  expect(valuesOf(registry, [facts, ...holed], 182)).toMatchObject({
    minute_move_1m: null,
    minute_move_2m: 300,
    minute_contracts_2m: null,
    high_so_far: null,
  })
})

it("knows how far the trades went since the open", () => {
  const own = (minute: number): Partial<MinuteBar> => ({
    price:
      minute === 2
        ? null
        : {
            high: 6_000 - 500 * minute,
            low: 4_500 - 100 * minute,
            close: 5_000,
          },
  })
  expect(at(122, own)).toMatchObject({
    ...{ high_so_far: 5_500, low_so_far: 4_400, range_so_far: 1_100 },
  })
  expect(at(182, own)).toMatchObject({
    ...{ high_so_far: 5_500, low_so_far: 4_200, range_so_far: 1_300 },
  })
  // What was before the open is not of this contract's time.
  const later = { openTs: NOON + 120_000 }
  expect(at(182, own, later).high_so_far).toBe(4_500)
  expect(at(122, own, later).high_so_far).toBeNull()
  expect(at(182, () => ({ price: null })).high_so_far).toBeNull()
})

it("counts the steps between the prices, and what an order costs there", () => {
  const near = (bid: number, ask: number) =>
    at(62, () => ({ bid, ask }), { bands: FINE_TAILS })
  expect(near(4_500, 4_700)).toMatchObject({
    price_step: 100,
    minute_spread_steps: 2,
  })
  expect(near(250, 280)).toMatchObject({
    price_step: 10,
    minute_spread_steps: 3,
  })
  // From tenths of a cent into whole cents: 9.8, 9.9, 10, 11.
  expect(near(970, 1_100)).toMatchObject({
    minute_spread_steps: 4,
  })
  const fees = { kind: "quadratic_with_maker_fees", multiplier: 1 } as const
  const own = () => ({ bid: 4_000, ask: 5_000 })
  const values = at(62, own, { fees })
  expect(values.taker_fee_yes).toBeCloseTo(175, 9)
  expect(values.taker_fee_no).toBeCloseTo(168, 9)
  expect(values.maker_fee_yes).toBeCloseTo(42, 9)
  expect(values.maker_fee_no).toBeCloseTo(43.75, 9)
  expect(
    at(62, own, { fees: { kind: "flat", multiplier: 1 } }).taker_fee_yes
  ).toBeNull()
})

it("makes none of them without the age of a bar, and fewer without the facts", () => {
  const names = (one: typeof ALL_SETTINGS) =>
    createRegistry(one).variables.map(columnOf)
  const { minutes, ...others } = ALL_SETTINGS.ageSeconds
  expect(names({ ...ALL_SETTINGS, ageSeconds: others })).not.toContain(
    "minute_bid_v1"
  )
  const alone = names({
    ...MORE_SETTINGS,
    ageSeconds: { ...MORE_SETTINGS.ageSeconds, minutes },
  })
  expect(alone).toContain("minute_bid_v1")
  expect(alone).not.toContain("price_step_v1")
  expect(alone).not.toContain("high_so_far_v1")
})

it("a second bar of a minute changes nothing", () => {
  const again = madeUpMinutes(1, NOON, () => ({ bid: 100 })).map(
    (event): MarketEvent => ({ ...event, seenTs: NOON + 70_000 })
  )
  expect(
    valuesOf(registry, [...madeUpMinutes(1), ...again], 80).minute_bid
  ).toBe(4_500)
})

it("refuses lookbacks that are no whole minutes or do not rise", () => {
  for (const minuteSpans of [[0], [1.5], [5, 1], [5, 5]])
    expect(() => checkSettings({ ...ALL_SETTINGS, minuteSpans })).toThrow(
      "minuteSpans"
    )
})
