import { describe, expect, it } from "vitest"

import { createRandom } from "../testing/random"
import { DOLLAR } from "../units"
import { closeProfitMonth, resolveShare } from "./profit-share"
import type { ClosedMonth, ProfitMonth, ProfitPart } from "./profit-share"

const part = (changes: Partial<ProfitPart> = {}): ProfitPart => ({
  priceId: "price-1",
  tradeProfit: 0,
  exchangeFees: 0,
  adjustments: 0,
  shareBps: 1_000,
  ...changes,
})
const close = (changes: Partial<ProfitMonth> = {}): ClosedMonth =>
  closeProfitMonth({
    highWater: 0,
    totalBefore: 0,
    parts: [],
    flatFees: 0,
    ...changes,
  })
/** One month of a single price at 10%, in dollars. */
const month = (dollars: number, before?: ClosedMonth): ClosedMonth =>
  close({
    highWater: before?.highWater ?? 0,
    totalBefore: before?.total ?? 0,
    parts: [part({ tradeProfit: dollars * DOLLAR })],
  })

describe("the profit of a month", () => {
  it("is what is left after the exchange's fees, corrections and flat fees", () => {
    const parts = [
      part({
        tradeProfit: 100 * DOLLAR,
        exchangeFees: 4 * DOLLAR,
        adjustments: -DOLLAR,
      }),
    ]
    expect(close({ parts, flatFees: 20 * DOLLAR })).toEqual({
      netProfit: 75 * DOLLAR,
      total: 75 * DOLLAR,
      billable: 75 * DOLLAR,
      feeCents: 750,
      highWater: 75 * DOLLAR,
    })
  })

  it("can be a loss because of the flat fees alone", () => {
    const parts = [part({ tradeProfit: 10 * DOLLAR })]
    expect(close({ parts, flatFees: 30 * DOLLAR })).toEqual({
      netProfit: -20 * DOLLAR,
      total: -20 * DOLLAR,
      billable: 0,
      feeCents: 0,
      highWater: 0,
    })
  })

  it("is nothing without trades", () => {
    expect(close()).toEqual({
      netProfit: 0,
      total: 0,
      billable: 0,
      feeCents: 0,
      highWater: 0,
    })
  })
})

describe("a loss", () => {
  it("lowers what a later month is billed for", () => {
    const first = month(100)
    expect(first.feeCents).toBe(1_000)
    const second = month(-50, first)
    expect(second).toMatchObject({ billable: 0, feeCents: 0 })
    expect(second.total).toBe(50 * DOLLAR)
    expect(second.highWater).toBe(100 * DOLLAR)
    const third = month(70, second)
    expect(third.billable).toBe(20 * DOLLAR)
    expect(third.feeCents).toBe(200)
    expect(third.highWater).toBe(120 * DOLLAR)
  })

  it("carries on for as many months as it takes", () => {
    let last = month(-90)
    for (let i = 0; i < 3; i++) {
      last = month(30, last)
      expect(last.feeCents).toBe(0)
    }
    expect(month(30, last).feeCents).toBe(300)
  })

  it("in one contract type leaves the bill of another alone", () => {
    const winner = month(100)
    const loser = month(-300)
    // Down $200 overall, and there is still a bill.
    expect(winner.feeCents).toBe(1_000)
    expect(loser.feeCents).toBe(0)
    // Each goes on from its own total.
    expect(month(100, winner).feeCents).toBe(1_000)
    expect(month(100, loser).feeCents).toBe(0)
  })
})

describe("several rates in one contract type", () => {
  const first = part({ tradeProfit: 30 * DOLLAR, shareBps: 2_000 })
  const second = part({
    priceId: "price-2",
    tradeProfit: 10 * DOLLAR,
    shareBps: 1_000,
  })

  it("count by the profit behind each", () => {
    // 20% of $30 and 10% of $10.
    expect(close({ parts: [first, second] }).feeCents).toBe(700)
    expect(close({ parts: [second, first] }).feeCents).toBe(700)
  })

  it("leave out the rate of a part that lost, but not its loss", () => {
    const lost = part({ tradeProfit: -20 * DOLLAR, shareBps: 5_000 })
    // $20 are left, at the 17.5% that the two winners come to.
    const closed = close({ parts: [first, second, lost] })
    expect(closed.billable).toBe(20 * DOLLAR)
    expect(closed.feeCents).toBe(350)
  })

  it("go by the profit after the exchange's fees", () => {
    const eaten = part({
      tradeProfit: 10 * DOLLAR,
      exchangeFees: 10 * DOLLAR,
      shareBps: 10_000,
    })
    expect(close({ parts: [first, eaten] }).feeCents).toBe(600)
  })

  it("are lowered by a part without a share", () => {
    const free = part({ tradeProfit: 30 * DOLLAR, shareBps: 0 })
    expect(close({ parts: [first, free] }).feeCents).toBe(600)
  })
})

describe("no share", () => {
  it.each([0, null])("is what the rate %s means", (shareBps) => {
    const parts = [part({ tradeProfit: 100 * DOLLAR, shareBps })]
    expect(close({ parts })).toMatchObject({
      billable: 100 * DOLLAR,
      feeCents: 0,
      // A share that comes later is not taken from this profit.
      highWater: 100 * DOLLAR,
    })
  })
})

describe("the fee", () => {
  it("is rounded down to the cent", () => {
    const fee = (tradeProfit: number): number =>
      close({ parts: [part({ tradeProfit })] }).feeCents
    expect(fee(99_999)).toBe(0)
    expect(fee(100_000)).toBe(1)
    // 10% of $1.2345 is 12.345 cents.
    expect(fee(1_234_500)).toBe(12)
    expect(fee(1_299_999)).toBe(12)
  })

  it("is rounded once, at the end", () => {
    // The average rate, 16.666…%, does not end. 10% of $10 and 20% of $20 are exactly $5.
    const parts = [
      part({ tradeProfit: 10 * DOLLAR, shareBps: 1_000 }),
      part({ tradeProfit: 20 * DOLLAR, shareBps: 2_000 }),
    ]
    expect(close({ parts }).feeCents).toBe(500)
    // Three times 0.4 cents is more than one cent.
    const small = part({ tradeProfit: 40_000 })
    expect(close({ parts: [small, small, small] }).feeCents).toBe(1)
  })

  it("is exact for amounts whose product no number can hold", () => {
    const parts = [
      part({ tradeProfit: 9_007_199_254_740_001, shareBps: 9_999 }),
    ]
    // 9,007,199,254,740,001 × 9,999 ÷ 100,000,000, worked out by hand.
    expect(close({ parts }).feeCents).toBe(900_629_853_481)
  })

  it("is never more than the profit it is taken from", () => {
    const random = createRandom(7)
    const between = (from: number, to: number): number =>
      Math.floor(from + random.uniform() * (to - from))
    for (let i = 0; i < 500; i++) {
      const parts = Array.from({ length: between(0, 5) }, () =>
        part({
          tradeProfit: between(-50 * DOLLAR, 100 * DOLLAR),
          exchangeFees: between(0, 5 * DOLLAR),
          adjustments: between(-DOLLAR, DOLLAR),
          shareBps: between(0, 10_001),
        })
      )
      const totalBefore = between(-100 * DOLLAR, 100 * DOLLAR)
      const highWater = Math.max(0, totalBefore) + between(0, 50 * DOLLAR)
      const flatFees = between(0, 20 * DOLLAR)
      const closed = close({ parts, totalBefore, highWater, flatFees })
      const highest = Math.max(0, ...parts.map(({ shareBps }) => shareBps ?? 0))
      expect(Number.isSafeInteger(closed.feeCents)).toBe(true)
      expect(closed.feeCents).toBeGreaterThanOrEqual(0)
      expect(closed.feeCents * 10_000).toBeLessThanOrEqual(
        (closed.billable * highest) / 10_000
      )
      expect(closed.highWater - highWater).toBe(closed.billable)
      const turned = parts.toReversed()
      expect(
        close({ parts: turned, totalBefore, highWater, flatFees })
      ).toEqual(closed)
    }
  })
})

describe("a month that makes no sense", () => {
  it.each<[string, Partial<ProfitMonth>]>([
    ["a total that is no number", { totalBefore: NaN }],
    ["half a millionth", { highWater: 0.5 }],
    ["a highest total below the last", { totalBefore: 2, highWater: 1 }],
    ["a highest total below zero", { totalBefore: -2, highWater: -1 }],
    ["flat fees below zero", { flatFees: -1 }],
    ["exchange fees below zero", { parts: [part({ exchangeFees: -1 })] }],
    ["a profit that is no number", { parts: [part({ tradeProfit: NaN })] }],
    ["a broken correction", { parts: [part({ adjustments: 0.1 })] }],
    ["a share below zero", { parts: [part({ shareBps: -1 })] }],
    ["more than all of the profit", { parts: [part({ shareBps: 10_001 })] }],
    ["a share that is not whole", { parts: [part({ shareBps: 12.5 })] }],
    [
      "more than can be added up exactly",
      {
        parts: [
          part({ tradeProfit: Number.MAX_SAFE_INTEGER }),
          part({ tradeProfit: Number.MAX_SAFE_INTEGER }),
        ],
      },
    ],
  ])("is not closed: %s", (_name, changes) => {
    expect(() => close(changes)).toThrow()
  })
})

describe("the rate that counts", () => {
  const rate = (own: number | null | undefined, type: number | null): number =>
    resolveShare(
      { shareBps: type },
      own === undefined ? null : { shareBps: own }
    )

  it("is that of the strategy when its price sets one", () => {
    expect(rate(500, 2_000)).toBe(500)
    expect(rate(0, 2_000)).toBe(0)
  })

  it("is that of the contract type otherwise, also for a customer's own rule", () => {
    expect(rate(null, 2_000)).toBe(2_000)
    expect(rate(undefined, 2_000)).toBe(2_000)
  })

  it("is none when nobody sets one", () => {
    expect(rate(null, null)).toBe(0)
    expect(rate(undefined, 0)).toBe(0)
  })
})
