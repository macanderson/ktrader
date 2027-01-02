import { describe, expect, it } from "vitest"

import { Paper } from "./paper"
import type { PurseSize, Try } from "./record"
import { Bench, type Cents, ladder, lineOf } from "./testing"

const [LOW, HIGH] = ["UP-1-10", "UP-1-20"]
const NO_BID: Cents = []

const withGap = (size = 20, more = {}): Bench => {
  const bench = new Bench(lineOf(ladder([10, 20], more)))
  bench.book(HIGH, [[50, size]], [[55, 20]])
  bench.book(LOW, [[38, 20]], [[40, size]])
  return bench
}

const tryOf = (tries: readonly Try[], pace: string, purse: PurseSize): Try => {
  const one = tries.find((one) => one.pace === pace && one.purse === purse)
  if (!one) throw new Error(`no ${pace} try with $${String(purse)}`)
  return one
}

describe("a try on paper", () => {
  it("fills every leg that still stands when its order arrives", () => {
    const bench = withGap()
    bench.pass(5_000)
    expect(bench.tries).toHaveLength(4)
    const one = tryOf(bench.tries, "bot", 100)
    expect(one).toMatchObject({ end: "full", sets: 2_000, loneIfSold: 0 })
    expect(one.setsProfit).toBe(bench.opened[0]?.profit)
  })

  it("is left with one leg when the other has gone before its order came", () => {
    const bench = withGap()
    // After the first order of the fast one (100 ms) and before its second (150 ms).
    bench.now += 120
    bench.change(LOW, "ask", 40, -20)
    bench.change(HIGH, "bid", 50, -20)
    bench.change(HIGH, "bid", 45, 20)
    bench.pass(5_000)
    const fast = tryOf(bench.tries, "bot", 100)
    expect(fast.end).toBe("lone")
    expect(fast.sets).toBe(0)
    expect(fast.setsProfit).toBe(0)
    const lone = fast.legs.find((leg) => leg.lone > 0)
    // Bought at 40 and sold at 38, with a fee both times.
    expect(lone?.ticker).toBe(LOW)
    expect(fast.loneIfSold).toBe((lone?.soldFor ?? 0) - (lone?.paid ?? 0))
    expect(fast.loneIfSold).toBeLessThan(-400_000)
    // The slow one found neither leg.
    expect(tryOf(bench.tries, "slow", 100).end).toBe("none")
  })

  it("judges an order by the book as it stood when it arrived, also when the change is heard later", () => {
    const bench = withGap()
    // At 130 ms the offer goes. The order for it arrived at 100 ms.
    bench.now += 130
    bench.change(LOW, "ask", 40, -20)
    bench.pass(5_000)
    expect(tryOf(bench.tries, "bot", 100).end).toBe("full")
    expect(tryOf(bench.tries, "slow", 100).end).toBe("lone")
  })

  it("fills in part, and only what every leg got is a whole group", () => {
    const bench = withGap()
    bench.now += 120
    bench.change(HIGH, "bid", 50, -15)
    bench.pass(5_000)
    const one = tryOf(bench.tries, "bot", 100)
    expect(one).toMatchObject({ end: "part", sets: 500 })
    expect(one.legs.find(({ ticker }) => ticker === LOW)?.lone).toBe(1_500)
  })

  it("loses a lone leg whole when nobody bids for it", () => {
    const bench = new Bench(lineOf(ladder([10, 20])))
    bench.book(HIGH, [[50, 20]], [[55, 20]])
    bench.book(LOW, NO_BID, [[40, 20]])
    bench.now += 120
    bench.change(HIGH, "bid", 50, -20)
    bench.pass(5_000)
    const one = tryOf(bench.tries, "bot", 100)
    expect(one.loneIfSold).toBe(-(one.legs[0]?.paid ?? 0))
  })

  it("buys no more than its purse holds, and nothing while that is tied up", () => {
    const bench = withGap(1_000)
    bench.pass(5_000)
    const small = tryOf(bench.tries, "bot", 100)
    const large = tryOf(bench.tries, "bot", 1_000)
    const paid = (one: Try) => one.legs.reduce((sum, leg) => sum + leg.paid, 0)
    expect(paid(small)).toBeLessThanOrEqual(100_000_000)
    expect(paid(large)).toBeGreaterThan(8 * paid(small))
    // The same gap again, with the money still in the first.
    bench.change(LOW, "ask", 40, -1_000)
    bench.change(LOW, "ask", 40, 1_000)
    bench.pass(5_000)
    expect(bench.opened).toHaveLength(2)
    expect(bench.tries.filter(({ purse }) => purse === 100)).toHaveLength(2)
  })

  it("does not take an offer twice while it stands", () => {
    const bench = withGap()
    bench.pass(5_000)
    // The gap closes and opens again by the other leg. This one still stands, taken already.
    bench.change(HIGH, "bid", 50, -20)
    bench.change(HIGH, "bid", 50, 20)
    bench.pass(5_000)
    expect(bench.opened).toHaveLength(2)
    expect(bench.tries).toHaveLength(4)
  })

  it("takes an offer that is new, also at the price of one that it took before", () => {
    const bench = new Bench(lineOf(ladder([10, 20])))
    bench.book(HIGH, [[50, 20]], [[55, 20]])
    bench.book(LOW, [[38, 20]], [[40, 60]])
    const bought = () =>
      bench.tries
        .filter(({ pace, purse }) => pace === "bot" && purse === 1_000)
        .map(({ sets }) => sets)
    bench.pass(5_000)
    bench.change(HIGH, "bid", 50, -20)
    bench.change(HIGH, "bid", 50, 20)
    bench.pass(5_000)
    expect(bought()).toEqual([2_000, 2_000])
    // The same from a fresh book that no longer had it.
    bench.book(HIGH, [[35, 20]], [[55, 20]])
    bench.change(HIGH, "bid", 50, 20)
    bench.pass(5_000)
    expect(bought()).toEqual([2_000, 2_000, 2_000])
    // All 60 on the other leg are taken, and they still stand there.
    bench.change(HIGH, "bid", 50, -20)
    bench.change(HIGH, "bid", 50, 20)
    bench.pass(5_000)
    expect(bought()).toHaveLength(3)
  })

  it("still knows what it took of an offer after an order that met a paused book", () => {
    const bench = new Bench(lineOf(ladder([10, 20])))
    bench.book(HIGH, [[50, 20]], [[55, 20]])
    bench.book(LOW, [[38, 20]], [[40, 40]])
    const again = () => {
      bench.change(HIGH, "bid", 50, -20)
      bench.change(HIGH, "bid", 50, 20)
    }
    bench.pass(5_000)
    // Half of the offer at 40 is taken. The orders for the rest find the contract paused.
    again()
    bench.scanner.pause([LOW], true, bench.now)
    bench.pass(5_000)
    bench.scanner.pause([LOW], false, bench.now)
    for (let i = 0; i < 2; i++) {
      again()
      bench.pass(5_000)
    }
    const bought = bench.tries
      .filter(({ pace, purse }) => pace === "bot" && purse === 1_000)
      .map(({ legs }) => legs.find(({ ticker }) => ticker === LOW)?.filled)
    expect(bought).toEqual([2_000, 0, 2_000])
  })

  it("says what it came to once the results are known, and frees the money", () => {
    const bench = withGap(1_000)
    bench.now += 120
    bench.change(HIGH, "bid", 50, -500)
    bench.pass(5_000)
    bench.scanner.paid(LOW, 10_000)
    expect(bench.paid).toEqual([])
    bench.scanner.paid(HIGH, 0)
    const one = tryOf(bench.paid, "bot", 1_000)
    // YES on the lower level and NO on the higher both paid: two dollars for each group.
    expect(one.setsPaid).toBe(one.setsProfit + 1_000_000 * (one.sets / 100))
    const lone = one.legs.find((leg) => leg.lone > 0)
    expect(one.loneIfHeld).toBe(
      10_000 * (lone?.lone ?? 0) -
        Math.round(
          ((lone?.paid ?? 0) * (lone?.lone ?? 0)) / (lone?.filled ?? 1)
        )
    )
    expect(
      Object.values(bench.scanner.paperState().purses).every(
        ({ tied }) => Object.keys(tied).length === 0
      )
    ).toBe(true)
    expect(bench.scanner.awaited()).toEqual([])
  })

  it("frees the money of a try that the end of the program cut off", () => {
    const bench = withGap(1_000)
    const cut = bench.scanner.paperState()
    const tied = ({ purses }: typeof cut) =>
      Object.values(purses).flatMap((purse) => Object.keys(purse.tied))
    expect(tied(cut)).toHaveLength(4)
    const events = { onTry: () => undefined, onPaid: () => undefined }
    expect(tied(new Paper(events, cut).state())).toEqual([])

    // What waits for its result stays tied up.
    bench.pass(5_000)
    const whole = bench.scanner.paperState()
    expect(tied(new Paper(events, whole).state())).toEqual(tied(whole))
    expect(tied(whole)).toHaveLength(4)
  })

  it("forgets what it took of an offer once the contract has paid", () => {
    const bench = withGap()
    bench.pass(5_000)
    const taken = () =>
      Object.values(bench.scanner.paperState().purses).flatMap((purse) =>
        Object.keys(purse.taken)
      )
    expect(taken().some((key) => key.startsWith(LOW))).toBe(true)
    bench.scanner.paid(LOW, 10_000)
    expect(taken().some((key) => key.startsWith(LOW))).toBe(false)
    expect(taken().some((key) => key.startsWith(HIGH))).toBe(true)
  })

  it("tries nothing that pays in a long time or whose rules nobody checked", () => {
    const late = withGap(20, { payTs: Date.UTC(2027, 5, 1) })
    late.pass(5_000)
    expect(late.opened).toHaveLength(1)
    expect(late.tries).toEqual([])

    const guessed = new Bench(
      lineOf(ladder([10, 20]), {
        inside: { certainty: "unconfirmed", why: "Nobody read the rules yet." },
      })
    )
    guessed.book(HIGH, [[50, 20]], [[55, 20]])
    guessed.book(LOW, [[38, 20]], [[40, 20]])
    guessed.pass(5_000)
    expect(guessed.opened).toHaveLength(1)
    expect(guessed.tries).toEqual([])
  })
})
