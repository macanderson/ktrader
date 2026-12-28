import { describe, expect, it } from "vitest"

import type { SourceRight, SourceUse } from "./rights"
import { recordProblem, SALE_RULE, saleCheck } from "./sale"
import type {
  GateId,
  LaunchGate,
  SaleRecord,
  SignalResult,
  StrategyRecord,
} from "./sale"
import { NOW, STRATEGY } from "./testing"

const DAY = 86_400_000

/** One signal a day, the newest an hour ago, with these profits by turns. */
const results = (
  days: number,
  profits: readonly number[] = [300, 100]
): SignalResult[] =>
  Array.from({ length: days }, (_, i) => ({
    closeTs: NOW - 3_600_000 - i * DAY,
    profit: profits[i % profits.length] ?? NaN,
  }))
const strategy = (changes: Partial<StrategyRecord> = {}): StrategyRecord => ({
  strategyId: STRATEGY,
  version: 1,
  results: results(30),
  ...changes,
})

describe("the record of a strategy", () => {
  const problem = (
    rows: readonly SignalResult[],
    rule = SALE_RULE
  ): string | null => recordProblem(strategy({ results: rows }), rule, NOW)

  it("passes with 30 days and a profit that is sure enough", () => {
    expect(problem(results(30))).toBeNull()
  })

  it("needs 30 trading days", () => {
    expect(problem(results(29))).toMatch(/29 trading days, and it needs 30/)
    expect(problem([])).toMatch(/0 trading days/)
    // More signals on the same days do not help.
    expect(problem([...results(29), ...results(29)])).toMatch(/29 trading days/)
  })

  it("needs a low end above zero, not only an average", () => {
    // 10 on average, and 290 up or down every day.
    expect(problem(results(30, [300, -280]))).toMatch(/low end/)
    expect(problem(results(30, [-300, -100]))).toMatch(/low end/)
  })

  it("does not count a result from the future", () => {
    const [first, ...rest] = results(30)
    if (!first) throw new Error("no results")
    const later = { ...first, closeTs: NOW + 1 }
    expect(problem([later, ...rest])).toMatch(/29 trading days/)
  })

  it("does not pass with a profit that is no number", () => {
    expect(problem(results(30, [300, NaN]))).toMatch(/low end/)
  })

  it("goes by the rule it is given", () => {
    expect(problem(results(10), { minDays: 10, profitAbove: 0 })).toBeNull()
    expect(problem(results(30), { minDays: 31, profitAbove: 0 })).toMatch(
      /needs 31/
    )
    expect(problem(results(30), { minDays: 30, profitAbove: 200 })).toMatch(
      /low end/
    )
    expect(problem(results(30), { minDays: NaN, profitAbove: 0 })).toMatch(
      /needs NaN/
    )
  })
})

const gate = (id: GateId, changes: Partial<LaunchGate> = {}): LaunchGate => ({
  gate: id,
  open: true,
  evidence: "document-1",
  ...changes,
})
const GATES = [gate("signals"), gate("bots"), gate("profit_share")]
const right = (source: SourceRight["source"], use: SourceUse): SourceRight => ({
  source,
  use,
  untilTs: null,
  evidence: "document-1",
})
const RIGHTS = [
  right("kalshi", "internal"),
  right("kalshi", "derived"),
  right("kalshi", "display"),
  right("kraken", "internal"),
  right("kraken", "derived"),
]
const record = (
  offer: Partial<SaleRecord["offer"]> = {},
  strategies: readonly StrategyRecord[] = [strategy()]
): SaleRecord => ({
  contractType: {
    name: "Sample",
    venue: "kalshi",
    sources: ["kalshi", "kraken"],
  },
  offer: { feature: "signals", strategyId: null, profitShare: false, ...offer },
  strategies,
  rule: SALE_RULE,
})
const BOT = { feature: "bot" } as const
const FIRST = { feature: "strategy", strategyId: STRATEGY } as const

describe("a sale", () => {
  it("has nothing in its way when everything is in order", () => {
    for (const offer of [{}, BOT, FIRST, { ...FIRST, profitShare: true }])
      expect(saleCheck(record(offer), RIGHTS, GATES, NOW)).toEqual([])
  })

  it("lists everything that is in its way", () => {
    const reasons = saleCheck(
      record({ ...BOT, profitShare: true }, []),
      [],
      [],
      NOW
    )
    expect(reasons).toEqual([
      "The launch gate for signals is shut.",
      "The launch gate for bots is shut.",
      "The launch gate for profit shares is shut.",
      "Sample has no valid right to use data from kalshi.",
      "Sample has no valid right to sell numbers worked out from data from kalshi.",
      "Sample has no valid right to use data from kraken.",
      "Sample has no valid right to sell numbers worked out from data from kraken.",
      "Sample has no valid right to show customers data from kalshi.",
      "Sample has no strategy with a record of live signals.",
    ])
  })
})

describe("the launch gates", () => {
  const shut = (offer: Partial<SaleRecord["offer"]>, id: GateId): string[] =>
    saleCheck(
      record(offer),
      RIGHTS,
      GATES.map((one) => (one.gate === id ? gate(id, { open: false }) : one)),
      NOW
    )

  it("stop only what goes through them", () => {
    expect(shut({}, "signals")).toHaveLength(1)
    expect(shut({}, "bots")).toEqual([])
    expect(shut(BOT, "signals")).toHaveLength(1)
    expect(shut(BOT, "bots")).toHaveLength(1)
    expect(shut(FIRST, "bots")).toHaveLength(1)
    expect(shut(BOT, "profit_share")).toEqual([])
    expect(shut({ ...BOT, profitShare: true }, "profit_share")).toHaveLength(1)
  })

  it.each([null, "", " "])("are shut without a document: %j", (evidence) => {
    const gates = [gate("signals", { evidence })]
    expect(saleCheck(record(), RIGHTS, gates, NOW)).toEqual([
      "The launch gate for signals is shut.",
    ])
  })
})

describe("the rights to the data", () => {
  it("are needed for every source, and on screen for the venue", () => {
    for (const missing of RIGHTS)
      expect(
        saleCheck(
          record(),
          RIGHTS.filter((one) => one !== missing),
          GATES,
          NOW
        )
      ).toHaveLength(1)
  })

  it("are needed for the venue even when the contract type does not name it", () => {
    const { contractType, ...rest } = record()
    const hidden = { ...rest, contractType: { ...contractType, sources: [] } }
    expect(saleCheck(hidden, [], GATES, NOW)).toHaveLength(3)
  })
})

describe("the records", () => {
  const weak = strategy({
    strategyId: "sample-15m-second",
    results: results(5),
  })

  it("let signals and bot trading go on sale with one strategy that passed", () => {
    for (const offer of [{}, BOT]) {
      expect(
        saleCheck(record(offer, [weak, strategy()]), RIGHTS, GATES, NOW)
      ).toEqual([])
      expect(saleCheck(record(offer, [weak]), RIGHTS, GATES, NOW)).toEqual([
        "sample-15m-second has live results from 5 trading days, and it needs 30.",
      ])
    }
  })

  it("count for each strategy by itself", () => {
    const offer = { ...FIRST, strategyId: weak.strategyId }
    expect(
      saleCheck(record(offer, [weak, strategy()]), RIGHTS, GATES, NOW)
    ).toHaveLength(1)
  })

  it("have to be there", () => {
    const offer = { ...FIRST, strategyId: "sample-15m-third" }
    expect(saleCheck(record(offer), RIGHTS, GATES, NOW)).toEqual([
      "This strategy has no record of live signals.",
    ])
  })
})
