import { describe, expect, it } from "vitest"

import { SIZE_TIERS } from "../flow"
import { tradeFee } from "../fees"
import { createRandom } from "../testing/random"
import { cost, DOLLAR, opposite, PRICE_ONE } from "../units"
import { tierResults } from "./results"
import { busyTape, market, OPEN, print, shuffled } from "./testing"
import { COLD_START } from "./tiers"

const spec = market()
const SECOND = 1_000

describe("what each size class did", () => {
  it("adds up money spent, fees paid and money won", () => {
    const tape = [
      // Whale: 4,000 YES at 50¢ is $2,000, and the fee is 7% of 4,000 × 0.25 = $70.
      print(OPEN + 1 * SECOND, "yes", 50, 4_000),
      // Whale: 5,000 NO at 60¢ is $3,000, and the fee is 7% of 5,000 × 0.24 = $84.
      print(OPEN + 2 * SECOND, "no", 40, 5_000),
      // Retail: 100 YES at 20¢ is $20, and the fee is 7% of 100 × 0.16 = $1.12.
      print(OPEN + 3 * SECOND, "yes", 20, 100),
    ]
    const results = tierResults(spec, "yes", tape, COLD_START)
    expect(results.map((result) => result.tier)).toEqual(SIZE_TIERS)
    const [retail, mid, whale, mega] = results
    expect(whale).toMatchObject({
      ticker: spec.ticker,
      closeTs: spec.closeTs,
      orders: 2,
      yes: 2_000 * DOLLAR,
      no: 3_000 * DOLLAR,
      profit: (4_000 - 2_000 - 70 - 3_000 - 84) * DOLLAR,
    })
    expect(retail).toMatchObject({
      orders: 1,
      yes: 20 * DOLLAR,
      profit: (100 - 20 - 1.12) * DOLLAR,
    })
    for (const empty of [mid, mega])
      expect(empty).toMatchObject({
        orders: 0,
        yes: 0,
        no: 0,
        profit: 0,
        after60s: null,
      })
    const lost = tierResults(spec, "no", tape, COLD_START)[2]
    expect(lost?.profit).toBe((5_000 - 2_000 - 70 - 3_000 - 84) * DOLLAR)
  })

  it("charges the fee on every print, as Kalshi does", () => {
    // Each print's fee is rounded up on its own: 7% of 0.01 × 0.33 × 0.67 is $0.00015477, so $0.000155.
    const tape = Array.from({ length: 3 }, () => print(OPEN, "yes", 33, 0.01))
    const [retail] = tierResults(spec, "no", tape, COLD_START)
    expect(retail).toMatchObject({ orders: 1, yes: 9_900 })
    expect(retail?.profit).toBe(-9_900 - 3 * 155)
  })

  it("agrees with a plain sum over the tape", () => {
    const tape = busyTape(8, 20_000, 900 * SECOND)
    const results = tierResults(spec, "no", tape, COLD_START)
    let profit = 0
    let spent = 0
    for (const { taker, price, qty } of tape) {
      const paid = cost(taker === "yes" ? price : opposite(price), qty)
      const won = taker === "no" ? cost(PRICE_ONE, qty) : 0
      spent += paid
      profit += won - paid - tradeFee(price, qty, spec.fees, "taker")
    }
    const sum = (pick: (result: (typeof results)[number]) => number) =>
      results.reduce((total, result) => total + pick(result), 0)
    expect(sum((result) => result.yes + result.no)).toBe(spent)
    expect(sum((result) => result.profit)).toBe(profit)
  })

  it("gives the same answer for a shuffled tape with repeats", () => {
    const tape = busyTape(9, 5_000, 900 * SECOND)
    const messy = shuffled([...tape, ...tape.slice(0, 700)], createRandom(10))
    expect(tierResults(spec, "yes", messy, COLD_START)).toEqual(
      tierResults(spec, "yes", tape, COLD_START)
    )
  })
})

describe("the price a minute later", () => {
  const after60s = (...tape: Parameters<typeof print>[]) =>
    tierResults(
      spec,
      "yes",
      tape.map((args) => print(...args)),
      COLD_START
    )

  it("compares the price paid with the last trade within the next minute", () => {
    const [retail] = after60s(
      [OPEN, "yes", 50, 100],
      [OPEN + 30 * SECOND, "yes", 48, 0.01],
      [OPEN + 60 * SECOND, "yes", 57, 0.01],
      [OPEN + 61 * SECOND, "yes", 80, 0.01]
    )
    // The large order gained 7¢. The three tiny ones hardly count.
    expect(retail?.after60s).toBeCloseTo(700, 0)
  })

  it("turns a fall into a gain for buyers of NO", () => {
    const [retail] = after60s(
      [OPEN, "no", 50, 100],
      [OPEN + 59 * SECOND, "no", 44, 0.01]
    )
    expect(retail?.after60s).toBeCloseTo(600, 0)
  })

  it("weighs orders by effective size", () => {
    const [, mid, whale] = after60s(
      // $400 up 10¢ and $800 down 2¢.
      [OPEN, "yes", 40, 1_000],
      [OPEN + 1, "yes", 52, 2_000 / 1.2],
      // A whale that nobody traded after within a minute.
      [OPEN + 60 * SECOND, "yes", 50, 0.01],
      [OPEN + 600 * SECOND, "yes", 50, 4_000],
      [OPEN + 661 * SECOND, "yes", 50, 0.01]
    )
    expect(mid?.after60s).toBeCloseTo((400 * 1_000 - 800 * 200) / 1_200, 0)
    expect(whale?.orders).toBe(1)
    expect(whale?.after60s).toBeNull()
  })

  it("leaves out the final minute, which has no minute after it", () => {
    const [, mid] = after60s(
      [spec.closeTs - 60 * SECOND + 1, "yes", 50, 1_000],
      [spec.closeTs - SECOND, "yes", 90, 1]
    )
    expect(mid).toMatchObject({ orders: 1, after60s: null })
    const [, kept] = after60s(
      [spec.closeTs - 60 * SECOND, "yes", 50, 1_000],
      [spec.closeTs - SECOND, "yes", 90, 1]
    )
    expect(kept?.after60s).toBe(4_000)
  })
})
