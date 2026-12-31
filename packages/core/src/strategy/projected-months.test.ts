import { describe, expect, it } from "vitest"

import { createRandom } from "../testing/random"
import type { LedgerTrade } from "../records/run-ledger"
import type { DayTally } from "../sim/stats"
import { fromNewYork } from "../time"
import { CENT, CONTRACT } from "../units"
import type { TestedPart } from "./against-test"
import { projectedMonths } from "./projected-months"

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
    ...more,
  }
}
const months = (
  parts: TestedPart[],
  trades: LedgerTrade[],
  days = 30,
  startedTs = START
) =>
  projectedMonths(parts, trades, seriesOf, {
    startedTs,
    untilTs: startedTs + days * DAY,
  })
const DOLLARS = CONTRACT * CENT

describe("the months of a run against what its tests had projected", () => {
  it("splits the run at the New York months, each with its own trades", () => {
    const read = months([part(evenDays())], [trade(1, 4), trade(15, -6)])
    expect(
      read?.months.map(({ month, days, trades, made }) => [
        ...[month, days, trades, made],
      ])
    ).toEqual([
      ["2026-11", 10, 1, 4 * DOLLARS],
      ["2026-12", 20, 1, -6 * DOLLARS],
    ])
    expect(read?.basis).toEqual({
      ...{ from: "2026-10-12", through: "2026-11-20", trades: 400 },
    })
  })

  it("goes over the end of a year", () => {
    const read = months([part(evenDays())], [trade(41, 4)], 50)
    expect(read?.months.map(({ month }) => month)).toEqual([
      ...["2026-11", "2026-12", "2027-01"],
    ])
    expect(read?.months[2]).toMatchObject({ trades: 1 })
  })

  it("leads from the low end with no edge to the high end with all of it", () => {
    const projected = months([part(evenDays())], [trade(1, 4)], 10)?.months[0]
      ?.projected
    // Ten contracts a day for ten days: 4 cents each, half of that, and the fee of 1 cent lost.
    expect(projected?.whole.middle).toBe(400 * DOLLARS)
    expect(projected?.half.middle).toBe(200 * DOLLARS)
    expect(projected?.none.middle).toBe(-100 * DOLLARS)
    expect(projected?.low).toBe(projected?.none.low)
    expect(projected?.high).toBe(projected?.whole.high)
    expect(projected?.tellsEdge).toBe(true)
  })

  it("takes the size from what the bot bought, and the number of trades from the tests", () => {
    const projected = months([part(evenDays())], [trade(1, 4, 7)], 10)
      ?.months[0]?.projected
    expect(projected?.whole.middle).toBe(7 * 400 * DOLLARS)
  })

  it("projects no more trades than the last four weeks of the test had", () => {
    const quieter = evenDays().map((one, at) =>
      at < 12 ? { ...one } : day(COUNT - at, 4, at % 2 === 0 ? 5 : 3)
    )
    const projected = months([part(quieter)], [trade(1, 4)], 10)?.months[0]
      ?.projected
    expect(projected?.whole.middle).toBe(4 * 10 * 4 * DOLLARS)
    // Busier lately: the whole test counts, 8.2 a day.
    const busier = evenDays().map((one, at) =>
      at < 12 ? day(COUNT - at, 4, at % 2 === 0 ? 5 : 3) : one
    )
    const more = months([part(busier)], [trade(1, 4)], 10)?.months[0]?.projected
    expect(more?.whole.middle).toBe(8.2 * 10 * 4 * DOLLARS)
  })

  it("says below, within and above, and nothing while a month is short", () => {
    const verdict = (cents: number, days = 10) =>
      months([part(evenDays())], [trade(1, cents)], days)?.months[0]?.verdict
    expect(verdict(-300)).toBe("below")
    expect(verdict(0)).toBe("within")
    expect(verdict(400)).toBe("within")
    expect(verdict(700)).toBe("above")
    expect(verdict(700, 4)).toBe("too_early")
  })

  it("sees no trade of the run itself, nor a test that was made later", () => {
    const later = [...evenDays(), day(-3, 5_000, 50)]
    expect(months([part(later)], [trade(1, 4)])).toEqual(
      months([part(evenDays())], [trade(1, 4)])
    )
  })

  it("projects nothing where a strategy had no test, and no sum before the first result", () => {
    const young = part([], { leg: "b", test: null })
    expect(months([part(evenDays()), young], [trade(1, 4)])).toBeNull()
    expect(months([part([])], [trade(1, 4)])).toBeNull()
    const waiting = trade(1, 4, 1, { pnl: null, end: "open" })
    expect(months([part(evenDays())], [waiting])?.months[0]).toMatchObject({
      ...{ projected: null, verdict: "too_early", trades: 0 },
    })
  })

  it("adds up the strategies of a run, and one that never traded in its test adds nothing", () => {
    const legs = ["a", "b"].map((leg) => part(evenDays(), { leg }))
    const quiet = part([], { leg: "c" })
    const one = trade(1, 4, 2, { leg: "a" })
    const both = months([...legs, quiet], [one], 10)?.months[0]?.projected
    // "b" has bought nothing yet, so it counts with the size of the others.
    expect(both?.whole.middle).toBe(2 * 2 * 400 * DOLLARS)
  })

  it("keeps room for the loss that a test of dear contracts has not seen", () => {
    const wins = Array.from({ length: COUNT }, (_, at) => ({
      ...day(COUNT - at, 10, 1),
      ...{ wins: 10, losses: 0, paid: 98 * CENT * 10 * CONTRACT },
    }))
    const month = months([part(wins)], [trade(1, 1)], 10)?.months[0]
    // Without a single loss the days are all alike, and a month with one loss would be "below".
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
      const month = months([part(days)], made, 9)?.months[0]
      const { low = 0, high = 0 } = month?.projected?.whole ?? {}
      if ((month?.made ?? 0) < low) below++
      if ((month?.made ?? 0) > high) above++
    }
    expect(below / tries).toBeLessThan(0.08)
    expect(above / tries).toBeLessThan(0.08)
    expect((below + above) / tries).toBeGreaterThan(0.04)
  })
})
