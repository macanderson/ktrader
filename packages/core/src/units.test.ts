import { describe, expect, it } from "vitest"

import {
  cost,
  formatPriceWire,
  formatQtyWire,
  microsToDollars,
  opposite,
  parseFixed,
  parsePrice,
  parseQty,
  priceFromCents,
  qtyFromContracts,
} from "./units"

describe("units", () => {
  it("round-trips every price Kalshi can quote", () => {
    for (let price = 0; price <= 10_000; price++)
      expect(parsePrice(formatPriceWire(price))).toBe(price)
  })

  it("reads sizes, including negative changes", () => {
    expect(parseQty("136.00")).toBe(13_600)
    expect(parseQty("-54.00")).toBe(-5_400)
    expect(parseQty("0.01")).toBe(1)
    expect(formatQtyWire(parseQty("2885.77"))).toBe("2885.77")
  })

  it("never returns negative zero", () => {
    expect(Object.is(parseQty("-0.00"), 0)).toBe(true)
  })

  it("keeps cash exact", () => {
    expect(cost(priceFromCents(55), qtyFromContracts(3))).toBe(1_650_000)
    expect(microsToDollars(cost(parsePrice("0.0550"), parseQty("0.10")))).toBe(
      0.0055
    )
  })

  it("mirrors a price onto the other side", () => {
    expect(opposite(priceFromCents(60))).toBe(priceFromCents(40))
  })

  it.each(["", "abc", "1e3", ".5", "0.12345", "--1", " 1"])(
    "rejects %j",
    (bad) => {
      expect(() => parseFixed(bad, 4)).toThrow()
    }
  )

  it("accepts extra decimals only when they are zeros", () => {
    expect(parseFixed("0.420000", 4)).toBe(4_200)
  })
})
