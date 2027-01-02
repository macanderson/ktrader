import { describe, expect, it } from "vitest"

import { fromNewYork } from "../time"
import {
  addedUp,
  averageMargin,
  binsOf,
  type ChartTrade,
  countOf,
  crossed,
  groupsOf,
  measured,
  numberOf,
  outlined,
  paidAgainstWon,
} from "./trades"

const at = (day: number, hour: number, minute = 0): number =>
  fromNewYork(2026, 12, day, hour, minute) ?? 0
const trade = (over: Partial<ChartTrade> = {}): ChartTrade => ({
  ticker: "KXBTC15M-26DEC071015-15",
  ts: at(7, 10),
  side: "yes",
  pnl: 1_000_000,
  paid: 4_000_000,
  fees: 50_000,
  qty: 1_000,
  price: 4_000,
  paidOut: 1,
  count: 1,
  names: { asset: "Bitcoin" },
  ...over,
})
const namesOf = (groups: readonly { name: string }[]) =>
  groups.map(({ name }) => name)

describe("groups", () => {
  it("has every day between the first and the last, also one without a trade", () => {
    const groups = groupsOf(
      [trade(), trade({ ts: at(10, 23, 59) }), trade({ ts: at(7, 0) })],
      "day",
      5
    )
    expect(namesOf(groups)).toEqual(["Dec 7", "Dec 8", "Dec 9", "Dec 10"])
    expect(groups.map(({ trades }) => measured(trades, "profit"))).toEqual([
      2,
      null,
      null,
      1,
    ])
  })

  it("begins a week on Monday in New York", () => {
    // 6 December 2026 is a Sunday, whose last hour is Monday in London.
    expect(
      namesOf(groupsOf([trade({ ts: at(6, 23) }), trade()], "week", 5))
    ).toEqual(["Nov 30", "Dec 7"])
    expect(
      groupsOf([trade({ ts: at(6, 23) })], "weekday", 5)
        .filter(({ trades }) => trades.length > 0)
        .map(({ name }) => name)
    ).toEqual(["Sun"])
  })

  it("has all hours and tells high prices apart more finely", () => {
    expect(groupsOf([trade()], "hour", 5)).toHaveLength(24)
    expect(
      namesOf(
        groupsOf(
          [
            trade({ price: 8_900 }),
            trade({ price: 9_800 }),
            trade({ price: 9_990 }),
          ],
          "entry_price",
          5
        )
      )
    ).toEqual(["80–90¢", "90–95¢", "95–98¢", "98–100¢"])
  })

  it("puts the names that made least together, and keeps the sum", () => {
    const trades = [5, -4, 3, 1, 0.5].map((dollars, index) =>
      trade({ pnl: dollars * 1_000_000, names: { asset: `A${index}` } })
    )
    const groups = groupsOf(trades, "asset", 4)
    expect(namesOf(groups)).toEqual(["A0", "A2", "A1", "Others"])
    expect(
      groups.reduce(
        (sum, own) => sum + (measured(own.trades, "profit") ?? 0),
        0
      )
    ).toBe(5.5)
  })

  it("crosses two groups, empty where a pair had no trade", () => {
    const { names, parts } = crossed(
      [trade(), trade({ side: "no", ts: at(8, 9), pnl: -2_000_000 })],
      { by: "day", split: "side", measure: "profit", most: 9, mostParts: 5 }
    )
    expect(names).toEqual(["Dec 7", "Dec 8"])
    expect(parts).toEqual([
      { name: "Yes", values: [1, null], trades: [1, null] },
      { name: "No", values: [null, -2], trades: [null, 1] },
    ])
  })
})

describe("measures", () => {
  const two = [trade(), trade({ pnl: -3_000_000, paidOut: 0 })]
  it.each([
    ["profit", -2],
    ["average_profit", -1],
    ["return", -25],
    ["win_rate", 50],
    ["trades", 2],
    ["contracts", 20],
    ["paid", 8],
    ["fees", 0.1],
  ] as const)("%s", (measure, value) => {
    expect(measured(two, measure)).toBe(value)
    expect(measured([], measure)).toBeNull()
  })

  it("counts money without a trade of its own in the sum alone", () => {
    const all = [...two, trade({ pnl: 500_000, count: 0 })]
    expect(measured(all, "profit")).toBe(-1.5)
    expect(measured(all, "win_rate")).toBe(50)
    expect(countOf(all)).toBe(2)
  })

  it("says how far off an average can be", () => {
    expect(averageMargin([trade()])).toBeNull()
    // Spread 2.83 dollars over the root of 2, times 1.96.
    expect(averageMargin(two)).toBeCloseTo(3.92)
  })
})

describe("over time", () => {
  it("adds up and measures the fall from the best, which starts at nothing", () => {
    const points = addedUp(
      [-1, 3, -2, 1].map((dollars, index) =>
        trade({ ts: at(7, index), pnl: dollars * 1_000_000 })
      )
    )
    expect(points.map(({ made }) => made)).toEqual([-1, 2, 0, 1])
    expect(points.map(({ below }) => below)).toEqual([-1, 0, -2, -1])
    expect(points.at(-1)?.trades).toBe(4)
  })

  it("is one step for trades of one moment", () => {
    expect(addedUp([trade(), trade()])).toEqual([
      { ts: at(7, 10), made: 2, below: 0, trades: 2 },
    ])
  })
})

describe("fewer points", () => {
  it("keeps the highs, the lows and the end", () => {
    const values = Array.from({ length: 5_000 }, (_, place) =>
      place === 1_234 ? 99 : place === 4_001 ? -99 : Math.sin(place)
    )
    const kept = outlined(values, 300, (value) => value)
    expect(kept.length).toBeLessThanOrEqual(303)
    expect(kept).toContain(99)
    expect(kept).toContain(-99)
    expect(kept.at(-1)).toBe(values.at(-1))
    expect(outlined([1, 2], 300, (value) => value)).toEqual([1, 2])
  })
})

describe("one by one", () => {
  it("never puts a gain and a loss into one range", () => {
    const bins = binsOf([-7.2, -0.1, 0.1, 0.3, 11.9, 12], 8)
    expect(bins.every(({ from, to }) => from >= 0 || to <= 0)).toBe(true)
    expect(bins.reduce((sum, { value }) => sum + value, 0)).toBe(6)
    expect(bins.at(-1)?.to).toBeGreaterThanOrEqual(12)
  })

  it("has one range for values that are all the same", () => {
    expect(binsOf([3, 3], 10).reduce((sum, { value }) => sum + value, 0)).toBe(
      2
    )
    expect(binsOf([0], 10)).toHaveLength(1)
    expect(binsOf([], 10)).toEqual([])
  })

  it("reads the hour with its minutes in New York", () => {
    expect(numberOf(trade({ ts: at(7, 15, 30) }), "hour")).toBe(15.5)
    expect(numberOf(trade({ paid: 0 }), "return")).toBeNull()
  })

  it("holds what was paid against how often it won, without trades of both sides", () => {
    const trades = [
      ...[6, 7, 8, 9].map((day, index) =>
        trade({ ts: at(day, 10), price: 9_200, paidOut: index === 0 ? 0 : 1 })
      ),
      trade({ paidOut: null, side: "both" }),
    ]
    const [dot, ...more] = paidAgainstWon(trades)
    expect(more).toEqual([])
    expect(dot).toMatchObject({
      from: 90,
      to: 95,
      paid: 92,
      won: 75,
      trades: 4,
    })
    expect(dot?.low).toBeLessThan(75)
    expect(dot?.high).toBeGreaterThan(75)
  })
})
