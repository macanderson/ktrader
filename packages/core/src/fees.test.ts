import { describe, expect, it } from "vitest"

import { cashChange, feePerContract, tradeFee } from "./fees"
import type { FeeSchedule } from "./market"
import {
  MOST_QTY,
  parsePrice,
  parseQty,
  priceFromCents,
  qtyFromContracts,
} from "./units"

const plain: FeeSchedule = { kind: "quadratic", multiplier: 1 }
const withMaker: FeeSchedule = {
  kind: "quadratic_with_maker_fees",
  multiplier: 1,
}
const parlay: FeeSchedule = {
  kind: "quadratic_with_combo_maker_fees",
  multiplier: 1,
}

describe("tradeFee", () => {
  it("matches Kalshi's worked example: one contract at 5.5¢", () => {
    const fee = tradeFee(parsePrice("0.0550"), parseQty("1.00"), plain, "taker")
    expect(fee).toBe(3_639)
    expect(cashChange(parsePrice("0.0550"), parseQty("1.00"), fee, -1)).toBe(
      -58_700
    )
  })

  it("matches the help centre example: 50 contracts at 88¢ cost 37¢ in fees", () => {
    expect(
      tradeFee(priceFromCents(88), qtyFromContracts(50), plain, "taker")
    ).toBe(369_600)
  })

  it.each([
    ["1", 693],
    ["25", 13_125],
    ["50", 17_500],
    ["75", 13_125],
    ["99", 693],
  ])("charges the published amount at %s¢", (cents, micros) => {
    expect(
      tradeFee(
        priceFromCents(Number(cents)),
        qtyFromContracts(1),
        plain,
        "taker"
      )
    ).toBe(micros)
  })

  it("rounds up, also for sub-cent prices and parts of a contract", () => {
    expect(
      tradeFee(parsePrice("0.0010"), qtyFromContracts(100), plain, "taker")
    ).toBe(6_993)
    expect(
      tradeFee(parsePrice("0.8500"), parseQty("14.05"), plain, "taker")
    ).toBe(125_397)
    expect(
      tradeFee(parsePrice("0.5000"), parseQty("0.01"), plain, "taker")
    ).toBe(175)
  })

  it("moves the balance in steps of a hundredth of a cent, however small the trade", () => {
    const price = priceFromCents(72)
    const change = (qty: number, direction: 1 | -1): [number, number] => {
      const fee = tradeFee(price, qty, plain, "taker")
      return [fee, cashChange(price, qty, fee, direction)]
    }
    // 0.16 contracts: $0.1152 and a fee of $0.00225792, which is rounded up to a millionth.
    expect(change(16, -1)).toEqual([2_258, -117_500])
    expect(change(16, 1)).toEqual([2_258, 112_900])
    // The smallest order there is: $0.0072 and a fee of $0.00014112.
    expect(change(1, -1)).toEqual([142, -7_400])
    expect(change(1, 1)).toEqual([142, 7_000])
  })

  it("charges waiting orders nothing, a quarter or half, depending on the series", () => {
    const [price, qty] = [priceFromCents(50), qtyFromContracts(100)]
    expect(tradeFee(price, qty, plain, "maker")).toBe(0)
    expect(tradeFee(price, qty, withMaker, "maker")).toBe(437_500)
    expect(tradeFee(price, qty, parlay, "maker")).toBe(875_000)
    expect(
      tradeFee(price, qty, { kind: "quadratic", multiplier: 0.5 }, "taker")
    ).toBe(875_000)
  })

  it("agrees with exact integer arithmetic for every price and many sizes", () => {
    for (let price = 1; price < 10_000; price += 7) {
      for (const qty of [1, 37, 100, 1_405, 99_999, 1_000_000]) {
        const top = 7n * BigInt(qty) * BigInt(price) * BigInt(10_000 - price)
        const exact = Number((top + 999_999n) / 1_000_000n)
        expect(tradeFee(price, qty, plain, "taker")).toBe(exact)
      }
    }
  })
})

describe("tradeFee of a very large order", () => {
  /** The fee as whole-number arithmetic gives it. `quarters` is the share of the full fee, in quarters. */
  const exactly = (price: number, qty: number, quarters = 4): number => {
    const top =
      7n *
      BigInt(quarters) *
      BigInt(qty) *
      BigInt(price) *
      BigInt(10_000 - price)
    return Number((top + 3_999_999n) / 4_000_000n)
  }
  /** Around a million contracts, around a billion, and the most there can be. */
  const sizes = [
    51_471_000,
    51_471_001,
    99_999_999,
    100_000_001,
    123_456_789_012,
    MOST_QTY,
  ]

  it("is exact for every price, up to the most contracts that can be counted", () => {
    for (const qty of sizes)
      for (let price = 1; price < 10_000; price += 7)
        expect(tradeFee(price, qty, plain, "taker")).toBe(exactly(price, qty))
  })

  it("refuses more than can be counted, and what is no number", () => {
    for (const qty of [MOST_QTY + 1, Infinity, NaN])
      expect(() => tradeFee(5_000, qty, plain, "taker")).toThrow(
        "order too large to price exactly"
      )
  })

  it("is exact for a share of the fee too", () => {
    for (const qty of sizes)
      for (const price of [1, 10, 333, 5_000, 5_001, 9_990, 9_999]) {
        expect(tradeFee(price, qty, withMaker, "maker")).toBe(
          exactly(price, qty, 1)
        )
        expect(tradeFee(price, qty, parlay, "maker")).toBe(
          exactly(price, qty, 2)
        )
      }
  })
})

describe("feePerContract", () => {
  it("is the unrounded fee in price units", () => {
    expect(feePerContract(priceFromCents(50), plain, "taker")).toBeCloseTo(
      175,
      10
    )
    expect(feePerContract(priceFromCents(50), plain, "maker")).toBe(0)
  })
})

describe("cashChange", () => {
  it("rounds against the account, in steps of a hundredth of a cent", () => {
    expect(cashChange(priceFromCents(50), parseQty("0.01"), 175, -1)).toBe(
      -5_200
    )
    expect(cashChange(priceFromCents(50), qtyFromContracts(1), 17_500, 1)).toBe(
      482_500
    )
  })
})
