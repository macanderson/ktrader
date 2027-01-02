import { describe, expect, it } from "vitest"

import { above, between } from "./payout"
import {
  Bench,
  contract,
  COUNTED,
  ladder,
  lineOf,
  places,
  room,
  START,
} from "./testing"

const two = () => new Bench(lineOf(ladder([10, 20])))
const [LOW, HIGH] = ["UP-1-10", "UP-1-20"]

/** YES on the lower level for 40 cents, NO on the higher for 50: 90 cents for a dollar. */
const withGap = (): Bench => {
  const bench = two()
  bench.book(HIGH, [[50, 20]], [[55, 20]])
  bench.book(LOW, [[38, 20]], [[40, 30]])
  return bench
}

describe("the scanner", () => {
  it("finds a gap that is there", () => {
    const { opened } = withGap()
    expect(opened).toHaveLength(1)
    expect(opened[0]).toMatchObject({
      relation: "order",
      certainty: "sure",
      floor: 1,
      qty: 2_000,
      legs: [
        { ticker: LOW, side: "yes", price: 4_000, offered: 3_000 },
        { ticker: HIGH, side: "no", price: 5_000, offered: 2_000 },
      ],
    })
    expect(opened[0]?.profit).toBe(2_000_000 - (opened[0]?.fees ?? 0))
  })

  it("finds none where the fees take it all", () => {
    const bench = two()
    bench.book(HIGH, [[51, 20]], [[55, 20]])
    bench.book(LOW, [[38, 20]], [[48, 30]])
    // 97 cents before fees, more than a dollar after.
    expect(bench.opened).toEqual([])
  })

  it("finds none between two levels in the right order", () => {
    const bench = two()
    bench.book(LOW, [[50, 20]], [[55, 20]])
    bench.book(HIGH, [[38, 20]], [[40, 30]])
    expect(bench.opened).toEqual([])
  })

  it("ignores and counts a gap while Kalshi is not heard", () => {
    const bench = two()
    bench.book(HIGH, [[50, 20]], [[55, 20]])
    bench.pass(1_500, false)
    bench.book(LOW, [[38, 20]], [[40, 30]])
    bench.book(LOW, [[38, 20]], [[40, 30]])
    expect(bench.opened).toEqual([])
    expect(bench.ignored).toEqual(["stale"])
  })

  it("writes down how old each leg is", () => {
    const bench = two()
    bench.book(HIGH, [[50, 20]], [[55, 20]])
    bench.pass(5_000)
    bench.book(LOW, [[38, 20]], [[40, 30]])
    expect(bench.opened[0]?.legs.map(({ ageMs }) => ageMs)).toEqual([0, 5_000])
  })

  it("ignores and counts crossed books and paused contracts", () => {
    const crossed = two()
    crossed.book(HIGH, [[50, 20]], [[45, 20]])
    crossed.book(LOW, [[38, 20]], [[40, 30]])
    expect(crossed.opened).toEqual([])
    expect(crossed.ignored).toContain("crossed")

    const paused = two()
    paused.scanner.pause([HIGH], true, paused.now)
    paused.book(HIGH, [[50, 20]], [[55, 20]])
    paused.book(LOW, [[38, 20]], [[40, 30]])
    expect(paused.opened).toEqual([])
    expect(paused.ignored).toEqual(["paused"])
  })

  it("has no gap in less than one contract", () => {
    const bench = two()
    bench.book(HIGH, [[50, 0.5]], [[55, 20]])
    bench.book(LOW, [[38, 20]], [[40, 30]])
    expect(bench.opened).toEqual([])
  })

  it("says when a gap ended, which leg ended it and how", () => {
    const bench = withGap()
    bench.pass(700)
    bench.change(LOW, "ask", 40, -30)
    expect(bench.closed).toHaveLength(1)
    expect(bench.closed[0]).toMatchObject({
      closedTs: START + 700,
      ending: { why: "offer_gone", ticker: LOW },
    })
  })

  it("keeps one gap while it grows and remembers the most it could make", () => {
    const bench = two()
    bench.book(HIGH, [[50, 20]], [[65, 20]])
    bench.book(LOW, [[38, 20]], [[40, 30]])
    bench.change(HIGH, "bid", 60, 20)
    expect(bench.opened).toHaveLength(1)
    bench.change(HIGH, "bid", 60, -20)
    bench.scanner.stop(bench.now)
    expect(bench.closed[0]?.ending?.why).toBe("stopped")
    expect(bench.closed[0]?.bestProfit).toBeGreaterThan(
      bench.closed[0]?.profit ?? 0
    )
  })

  it("ends a gap when nothing is heard, when trading stops and when the contract closes", () => {
    const silent = withGap()
    silent.pass(2_000, false)
    expect(silent.closed[0]?.ending?.why).toBe("stale")

    const paused = withGap()
    paused.scanner.pause([HIGH], true, paused.now)
    expect(paused.closed[0]?.ending).toEqual({ why: "paused", ticker: HIGH })

    const over = withGap()
    over.now += 3_600_000
    over.scanner.proven(over.now)
    over.scanner.tick(over.now)
    expect(over.closed[0]?.ending?.why).toBe("closed")
  })

  it("checks a gap against fresh copies of its books", () => {
    const right = withGap()
    expect(right.doubted).toEqual([[LOW, HIGH]])
    right.book(HIGH, [[50, 20]], [[55, 20]])
    right.book(LOW, [[38, 20]], [[40, 30]])
    right.scanner.stop(right.now)
    expect(right.closed[0]?.isConfirmed).toBe(true)

    const wrong = withGap()
    wrong.book(LOW, [[38, 20]], [[60, 30]])
    expect(wrong.closed[0]).toMatchObject({
      isConfirmed: false,
      ending: { why: "book_wrong", ticker: LOW },
    })
    expect(wrong.ignored).toEqual(["book_wrong"])
  })

  it("drops a book that does not add up", () => {
    const bench = withGap()
    expect(bench.change(LOW, "ask", 40, -31)).toBe(false)
    expect(bench.closed[0]?.ending?.why).toBe("book_wrong")
    expect(bench.scanner.bookCount).toBe(1)
  })
})

describe("the relations", () => {
  it("sees the same level in two series, and how sure that is", () => {
    const why = "They are settled at two different moments."
    const line = lineOf(
      [contract("DAY-1-10", above(10)), contract("WEEK-1-10", above(10))],
      { across: { certainty: "nearly_sure", why } }
    )
    const bench = new Bench(line)
    bench.book("DAY-1-10", [[38, 20]], [[40, 30]])
    bench.book("WEEK-1-10", [[50, 20]], [[55, 20]])
    expect(bench.opened).toMatchObject([
      { relation: "same_level", certainty: "nearly_sure", why },
    ])
  })

  it("has no pair at the strike where a tie loses both", () => {
    const line = lineOf(
      [
        contract("A-1-10", above(10)),
        contract("B-1-10", { from: { at: 10, isAfter: false }, to: null }),
      ],
      { step: null }
    )
    const bench = new Bench(line)
    // YES above 10 and NO at least 10: both lose at exactly 10.
    bench.book("A-1-10", [[38, 20]], [[40, 30]])
    bench.book("B-1-10", [[50, 20]], [[55, 20]])
    expect(bench.opened).toEqual([])
  })

  it("sees a range against its two levels, both ways round", () => {
    const contracts = [
      contract("UP-1-9.99", above(9.99)),
      contract("UP-1-19.99", above(19.99)),
      contract("IN-1-10", between(10, 19.99)),
    ]
    const dear = new Bench(lineOf(contracts))
    dear.book("UP-1-9.99", [[68, 20]], [[70, 20]])
    dear.book("UP-1-19.99", [[40, 20]], [[42, 20]])
    expect(dear.opened).toEqual([])
    // The range is worth about 30 cents and somebody pays 40 for it.
    dear.book("IN-1-10", [[40, 20]], [[45, 20]])
    expect(dear.opened).toMatchObject([{ relation: "range", floor: 2 }])

    const cheap = new Bench(lineOf(contracts))
    cheap.book("UP-1-9.99", [[68, 20]], [[70, 20]])
    cheap.book("UP-1-19.99", [[40, 20]], [[42, 20]])
    cheap.book("IN-1-10", [[10, 20]], [[15, 20]])
    expect(cheap.opened).toMatchObject([{ relation: "range", floor: 1 }])
  })

  it("buys NO on those outcomes of an event that are bid too high", () => {
    const bench = new Bench(
      lineOf(places(["a", "b", "c", "d"]), {
        noData: "another_number",
        step: null,
      })
    )
    bench.book("WIN-1-a", [[50, 20]], [[55, 20]])
    bench.book("WIN-1-b", [[40, 20]], [[45, 20]])
    // Nobody bids for c, and d is not known at all.
    bench.book("WIN-1-c", [], [[20, 20]])
    expect(bench.opened).toEqual([])
    bench.book("WIN-1-d", [[20, 20]], [[25, 20]])
    expect(bench.opened).toMatchObject([
      {
        relation: "every_no",
        floor: 2,
        legs: [
          { ticker: "WIN-1-a" },
          { ticker: "WIN-1-b" },
          { ticker: "WIN-1-d" },
        ],
      },
    ])
  })

  it("buys YES on every outcome only where one of them has to come true", () => {
    const cheap = (within: ReturnType<typeof room> | null) => {
      const bench = new Bench(
        lineOf(places(["a", "b", "c"]), {
          noData: "another_number",
          step: COUNTED,
          within,
        })
      )
      for (const name of ["a", "b", "c"])
        bench.book(`WIN-1-${name}`, [[20, 20]], [[25, 20]])
      return bench.opened
    }
    expect(cheap(room(3))).toMatchObject([{ relation: "every_yes", floor: 1 }])
    // A fourth can win: 75 cents buy no sure dollar.
    expect(cheap(null)).toEqual([])
  })
})
