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

  it.each([snapDown, snapUp])(
    "%o agrees with a search over every price",
    (snap) => {
      const valid = Array.from({ length: 10_001 }, (_, p) => p).filter((p) =>
        isValidPrice(p, tapered)
      )
      for (let price = 0; price <= 10_000; price += 3) {
        const wanted =
          snap === snapDown
            ? valid.filter((p) => p <= price).at(-1)
            : valid.find((p) => p >= price)
        expect(snap(price, tapered)).toBe(wanted ?? null)
      }
    }
  )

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
