/**
 * The simulator (`withModelOdds` and the replay) and the judge (`ruleProgram`) score the same numbers at
 * the same moments. Every market, row and model here is made up.
 */
import { describe, expect, it } from "vitest"

import type { BacktestTrade, MarketBars } from "../backtest"
import { runProgram } from "../factory/program"
import type { ToldValues } from "../factory/program"
import { ruleProgram, ruleProgramProblem } from "../factory/rule-program"
import type { RuleModel } from "../factory/rule-program"
import { RAW_SUFFIX } from "../factory/told-numbers"
import { marketsWith } from "../pricing/nightly"
import type { Rule } from "../rule"
import { STANDARD_FEES } from "../risk/account"
import { backtestProblem, factsOf, joinFacts } from "../sim/backtest"
import { showBar } from "../sim/contract-books"
import { replayMarket } from "../sim/replay"
import { NO_EXIT, OPEN, barsFrom, ruleWith, viewWith } from "../sim/testing"
import { createRandom } from "../testing/random"
import { FINE_TAILS } from "../ticks"
import type { SecondRow } from "../variables/seconds"
import { NIGHTLY_BESIDE, withModelOdds, withStakeOdds } from "./bars"
import type { ModelRows } from "./bars"
import { modelHash } from "./model"
import type { VariableModel } from "./model"
import { EXAMPLE, REGISTRY_ID } from "./testing"

const INDEX = "TESTI"
const DELAY = 1_000
const BARS = 15
const MINUTE = 60_000
/** The order of the columns of a made-up runner. The model's are among them, not first. */
const COLUMNS: ModelRows["columns"] = {
  market: ["other_v1", "bid_volume_v1", "spread_v1"],
  index: ["index_move_per_s_5s_v1"],
}
/** The same inputs on our own nightly odds, weighted enough to move them. */
const ENTRY: VariableModel = EXAMPLE
/** It builds on a column in place of our own odds. */
const STAKE: VariableModel = {
  ...EXAMPLE,
  base: { column: "other_v1" },
  form: { ...EXAMPLE.form, intercept: -0.4 },
}
const MODELS: RuleModel[] = [
  { model: ENTRY, index: INDEX },
  { model: STAKE, index: INDEX },
]

const EXITS = { ...NO_EXIT, target: 8, stop: 9, targetStyle: "take" } as const
const KELLY = {
  kind: "kelly",
  fraction: 0.5,
  bankroll: 100,
  cap: null,
} as const
const byModel = {
  kind: "edge",
  minEdge: 2,
  odds: "model",
  numbers: "variables",
  modelVersion: modelHash(ENTRY),
} as const

const ENTRY_RULE = ruleWith({
  entry: byModel,
  exit: EXITS,
  maxEntries: 3,
  cooldown: 60,
})
const STAKE_RULE = ruleWith({
  entry: { kind: "edge", minEdge: 2, odds: "model", numbers: "nightly" },
  exit: EXITS,
  maxEntries: 3,
  size: KELLY,
  stakeModelVersion: modelHash(STAKE),
})
const BOTH_RULE: Rule = { ...ENTRY_RULE, size: KELLY }
BOTH_RULE.stakeModelVersion = modelHash(STAKE)

interface Made {
  markets: MarketBars[]
  rows: SecondRow[]
}

/** Markets one after another whose rows of both kinds come at uneven seconds, some numbers missing. */
function madeUp(seed: number, count: number, perSecond = 0.2): Made {
  const random = createRandom(seed)
  const markets: MarketBars[] = []
  const rows: SecondRow[] = []
  for (let n = 0; n < count; n++) {
    const openTs = OPEN + n * BARS * MINUTE
    const ticker = `${ENTRY.asset}-${n}`
    let mid = 50
    const prices = Array.from({ length: BARS }, () => {
      mid = Math.min(90, Math.max(10, mid + Math.round(random.normal() * 6)))
      return [mid - 1, mid + 1, mid - 3, mid + 3] as const
    })
    const odds = Uint16Array.from(prices, ([bid]) =>
      Math.round(Math.min(95, Math.max(5, bid + 1 + random.normal() * 5)) * 100)
    )
    markets.push(
      barsFrom(prices, {
        ticker,
        openTs,
        odds,
        numbers: "nightly",
        result: random.uniform() < 0.5 ? "yes" : "no",
      })
    )
    const some = (value: number): number | null =>
      random.uniform() < 0.05 ? null : value
    for (let s = 1; s <= BARS * 60; s++) {
      const ts = openTs + s * 1_000
      // Every so often a row lands on the very end of a bar, which that bar may not see.
      if (random.uniform() >= (s % 60 === 0 ? 0.5 : perSecond)) continue
      const spread = some(10 + Math.round(random.normal() * 8))
      const volume = some(1 + random.normal() * 0.4)
      const raw = [some(random.normal() * 0.5), some(500), spread]
      rows.push({
        kind: "market",
        of: ticker,
        ts,
        raw,
        value: [0, volume, spread],
      })
      const move = some(random.normal() * 0.0002)
      rows.push({
        kind: "index",
        of: INDEX,
        ts,
        raw: [move],
        value: [move],
      })
    }
  }
  return { markets, rows }
}

const rowsOf = (rows: readonly SecondRow[]): ModelRows => ({
  registry: REGISTRY_ID,
  columns: COLUMNS,
  rows,
  index: INDEX,
})

/** The same rows as a study tells them to a program: by column name, as the table `second` has them. */
const told = (rows: readonly SecondRow[]): ToldValues[] =>
  rows.map(({ kind, of, ts, raw, value }) => ({
    ts,
    ticker: of,
    registry: REGISTRY_ID,
    values: Object.fromEntries(
      COLUMNS[kind].flatMap((column, i) => [
        [column, value[i] ?? null],
        [column + RAW_SUFFIX, raw[i] ?? null],
      ])
    ),
  }))

/** What the simulator makes of the markets before the rule trades them. */
const marked = (rule: Rule, { markets, rows }: Made): MarketBars[] =>
  markets.map((market) => {
    const staked =
      rule.stakeModelVersion === undefined
        ? market
        : withStakeOdds(market, rowsOf(rows), STAKE)
    return rule.entry.kind === "edge" && rule.entry.numbers === "variables"
      ? withModelOdds(staked, rowsOf(rows), ENTRY)
      : staked
  })

const replayed = (rule: Rule, markets: readonly MarketBars[]) =>
  markets
    .flatMap(
      (market) =>
        replayMarket(market, {
          rule,
          delayMs: DELAY,
          fees: STANDARD_FEES,
          bands: FINE_TAILS,
          trust: [],
          isQuiet: () => false,
        }).trades
    )
    .sort((a, b) => a.exitTs - b.exitTs || a.entryTs - b.entryTs)

/** A program is not asked why it left, so its trades carry no reason worth comparing (`program.test.ts`). */
const plain = (trades: readonly BacktestTrade[]) =>
  trades.map(({ exit: _, ...trade }) => trade)

const judged = (rule: Rule, { markets, rows }: Made) =>
  runProgram(ruleProgram(rule, { delayMs: DELAY, models: MODELS }), {
    trades: markets,
    values: told(rows),
    delayMs: DELAY,
    resultWaitMs: 5_000,
    orders: "take",
  }).trades

describe("the numbers of a bar", () => {
  const [market] = madeUp(1, 1).markets as [MarketBars]
  const end = market.openTs + MINUTE
  const row = (ts: number, spread: number): SecondRow[] => [
    {
      kind: "market",
      of: market.ticker,
      ts,
      raw: [0, 1, spread],
      value: [0, 1, spread],
    },
    { kind: "index", of: INDEX, ts: market.openTs, raw: [0], value: [0] },
  ]
  const first = (rows: readonly SecondRow[]) =>
    withModelOdds(market, rowsOf(rows), ENTRY).odds

  it("are the newest of a second that ended before the bar did", () => {
    const before = first(row(end - 1, 30))
    expect(before[0]).toBeGreaterThan(0)
    const atEnd = first(row(end, 30))
    expect(atEnd[0]).toBe(0)
    expect(atEnd[1]).toBeGreaterThan(0)
  })

  it("are told to a program by the same rule", () => {
    const rule = ruleWith({ entry: { ...byModel, minEdge: 1 }, exit: EXITS })
    const cheap = barsFrom(
      [
        [20, 22],
        [20, 22],
        [20, 22],
      ],
      {
        ticker: market.ticker,
        odds: new Uint16Array(3).fill(9_000),
        numbers: "nightly",
      }
    )
    const entryAt = (ts: number) =>
      judged(rule, { markets: [cheap], rows: row(ts, 30) })[0]?.entryTs
    expect(entryAt(end - 1)).toBe(end + DELAY)
    expect(entryAt(end)).toBe(end + MINUTE + DELAY)
  })
})

describe("the simulator and the judge", () => {
  const made = madeUp(7, 120)

  it.each([
    ["an entry model", ENTRY_RULE],
    ["a stake model", STAKE_RULE],
    ["both", BOTH_RULE],
  ])("buy and sell the same, to the contract, by %s", (_, rule) => {
    const trades = replayed(rule, marked(rule, made))
    expect(trades.length).toBeGreaterThan(40)
    // Sizes differ, so that "to the contract" says something.
    if (rule.size === KELLY)
      expect(new Set(trades.map(({ qty }) => qty)).size).toBeGreaterThan(5)
    expect(plain(judged(rule, made))).toEqual(plain(trades))
  })

  it("buy nothing on a missing number, and still sell what they hold", () => {
    const [market] = made.markets as [MarketBars]
    const cheap = { ...market, ...barsFrom(Array(15).fill([20, 22, 20, 22])) }
    Object.assign(cheap, {
      ticker: market.ticker,
      openTs: market.openTs,
      closeTs: market.closeTs,
      odds: new Uint16Array(15).fill(9_000),
      numbers: "nightly",
    })
    // The price jumps to the target in the third bar, when the model has no odds any more.
    for (let bar = 2; bar < 15; bar++)
      for (const column of ["bid", "ask", "low", "high"] as const)
        cheap[column][bar] =
          column === "ask" || column === "high" ? 4_200 : 4_000
    const at = (ts: number, spread: number | null): SecondRow => ({
      kind: "market",
      of: market.ticker,
      ts,
      raw: [0, 1, spread],
      value: [0, 1, spread],
    })
    const index: SecondRow = {
      kind: "index",
      of: INDEX,
      ts: market.openTs,
      raw: [0],
      value: [0],
    }
    const rows = [
      index,
      at(market.openTs + 1_000, 30),
      at(market.openTs + 90_000, null),
    ]
    const rule = { ...ENTRY_RULE, exit: EXITS }
    const one = { markets: [cheap], rows }
    const trades = replayed(rule, marked(rule, one))
    expect(trades).toMatchObject([{ exit: "target" }])
    expect(plain(judged(rule, one))).toEqual(plain(trades))
    expect(
      judged(rule, {
        markets: [cheap],
        rows: [index, at(market.openTs + 1_000, null)],
      })
    ).toEqual([])
  })
})

describe("a list of rows", () => {
  const made = madeUp(5, 2)
  const [market] = made.markets as [MarketBars]
  const odds = (rows: readonly SecondRow[]) =>
    withModelOdds(market, rowsOf(rows), ENTRY).odds

  it("may come in any order", () => {
    expect(odds([...made.rows].reverse())).toEqual(odds(made.rows))
  })

  it("is read again once rows are pushed to it", () => {
    const end = market.openTs + 5 * MINUTE
    const rows = made.rows.filter(({ ts }) => ts < end)
    const before = odds(rows)
    rows.push(...made.rows.filter(({ ts }) => ts >= end))
    expect(odds(rows)).toEqual(odds(made.rows))
    expect(odds(rows)).not.toEqual(before)
  })
})

describe("a model on the nightly odds and a market that has them beside its own", () => {
  const made = madeUp(5, 2)
  const both = made.markets.map((market): MarketBars => ({
    ...market,
    numbers: undefined,
    nightly: {
      odds: market.odds,
      expectedMove: market.expectedMove,
      lastWindowSd: market.lastWindowSd,
    },
  }))

  it("is refused in words, by the simulator and by the judge", () => {
    const [market] = both as [MarketBars]
    expect(() => withModelOdds(market, rowsOf(made.rows), ENTRY)).toThrow(
      NIGHTLY_BESIDE
    )
    expect(() => judged(ENTRY_RULE, { ...made, markets: both })).toThrow(
      NIGHTLY_BESIDE
    )
  })

  it("trades once the nightly ones are in their place, the same in both", () => {
    const more = madeUp(7, 40)
    const markets = more.markets.map((market): MarketBars => ({
      ...market,
      nightly: {
        odds: market.odds,
        expectedMove: market.expectedMove,
        lastWindowSd: market.lastWindowSd,
      },
    }))
    const one = { ...more, markets: marketsWith("nightly", markets) }
    const trades = replayed(ENTRY_RULE, marked(ENTRY_RULE, one))
    expect(trades.length).toBeGreaterThan(10)
    expect(plain(judged(ENTRY_RULE, one))).toEqual(plain(trades))
  })
})

const SIDE = {
  dataset: { id: "test", version: "1", lockedFrom: Infinity },
  locked: false,
}

describe("what the facts of markets say about a model's odds", () => {
  const made = madeUp(3, 2)
  const rows = rowsOf(made.rows)
  const [market] = made.markets as [MarketBars]
  const marks = withModelOdds(market, rows, ENTRY)

  it("is that the rule's own model marked one of them, on whichever day", () => {
    const other = withModelOdds(market, rows, STAKE)
    expect(backtestProblem(ENTRY_RULE, [other])).toContain("model over")
    const input = { rule: ENTRY_RULE, ...SIDE }
    const days = [factsOf(input, [marks]), factsOf(input, [market])]
    expect(joinFacts(days).hasEntryModel).toBe(true)
    expect(joinFacts([...days].reverse()).hasEntryModel).toBe(true)
    const staking = { rule: STAKE_RULE, ...SIDE }
    const staked = factsOf(staking, [withStakeOdds(market, rows, STAKE)])
    expect(joinFacts([staked, factsOf(staking, [market])]).hasStakeModel).toBe(
      true
    )
  })
})

describe("a bar without odds of the stake's model", () => {
  it("has none, whatever the bar before it had", () => {
    const [market] = madeUp(1, 1).markets as [MarketBars]
    const odds = new Uint16Array(BARS)
    odds[0] = 7_000
    const bars = {
      ...market,
      stakeOdds: { modelVersion: modelHash(STAKE), odds },
    }
    const view = viewWith()
    const show = (bar: number) => {
      const settings = { trust: [], isQuiet: () => false }
      showBar(view, bars, settings, { ts: market.openTs, bar }, true)
      return view.stakeOdds
    }
    expect(show(0)?.odds).toBe(0.7)
    expect(show(1)).toBeNull()
  })
})

describe("odds that are not this model's", () => {
  const made = madeUp(3, 4)
  const rows = rowsOf(made.rows)
  const [market] = made.markets as [MarketBars]
  const own = withModelOdds(market, rows, ENTRY)
  const other = withModelOdds(market, rows, STAKE)
  const staked = withStakeOdds(market, rows, STAKE)
  const hash = modelHash(ENTRY)
  const isNone = (odds: Uint16Array) => odds.every((one) => one === 0)

  it("are none to a rule that names it", () => {
    expect(isNone(own.odds)).toBe(false)
    expect(marketsWith("variables", [own], hash)[0]).toBe(own)
    for (const strange of [market, other, staked]) {
      const [seen] = marketsWith("variables", [strange], hash)
      expect(seen && isNone(seen.odds)).toBe(true)
    }
    for (const numbers of [undefined, "nightly", "package"] as const) {
      const [seen] = marketsWith(numbers, [own])
      expect(seen?.modelVersion).toBeUndefined()
      expect(seen && isNone(seen.odds)).toBe(true)
    }
    expect(replayed(ENTRY_RULE, [other, market])).not.toEqual([])
    expect(
      replayed(ENTRY_RULE, marketsWith("variables", [other, market], hash))
    ).toEqual([])
  })

  it("so a backtest takes markets with the right marks alone", () => {
    expect(backtestProblem(ENTRY_RULE, [own])).toBeNull()
    expect(backtestProblem(STAKE_RULE, [staked])).toBeNull()
    expect(
      backtestProblem(BOTH_RULE, [withModelOdds(staked, rows, ENTRY)])
    ).toBeNull()
    for (const [rule, some] of [
      [ENTRY_RULE, market],
      [ENTRY_RULE, other],
      [STAKE_RULE, market],
      [STAKE_RULE, withStakeOdds(market, rows, ENTRY)],
      [BOTH_RULE, own],
      [BOTH_RULE, staked],
    ] as const)
      expect(backtestProblem(rule, [some])).toContain("model over variables")
  })

  it("come of another series, another registry or other numbers", () => {
    const ticker = "KXELSE-1"
    const elsewhere = rowsOf(
      made.rows.map((row) =>
        row.of === market.ticker ? { ...row, of: ticker } : row
      )
    )
    expect(
      isNone(withModelOdds({ ...market, ticker }, elsewhere, ENTRY).odds)
    ).toBe(true)
    expect(
      isNone(withModelOdds(market, { ...rows, registry: "x" }, ENTRY).odds)
    ).toBe(true)
    // Fitted on the nightly odds, and the market has the fixed ones.
    expect(
      isNone(withModelOdds({ ...market, numbers: undefined }, rows, ENTRY).odds)
    ).toBe(true)
    expect(() => withStakeOdds(own, rows, ENTRY)).toThrow("first")
    const values = told(made.rows)
    for (const changes of [{ registry: "x" }, { registry: undefined }])
      expect(
        runProgram(
          ruleProgram(ENTRY_RULE, { delayMs: DELAY, models: MODELS }),
          {
            trades: made.markets,
            values: values.map((row) => ({ ...row, ...changes })),
            delayMs: DELAY,
            resultWaitMs: 5_000,
            orders: "take",
          }
        ).trades
      ).toEqual([])
    expect(
      judged(ENTRY_RULE, {
        ...made,
        markets: made.markets.map((one) => ({ ...one, numbers: undefined })),
      })
    ).toEqual([])
  })

  it("and a program is not made without the model or its index", () => {
    expect(ruleProgramProblem(BOTH_RULE, MODELS)).toBeNull()
    for (const [rule, models] of [
      [ENTRY_RULE, []],
      [ENTRY_RULE, MODELS.slice(1)],
      [STAKE_RULE, MODELS.slice(0, 1)],
      [BOTH_RULE, MODELS.slice(0, 1)],
    ] as const)
      expect(() => ruleProgram(rule, { delayMs: DELAY, models })).toThrow(
        "model over variables"
      )
    expect(
      ruleProgramProblem(ENTRY_RULE, [{ model: ENTRY, index: null }])
    ).toContain("none is named")
  })
})
