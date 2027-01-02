import { describe, expect, it } from "vitest"

import { createRandom } from "../testing/random"
import type { LedgerTrade } from "../records/run-ledger"
import type { DayTally } from "../sim/stats"
import { fromNewYork } from "../time"
import { CENT, CONTRACT } from "../units"
import type { TestedPart } from "./against-test"
import fixture from "./projected-months-fixture.json"
import { projectedMonths, type RunSpan } from "./projected-months"

const DAY = 86_400_000
const START = fromNewYork(2026, 11, 21, 0) ?? 0
const seriesOf = (ticker: string): string => ticker.split("-")[0] ?? ""

/** The day so many days before the run, with so many contracts that made `cents` each on average. A contract costs 1 cent in fees. */
const day = (before: number, markets: number, cents: number): DayTally => ({
  day: new Date(Date.UTC(2026, 10, 21 - before)).toISOString().slice(0, 10),
  ...{ trades: markets, markets, wins: markets / 2, losses: markets / 2 },
  qty: markets * CONTRACT,
  squares: markets * CONTRACT ** 2,
  // Next to nothing, so that the days alone say how wide a range is.
  ...{ worstLoss: 0, paid: 0 },
  fees: markets * CONTRACT * CENT,
  pnl: markets * CONTRACT * cents * CENT,
})

const COUNT = 40
/** 40 days that made 4 cents a contract, one more and one less than that by turns. */
const evenDays = (markets = 10): DayTally[] =>
  Array.from({ length: COUNT }, (_, at) =>
    day(COUNT - at, markets, at % 2 === 0 ? 5 : 3)
  )
const part = (
  days: DayTally[],
  more: Partial<TestedPart> = {}
): TestedPart => ({
  ...{ leg: null, series: "KXBTC15M", market: "updown" },
  test: { from: START - (COUNT + 1) * DAY, through: START + 60 * DAY, days },
  ...more,
})

/** A trade of so many contracts, so many days after the start. */
const trade = (
  at: number,
  cents: number,
  contracts = 1,
  more: Partial<LedgerTrade> = {}
): LedgerTrade => {
  const ts = START + at * DAY
  const qty = contracts * CONTRACT
  return {
    ...{ ticker: `KXBTC15M-W${at}`, leg: null, side: "yes", sold: null },
    bought: {
      ...{ qty, price: 50 * CENT, value: 50 * CENT * qty, fees: 0 },
      ...{ fromTs: ts, toTs: ts },
    },
    ...{ held: qty, end: "held", closeTs: ts, result: "yes", fees: 0 },
    ...{ payout: 0, pnl: cents * CENT * qty },
    ...{ odds: null, edge: null, gain3m: null },
    ...{ spot: null, strike: null, gap: null },
    ...more,
  }
}
/** A run that ended after so many days. */
const readRun = (
  parts: TestedPart[],
  trades: LedgerTrade[],
  days = 30,
  more: Partial<RunSpan> = {}
) => {
  const untilTs = START + days * DAY
  return projectedMonths(parts, trades, seriesOf, {
    ...{ startedTs: START, untilTs, isOn: false, now: untilTs },
    ...more,
  })
}
/** The same where something was projected. */
const months = (
  parts: TestedPart[],
  trades: LedgerTrade[],
  days = 30,
  more: Partial<RunSpan> = {}
) => {
  const read = readRun(parts, trades, days, more)
  if (typeof read === "string") throw new Error(`Nothing projected: ${read}.`)
  return read
}
/** A trade in each of so many markets over nine days, each of the same size and result. */
const many = (
  count: number,
  cents: number,
  contracts = 1,
  more: Partial<LedgerTrade> = {}
): LedgerTrade[] =>
  Array.from({ length: count }, (_, at) =>
    trade((at / count) * 9 + 0.01, cents, contracts, more)
  )
const DOLLARS = CONTRACT * CENT

describe("the months of a run against what its tests had projected", () => {
  it("splits the run at the New York months, each with its own trades", () => {
    const read = months([part(evenDays())], [trade(1, 4), trade(15, -6)])
    expect(
      read.months.map(({ month, days, trades, made }) => [
        ...[month, days, trades, made],
      ])
    ).toEqual([
      ["2026-11", 10, 1, 4 * DOLLARS],
      ["2026-12", 20, 1, -6 * DOLLARS],
    ])
    expect(read.basis).toEqual({
      ...{ from: "2026-10-12", through: "2026-11-20", trades: 400 },
    })
  })

  it("goes over the end of a year", () => {
    const read = months([part(evenDays())], [trade(41, 4)], 50)
    expect(read.months.map(({ month }) => month)).toEqual([
      ...["2026-11", "2026-12", "2027-01"],
    ])
    expect(read.months[2]).toMatchObject({ trades: 1 })
  })

  it("leads from the low end with no edge to the high end with all of it", () => {
    const month = months([part(evenDays())], many(100, 4), 10).months[0]
    const projected = month?.projected
    // A hundred contracts: 4 cents each, half of that, and the fee of 1 cent lost.
    expect(projected?.whole.middle).toBe(400 * DOLLARS)
    expect(projected?.half.middle).toBe(200 * DOLLARS)
    expect(projected?.none.middle).toBe(-100 * DOLLARS)
    expect(projected?.low).toBe(projected?.none.low)
    expect(projected?.high).toBe(projected?.whole.high)
    // The same for one contract.
    expect(month?.edge?.made).toBeCloseTo(4 * CENT)
    expect(month?.edge?.whole.middle).toBeCloseTo(4 * CENT)
    expect(month?.edge?.none.middle).toBeCloseTo(-1 * CENT)
  })

  it("counts a contract once that was set off against the other side", () => {
    // 6¢ and 2¢ on the two sides of a market: one contract was held, as in the replay.
    const both = [trade(1, 6), trade(1, 2, 1, { side: "no" })]
    const month = months([part(evenDays())], both, 10).months[0]
    expect(month?.markets.found).toBe(1)
    expect(month?.edge?.made).toBeCloseTo(8 * CENT)
  })

  it("works the range out at the markets that were found, more or fewer than projected", () => {
    const middle = (found: number) => {
      const month = months([part(evenDays())], many(found, 4), 10).months[0]
      expect(month?.markets).toEqual({ found, projected: 100 })
      return month?.projected?.whole.middle
    }
    expect(middle(30)).toBe(30 * 4 * DOLLARS)
    expect(middle(100)).toBe(100 * 4 * DOLLARS)
    expect(middle(300)).toBe(300 * 4 * DOLLARS)
  })

  it("does not call a month low or high because it had fewer or more trades", () => {
    const verdict = (found: number, cents: number) =>
      months([part(evenDays())], many(found, cents), 10).months[0]?.verdict
    // As tested on each contract, and with the edge gone, at a third and at five times the pace.
    for (const found of [30, 100, 500]) expect(verdict(found, 4)).toBe("high")
    for (const found of [30, 100, 500]) expect(verdict(found, -3)).toBe("low")
  })

  it("projects no more markets than the last four weeks of the test had", () => {
    const quieter = evenDays().map((one, at) =>
      at < 12 ? { ...one } : day(COUNT - at, 4, at % 2 === 0 ? 5 : 3)
    )
    const projected = (days: DayTally[]) =>
      months([part(days)], [trade(1, 4)], 10).months[0]?.markets.projected
    expect(projected(quieter)).toBeCloseTo(4 * 10)
    // Busier lately: the whole test counts, 8.2 a day.
    const busier = evenDays().map((one, at) =>
      at < 12 ? day(COUNT - at, 4, at % 2 === 0 ? 5 : 3) : one
    )
    expect(projected(busier)).toBeCloseTo(8.2 * 10)
  })

  /** A test whose days differ by so many cents a contract. */
  const uneven = (by: number): DayTally[] =>
    Array.from({ length: COUNT }, (_, at) =>
      day(COUNT - at, 10, at % 2 === 0 ? 4 + by : 4 - by)
    )
  const verdictOf = (cents: number, by = 1, days = 10, more = {}) =>
    months([part(uneven(by))], many(100, cents), days, more).months[0]?.verdict

  it("says low, high, both or neither by the ends with all of the edge and with none", () => {
    // The ends lie far apart: whole.low is above none.high.
    expect(verdictOf(1.5)).toBe("part")
    expect(verdictOf(-1)).toBe("low")
    expect(verdictOf(4)).toBe("high")
    // They overlap: between -1 and 4 cents nothing can be told.
    expect(verdictOf(1.5, 20)).toBe("unclear")
    expect(verdictOf(-20, 20)).toBe("low")
    expect(verdictOf(30, 20)).toBe("high")
  })

  it("gives no verdict before a month is over, nor on a few days or markets", () => {
    const on = { isOn: true }
    expect(verdictOf(-20, 1, 9, on)).toBe("not_over")
    // The run goes on, and November is over since the first of December.
    expect(verdictOf(-20, 1, 11, on)).toBe("low")
    // Cut off on 1 December and not heard of since: its month ends with the calendar.
    const later = { ...on, untilTs: START + 9.5 * DAY, now: START + 12 * DAY }
    expect(verdictOf(-20, 1, 10, later)).toBe("low")
    expect(verdictOf(-20, 1, 4)).toBe("too_early")
    expect(
      months([part(evenDays())], many(4, -20), 10).months[0]?.verdict
    ).toBe("too_early")
  })

  it("marks a month that the run covers only in part", () => {
    const read = months([part(evenDays())], many(9, 4), 45)
    expect(read.months.map(({ month, isWhole }) => [month, isWhole])).toEqual([
      ...[
        ["2026-11", false],
        ["2026-12", true],
        ["2027-01", false],
      ],
    ])
  })

  it("lets a stake that follows the account move the dollars and not the verdict", () => {
    // Wins first, then losses at ten times the size: a contract made 2 cents on average.
    const grown = Array.from({ length: 100 }, (_, at) =>
      trade(at / 12 + 0.01, at < 80 ? 4 : -6, at < 80 ? 1 : 10)
    )
    const month = months([part(uneven(6))], grown, 10).months[0]
    expect(month?.made).toBeLessThan(month?.projected?.whole.low ?? 0)
    expect(month?.edge?.made).toBeCloseTo(2 * CENT)
    expect(month?.verdict).toBe("unclear")
  })

  it("does not move the range of a month by the sizes of a later one", () => {
    const early = many(20, 4, 3)
    const read = (more: LedgerTrade[]) =>
      months([part(evenDays())], [...early, ...more], 30).months
    expect(read([trade(20, 4, 500)])[0]).toEqual(read([])[0])
    // Nothing was bought in December, and nobody knows at which size it would have been.
    expect(read([])[1]).toMatchObject({
      ...{ projected: null, edge: null, verdict: "too_early" },
      markets: { found: 0, projected: 200 },
    })
  })

  it("works out the made-up month as the private copy of the formula does", () => {
    const { days, month, forOneContract } = fixture
    const test = {
      ...{ from: Date.UTC(2026, 9, 11, 12), days },
      through: START + DAY,
    }
    const read = months(
      [part([], { test })],
      many(month.markets, 1),
      month.days
    )
    for (const edge of ["whole", "half", "none"] as const)
      for (const end of ["low", "middle", "high"] as const)
        expect(read.months[0]?.edge?.[edge][end], `${edge} ${end}`).toBeCloseTo(
          forOneContract[edge][end],
          5
        )
  })

  it("sees no trade of the run itself, nor a test that was made later", () => {
    const later = [...evenDays(), day(-3, 5_000, 50)]
    expect(months([part(later)], [trade(1, 4)])).toEqual(
      months([part(evenDays())], [trade(1, 4)])
    )
  })

  it("projects nothing where a strategy had no test, and no sum before the first result", () => {
    const young = part([], { leg: "b", test: null })
    expect(readRun([part(evenDays()), young], [trade(1, 4)])).toBe("short_test")
    // Forty days of a test, and no trade in them.
    expect(readRun([part([])], [trade(1, 4)])).toBe("never_traded")
    const waiting = trade(1, 4, 1, { pnl: null, end: "open" })
    expect(months([part(evenDays())], [waiting]).months[0]).toMatchObject({
      ...{ projected: null, edge: null, verdict: "too_early", trades: 0 },
    })
  })

  it("adds up the strategies of a run, and one that never traded in its test adds nothing", () => {
    const legs = ["a", "b"].map((leg) => part(evenDays(), { leg }))
    const quiet = part([], { leg: "c" })
    const own = [
      ...many(100, 4, 2, { leg: "a" }),
      ...many(50, 1, 6, { leg: "b" }),
    ]
    const both = months([...legs, quiet], own, 10).months[0]
    expect(both?.projected?.whole.middle).toBe((100 * 2 + 50 * 6) * 4 * DOLLARS)
    expect(both?.markets).toEqual({ found: 150, projected: 200 })
    expect(both?.edge?.made).toBeCloseTo(3 * CENT)
  })

  it("holds apart what a strategy made that never traded in its test", () => {
    const parts = [part(evenDays(), { leg: "a" }), part([], { leg: "b" })]
    const own = many(100, 4, 1, { leg: "a" })
    const read = (more: LedgerTrade[]) =>
      months(parts, [...own, ...more], 10).months[0]
    const month = read(many(20, -50, 10, { leg: "b" }))
    expect(month?.rest).toEqual({ trades: 20, made: -10_000 * DOLLARS })
    // The sum beside the range is of the same trades as the range, the markets and the verdict.
    expect(month).toMatchObject({
      ...{ trades: 100, made: 400 * DOLLARS, verdict: "high" },
      markets: { found: 100, projected: 100 },
    })
    expect({ ...month, rest: null }).toEqual({ ...read([]), rest: null })
    // A month with such trades alone has nothing to compare.
    const alone = months(parts, [trade(1, -50, 1, { leg: "b" })], 10)
    expect(alone.months[0]).toMatchObject({
      ...{ trades: 0, made: 0, projected: null, edge: null },
      rest: { trades: 1, made: -50 * DOLLARS },
    })
  })

  it("keeps room for the loss that a test of dear contracts has not seen", () => {
    const wins = Array.from({ length: COUNT }, (_, at) => ({
      ...day(COUNT - at, 10, 1),
      ...{ wins: 10, losses: 0, paid: 98 * CENT * 10 * CONTRACT },
    }))
    const month = months([part(wins)], many(100, 1), 10).months[0]
    // Without a single loss the days are all alike, and a month with one loss would be "low".
    expect(month?.projected?.whole.low).toBeLessThan(0)
  })

  it("holds 9 of 10 months of a strategy that goes on as tested", () => {
    const random = createRandom(11)
    /** A contract that costs 80 cents and wins 84 of 100. */
    const drawn = (): number => (random.uniform() < 0.84 ? 19 : -81)
    const tries = 600
    let [below, above] = [0, 0]
    for (let i = 0; i < tries; i++) {
      const days = Array.from({ length: COUNT }, (_, at) => {
        const made = Array.from({ length: 20 }, drawn)
        return {
          ...day(COUNT - at, 20, 0),
          ...{ losses: 4, worstLoss: 81 * CENT },
          pnl: made.reduce((sum, one) => sum + one, 0) * DOLLARS,
        }
      })
      const made = Array.from({ length: 9 * 20 }, drawn).map((cents, at) =>
        trade(at / 20 + 0.01, cents)
      )
      const month = months([part(days)], made, 9).months[0]
      const { low = 0, high = 0 } = month?.edge?.whole ?? {}
      if ((month?.edge?.made ?? 0) < low) below++
      if ((month?.edge?.made ?? 0) > high) above++
    }
    expect(below / tries).toBeLessThan(0.08)
    expect(above / tries).toBeLessThan(0.08)
    expect((below + above) / tries).toBeGreaterThan(0.04)
  })
})
