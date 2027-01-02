import { describe, expect, it } from "vitest"

import { planFor } from "../bot"
import {
  type LedgerFill,
  type LedgerTrade,
  runLedger,
} from "../records/run-ledger"
import { EVERY_MINUTE } from "../rules/learned-odds"
import type { DayTally } from "../sim/stats"
import { fromNewYork } from "../time"
import { CENT, CONTRACT } from "../units"
import { againstTest, type TestedPart } from "./against-test"
import { ledgerStats } from "./compare"

const DAY = 86_400_000
const START = fromNewYork(2026, 12, 21, 0) ?? 0
const seriesOf = (ticker: string): string => ticker.split("-")[0] ?? ""

/** A day of a test: so many contracts traded, each with this many cents of profit. */
const day = (date: number, markets: number, cents = 2): DayTally => ({
  day: `2026-12-${date.toString().padStart(2, "0")}`,
  ...{ trades: markets, markets, wins: markets - 2, losses: 2 },
  qty: markets * CONTRACT,
  squares: markets * CONTRACT ** 2,
  worstLoss: 10 * CENT,
  paid: 0,
  fees: 0,
  pnl: markets * CONTRACT * cents * CENT,
})

/** A test of ten whole days, 11 to 20 December, that traded this many times on each. */
const part = (
  counts: number[] = Array.from({ length: 10 }, () => 10),
  more: Partial<TestedPart> = {}
): TestedPart => ({
  leg: null,
  series: "KXBTC15M",
  market: "updown",
  test: {
    from: START - 11 * DAY,
    through: START + DAY,
    days: counts.flatMap((count, at) => (count ? [day(11 + at, count)] : [])),
  },
  ...more,
})

const trade = (
  at: number,
  cents: number | null,
  more: Partial<LedgerTrade> = {}
): LedgerTrade => {
  const pnl = cents === null ? null : cents * CENT * CONTRACT
  const ts = START + at * 3_600_000
  return {
    ticker: `KXBTC15M-W${at}`,
    leg: null,
    side: "yes",
    bought: {
      ...{ qty: CONTRACT, price: 50 * CENT, value: 50 * CENT * CONTRACT },
      ...{ fees: 0, fromTs: ts, toTs: ts },
    },
    sold: null,
    held: CONTRACT,
    end: pnl === null ? "open" : "held",
    closeTs: null,
    result: pnl === null ? null : "yes",
    payout: pnl === null ? null : pnl + 50 * CENT * CONTRACT,
    fees: 0,
    pnl,
    odds: null,
    edge: null,
    gain3m: null,
    ...{ spot: null, strike: null, gap: null },
    ...more,
  }
}
const trades = (count: number, cents = 2): LedgerTrade[] =>
  Array.from({ length: count }, (_, at) => trade(at, cents))

const against = (
  parts: TestedPart[],
  made: LedgerTrade[],
  days = 2,
  startedTs = START
) =>
  againstTest(parts, made, seriesOf, {
    startedTs,
    untilTs: startedTs + days * DAY,
  })

describe("the number of trades against the tests", () => {
  it("is held against what the tests would have traded in the same time", () => {
    const { trades: ratio } = against([part()], trades(18))
    expect(ratio).toMatchObject({
      found: 18,
      expected: 20,
      ratio: 0.9,
      verdict: "in_line",
    })
  })

  it("is said to be off only when chance does not explain it", () => {
    expect(against([part()], trades(8)).trades?.verdict).toBe("fewer")
    expect(against([part()], trades(32)).trades?.verdict).toBe("more")
  })

  it("counts the days without a trade, and needs more room where days differ", () => {
    const uneven = part([20, 0, 20, 0, 20, 0, 20, 0, 20, 0])
    const { trades: ratio } = against([uneven], trades(8))
    expect(ratio).toMatchObject({ expected: 20, verdict: "in_line" })
  })

  it("says nothing while only a few trades were to be expected", () => {
    const { trades: ratio } = against([part()], [], 0.25)
    expect(ratio).toMatchObject({ expected: 2.5, verdict: "too_early" })
  })

  it("goes by the days before the run and no later one", () => {
    const later = part()
    const days = [...(later.test?.days ?? []), day(21, 500)]
    const test = later.test && { ...later.test, days }
    const { trades: ratio, testedEdge } = against(
      [{ ...later, test }],
      trades(20)
    )
    expect(ratio?.expected).toBe(20)
    expect(testedEdge).toBe(2 * CENT)
  })

  it("counts the levels of an hour as one for a ladder rule", () => {
    const ladder = part(undefined, { series: "KXBTCD", market: "ladder" })
    const levels = ["T98000", "T98250", "T98500"].map((level, at) =>
      trade(at, 1, { ticker: `KXBTCD-26DEC2117-${level}` })
    )
    expect(against([ladder], levels).trades?.found).toBe(1)
  })

  it("adds up the strategies of a run, and is not there when one has no test", () => {
    const ether = part(undefined, { leg: "eth", series: "KXETH15M" })
    const bitcoin = part(undefined, { leg: "btc" })
    const made = trades(20).map((one) => ({ ...one, leg: "btc" }))
    expect(against([bitcoin, ether], made).trades).toMatchObject({
      found: 20,
      expected: 40,
      verdict: "fewer",
    })
    const young = { ...ether, test: null }
    expect(against([bitcoin, young], made).trades).toBeNull()
  })
})

describe("the profit against the tests", () => {
  it("holds what was made against what the tests promised for the same contracts", () => {
    const { money, madeEdge, testedEdge } = against([part()], trades(20, 3))
    expect(testedEdge).toBe(2 * CENT)
    expect(madeEdge).toBe(3 * CENT)
    expect(money).toEqual({
      made: 20 * 3 * CENT * CONTRACT,
      promised: 20 * 2 * CENT * CONTRACT,
    })
  })

  it("counts a rule that gets out on the other side as its replay does", () => {
    // YES at 40¢, and out at 50¢ with a normal order for NO at 50¢. The ledger has a trade for each side.
    const plan = planFor(EVERY_MINUTE)
    const fill = (at: number, n: number, cents: number): LedgerFill => ({
      ...{ runId: "r1", clientId: `r1-${at}-${n}`, isSale: false, fee: 0 },
      ...{ ticker: `KXBTC15M-W${at}`, book: n === 0 ? "bid" : "ask" },
      ...{ price: cents * CENT, qty: CONTRACT, ts: START + at * 7_200_000 + n },
    })
    const windows = Array.from({ length: 60 }, (_, at) => at)
    const made = runLedger({
      ...{ runId: "r1", plans: new Map([["r1", plan]]), signals: [] },
      fills: windows.flatMap((at) => [fill(at, 0, 40), fill(at, 1, 50)]),
      results: new Map(
        windows.map((at) => [`KXBTC15M-W${at}`, at % 2 === 0 ? "yes" : "no"])
      ),
    })
    expect(made).toHaveLength(120)
    expect(ledgerStats(made)).toMatchObject({ trades: 60, net: 10 * CENT })
    const days = Array.from({ length: 10 }, (_, at) => day(11 + at, 10, 10))
    const one = part()
    const tested = { ...one, test: one.test && { ...one.test, days } }
    const { money, madeEdge, profit } = against([tested], made, 6)
    expect(money).toEqual({
      made: 60 * 10 * CENT * CONTRACT,
      promised: 60 * 10 * CENT * CONTRACT,
    })
    expect(madeEdge).toBe(10 * CENT)
    expect(profit).toMatchObject({ kind: "in_line", difference: 0 })
  })

  it("never sets two strategies of a run off against each other", () => {
    const no = { side: "no" as const, leg: "b", ticker: "KXBTC15M-W0" }
    const made = [trade(0, 3, { leg: "a" }), trade(0, 1, no)]
    const parts = [part(undefined, { leg: "a" }), part(undefined, { leg: "b" })]
    expect(against(parts, made).madeEdge).toBe(2 * CENT)
    expect(ledgerStats(made, () => "one rule").net).toBe(4 * CENT)
  })

  it("tells ahead from behind once there are enough trades and days", () => {
    // One in three loses: without a loss nobody knows how bad one can get.
    const over = (cents: number) =>
      Array.from({ length: 60 }, (_, at) =>
        trade(at * 2, at % 3 === 0 ? cents - 10 : cents + 5)
      )
    const kindOf = (cents: number) =>
      against([part()], over(cents), 6).profit.kind
    expect(kindOf(12)).toBe("ahead")
    expect(kindOf(-8)).toBe("behind")
    expect(kindOf(2)).toBe("in_line")
  })

  it("is no surer about two strategies than about one, because their contracts move together", () => {
    // Good days and bad ones in the test.
    const days = Array.from({ length: 10 }, (_, at) =>
      day(11 + at, 10, at % 2 === 0 ? 8 : -4)
    )
    const uneven = (leg: string | null) => {
      const one = part(undefined, { leg })
      return { ...one, test: one.test && { ...one.test, days } }
    }
    const made = Array.from({ length: 160 }, (_, at) => trade(at, 2))
    const marginOf = (parts: TestedPart[], over: LedgerTrade[]) => {
      const { profit } = against(parts, over, 8)
      return "margin" in profit ? profit.margin : null
    }
    const alone = marginOf([uneven(null)], made)
    expect(alone).toBeGreaterThan(100)
    const halves = made.map((one, at) => ({
      ...one,
      leg: at % 2 === 0 ? "a" : "b",
    }))
    expect(marginOf([uneven("a"), uneven("b")], halves)).toBeCloseTo(
      alone ?? 0,
      6
    )
  })

  it("leaves out what is open, and says when there is nothing to compare", () => {
    expect(against([part()], [trade(0, null)])).toMatchObject({
      profit: { kind: "no_trades" },
      money: null,
      madeEdge: null,
    })
    expect(against([part(undefined, { test: null })], trades(3))).toMatchObject(
      {
        ...{ profit: { kind: "no_test" }, money: null },
        ...{ madeEdge: null, testedEdge: null },
      }
    )
    expect(against([part()], trades(3)).profit).toMatchObject({
      kind: "too_few",
      side: "live",
    })
  })
})
