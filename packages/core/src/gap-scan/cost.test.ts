import { describe, expect, it } from "vitest"

import { tradeFee } from "../fees"
import { bestSize, trade } from "./cost"
import { FEES, NO_FEES, offers } from "./testing"

describe("the best size of a group", () => {
  it("stops where the next level costs more than it pays", () => {
    const legs = [
      {
        offers: offers([
          [40, 10],
          [45, 10],
          [60, 50],
        ]),
        fees: NO_FEES,
      },
      { offers: offers([[50, 100]]), fees: NO_FEES },
    ]
    // 10 at 90 cents and 10 at 95 leave $1.50. The next ten would cost $1.10 each.
    expect(bestSize(legs, 1)).toEqual({
      qty: 2_000,
      cost: 18_500_000,
      fees: 0,
      profit: 1_500_000,
      limits: [4_500, 5_000],
    })
  })

  it("is held back by the leg with the least on offer", () => {
    const legs = [
      { offers: offers([[40, 3]]), fees: NO_FEES },
      { offers: offers([[50, 100]]), fees: NO_FEES },
    ]
    expect(bestSize(legs, 1)?.qty).toBe(300)
  })

  it("takes the exact fee of every leg off, rounded as Kalshi does", () => {
    const legs = [
      { offers: offers([[40, 10]]), fees: FEES },
      { offers: offers([[50, 10]]), fees: FEES },
    ]
    const fees =
      tradeFee(4_000, 1_000, FEES, "taker") +
      tradeFee(5_000, 1_000, FEES, "taker")
    const found = bestSize(legs, 1)
    expect(found?.fees).toBe(fees)
    expect(found?.profit).toBe(10_000_000 - 9_000_000 - fees)
  })

  it("finds nothing when the fees take it all", () => {
    const legs = [
      { offers: offers([[48, 10]]), fees: FEES },
      { offers: offers([[49, 10]]), fees: FEES },
    ]
    expect(bestSize(legs, 1)).toBeNull()
    expect(
      bestSize(
        legs.map((leg) => ({ ...leg, fees: NO_FEES })),
        1
      )
    ).not.toBeNull()
  })

  it("counts the fees of the series, also where they are higher", () => {
    const legs = [40, 56].map((cents) => ({
      offers: offers([[cents, 10]]),
      fees: FEES,
    }))
    expect(bestSize(legs, 1)?.qty).toBe(1_000)
    expect(
      bestSize(
        legs.map((leg) => ({ ...leg, fees: { ...FEES, multiplier: 2 } })),
        1
      )
    ).toBeNull()
  })

  it("buys whole contracts, and none for less than one", () => {
    const less = [
      { offers: offers([[40, 0.5]]), fees: NO_FEES },
      { offers: offers([[50, 10]]), fees: NO_FEES },
    ]
    expect(bestSize(less, 1)).toBeNull()
  })

  it("never spends more than there is", () => {
    const legs = [
      { offers: offers([[40, 1_000]]), fees: FEES },
      { offers: offers([[50, 1_000]]), fees: FEES },
    ]
    const found = bestSize(legs, 1, 100_000_000)
    expect(found?.cost).toBeLessThanOrEqual(100_000_000)
    // One contract more would not have fitted.
    expect(
      found && found.cost + found.cost / (found.qty / 100)
    ).toBeGreaterThan(100_000_000)
    expect(bestSize(legs, 1, 500_000)).toBeNull()
  })
})

describe("a trade", () => {
  it("goes no further than its limit, whichever way", () => {
    const levels = offers([
      [40, 1],
      [45, 1],
    ])
    expect(trade(levels, 200, NO_FEES, "buy", 4_200).qty).toBe(100)
    const bids = offers([
      [45, 1],
      [40, 1],
    ])
    expect(trade(bids, 200, NO_FEES, "sell", 4_200).qty).toBe(100)
    expect(trade(bids, 200, NO_FEES, "sell").cash).toBe(850_000)
  })

  it("takes the fee off what a sale brings in", () => {
    const fee = tradeFee(5_000, 100, FEES, "taker")
    expect(trade(offers([[50, 1]]), 100, FEES, "sell")).toEqual({
      qty: 100,
      cash: 500_000 - fee,
      fees: fee,
      last: 5_000,
    })
  })
})
