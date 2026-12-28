import { describe, expect, it } from "vitest"

import type { PriceBand } from "./market"
import {
  isValidPrice,
  mirrorBands,
  snapDown,
  snapUp,
  tickDown,
  tickUp,
  WHOLE_CENTS,
} from "./ticks"

/** The 15-minute contracts: tenths of a cent below 10¢ and above 90¢. */
const tapered: PriceBand[] = [
  { from: 10, to: 1_000, step: 10 },
  { from: 1_000, to: 9_000, step: 100 },
  { from: 9_000, to: 9_990, step: 10 },
]
/** A list as Kalshi sends some of them: it starts at nothing and ends at one dollar. */
const endToEnd: PriceBand[] = [{ from: 0, to: 10_000, step: 100 }]

describe("ticks", () => {
  it("accepts exactly the listed prices", () => {
    expect(
      [10, 990, 1_000, 5_000, 9_010, 9_990].every((p) =>
        isValidPrice(p, tapered)
      )
    ).toBe(true)
    expect(
      [0, 5, 1_010, 5_050, 9_995, 10_000].some((p) => isValidPrice(p, tapered))
    ).toBe(false)
  })

  it("takes neither nothing nor a whole dollar, whatever the list says", () => {
    expect(isValidPrice(0, endToEnd)).toBe(false)
    expect(isValidPrice(10_000, endToEnd)).toBe(false)
    expect(isValidPrice(100, endToEnd)).toBe(true)
    expect(isValidPrice(9_900, endToEnd)).toBe(true)
    const anything: PriceBand[] = [{ from: -100, to: 10_100, step: 1 }]
    for (const price of [-100, -1, 0, 10_000, 10_001, 10_100])
      expect(isValidPrice(price, anything)).toBe(false)
    expect(isValidPrice(1, anything)).toBe(true)
    expect(isValidPrice(9_999, anything)).toBe(true)
  })

  it("takes no price that is not a whole number", () => {
    const halves: PriceBand[] = [{ from: 0.5, to: 9_999.5, step: 1 }]
    for (const price of [0.5, 5_000.5, NaN, Infinity, -Infinity])
      expect(isValidPrice(price, halves)).toBe(false)
    expect(isValidPrice(NaN, tapered)).toBe(false)
    expect(isValidPrice(5_000.5, tapered)).toBe(false)
  })

  it.each([
    ["snapDown", snapDown, tapered],
    ["snapUp", snapUp, tapered],
    ["snapDown", snapDown, endToEnd],
    ["snapUp", snapUp, endToEnd],
  ] as const)(
    "%s agrees with a search over every price",
    (_name, snap, bands) => {
      const valid = Array.from({ length: 10_001 }, (_, p) => p).filter((p) =>
        isValidPrice(p, bands)
      )
      for (let price = -3; price <= 10_005; price += 3) {
        const wanted =
          snap === snapDown
            ? valid.filter((p) => p <= price).at(-1)
            : valid.find((p) => p >= price)
        expect(snap(price, bands)).toBe(wanted ?? null)
      }
    }
  )

  it("never steps onto the ends of the scale", () => {
    expect(snapDown(10_000, endToEnd)).toBe(9_900)
    expect(snapUp(0, endToEnd)).toBe(100)
    expect(snapDown(99, endToEnd)).toBeNull()
    expect(snapUp(9_901, endToEnd)).toBeNull()
    expect(tickUp(9_900, endToEnd)).toBeNull()
    expect(tickDown(100, endToEnd)).toBeNull()
  })

  it("steps across the change of tick size", () => {
    expect(tickUp(1_000, tapered)).toBe(1_100)
    expect(tickDown(1_000, tapered)).toBe(990)
    expect(tickUp(9_990, tapered)).toBeNull()
    expect(tickDown(100, WHOLE_CENTS)).toBeNull()
  })

  it("mirrors onto the NO side", () => {
    expect(mirrorBands(tapered)).toEqual(tapered)
    expect(mirrorBands([{ from: 100, to: 3_000, step: 100 }])).toEqual([
      { from: 7_000, to: 9_900, step: 100 },
    ])
  })
})
