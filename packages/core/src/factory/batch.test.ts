import { describe, expect, it } from "vitest"

import type { MarketBars } from "../backtest"
import type { Intent } from "../engine"
import { BOT_REACTION } from "../rule"
import { fairMarkets, requestWith, ruleWith } from "../sim/testing"
import { ThinDays, readBatch } from "./batch"
import type { BatchCandidate, ReadBatchInput } from "./batch"
import type { Look, News, Program } from "./program"
import { statedRate, wordAt } from "./reading"
import { ruleProgram } from "./rule-program"

const DAYS = 28
const markets = fairMarkets({
  seed: 21,
  count: DAYS * 96,
  bars: 15,
  stepMs: 60_000,
})
const rule = ruleWith({
  entry: { kind: "leader", pick: "leader" },
  filters: { secondsLeft: { min: 120, max: 600 }, price: { min: 60, max: 90 } },
})
const honest: BatchCandidate = {
  id: "honest",
  orders: "take",
  start: () => ruleProgram(rule, BOT_REACTION),
}
/** Buys the side that it was told has won: only a judge that leaks results could let it live. */
const cheat = (told: readonly MarketBars[]): BatchCandidate => {
  const result = new Map(told.map((one) => [one.ticker, one.result]))
  return {
    id: "cheat",
    orders: "take",
    start: (): Program => {
      const asks = new Map<string, { bid: number; ask: number }>()
      return {
        see: ({ bars }: News) => {
          for (const { ticker, bid, ask } of bars)
            asks.set(ticker, { bid, ask })
        },
        decide({ ticker, position, orders }: Look): Intent[] {
          const { bid, ask } = asks.get(ticker) ?? { bid: 0, ask: 0 }
          if (position.qty !== 0 || orders.length > 0 || !bid || !ask) return []
          const isYes = result.get(ticker) === "yes"
          return [
            {
              kind: "place",
              request: requestWith({
                ticker,
                book: isYes ? "bid" : "ask",
                price: isYes ? ask : bid,
                postOnly: false,
                expiresTs: null,
              }),
            },
          ]
        },
      }
    },
  }
}
const run: Omit<ReadBatchInput, "candidates"> = {
  trades: markets,
  reaction: BOT_REACTION,
  resultWaitMs: 60_000,
  from: 0,
  days: DAYS,
  earlier: 0,
  fakes: 6,
  plants: 2,
  plantSize: 1.5,
  canaryBar: 3.82,
  share: 0.8,
  seed: 1,
  at: 1,
}

describe("a batch of programs", () => {
  const read = readBatch({ ...run, candidates: [honest, cheat(markets)] })

  it("passes what earns and nothing that is worthless", () => {
    expect(Object.fromEntries(read.words)).toEqual({
      honest: "not passed",
      cheat: "passed",
    })
    // A program that knows the results of the real days knows nothing about the copies.
    expect(read.check.fakesPassed).toEqual([])
    expect(read.check.plantsFound).toHaveLength(2)
    // Fakes and plants are no tries: `reading.ts`.
    expect(read.tries).toBe(2)
  })

  it("counts growth and no balance", () => {
    const growth = read.numbers["candidate: cheat"]?.growth
    expect(growth?.percent.seen).toBeGreaterThan(growth!.percent.cautious)
    expect(growth?.percent.cautious).toBeGreaterThan(0)
    // What loses gets no stake, and then nothing grows.
    expect(read.numbers["candidate: honest"]?.growth?.stake).toBe(0)
  })

  it("calls a program broken, and the fakes made of it", () => {
    const broken: BatchCandidate = {
      ...honest,
      start: () => ({
        see: () => undefined,
        decide: () => ["?"] as unknown as Intent[],
      }),
    }
    const { words, check, numbers } = readBatch({
      ...run,
      candidates: [broken],
    })
    expect(words.get("honest")).toBe("broken")
    expect(check.fakesBroken).toHaveLength(4)
    expect(numbers["candidate: honest"]?.stats).toBeUndefined()
  })

  it("calls a program broken that breaks on worthless days alone", () => {
    const known = new Map(markets.map((one) => [one.ticker, one.bid]))
    const picky: BatchCandidate = {
      ...honest,
      start: () => {
        const own = ruleProgram(rule, BOT_REACTION)
        let isReal = true
        return {
          see: (news) => {
            isReal &&= news.bars.every(
              ({ ticker, bar, bid }) => known.get(ticker)?.[bar] === bid
            )
            own.see(news)
          },
          decide: (look) =>
            isReal ? own.decide(look) : (["?"] as unknown as Intent[]),
        }
      },
    }
    const { words, numbers } = readBatch({ ...run, candidates: [picky] })
    expect(numbers["candidate: honest"]?.stats).toBeDefined()
    expect(words.get("honest")).toBe("broken")
  })

  it("runs the canary on a worthless copy, and says so when it was blind", () => {
    const withIndex = (of: (index: Float64Array) => Float64Array) =>
      readBatch({
        ...run,
        candidates: [honest],
        trades: markets.map((one) => ({ ...one, index: of(one.index) })),
      }).check.canary
    // On these very days it would alarm.
    expect(
      withIndex((index) => index.map((value, bar) => index[bar + 1] ?? value))
    ).toBe("quiet")
    expect(withIndex((index) => index.map(() => NaN))).toBe("blind")
  })

  it("holds the fakes to the bar of every item in the batch", () => {
    const fakes = 40
    // Few results cost little beside their luck, so now and then a fake passes the bar of one try.
    const few = ruleWith({
      entry: rule.entry,
      filters: {
        secondsLeft: { min: 240, max: 300 },
        price: { min: 60, max: 64 },
      },
    })
    const seldom: BatchCandidate = {
      ...honest,
      start: () => ruleProgram(few, BOT_REACTION),
    }
    const { check, numbers } = readBatch({
      ...{ ...run, fakes, candidates: [seldom], seed: 6 },
    })
    const passedAt = (tries: number): string[] =>
      Object.entries(numbers).flatMap(([name, { stats }]) =>
        name.startsWith("fake: ") && stats && wordAt(stats, tries) === "passed"
          ? [name.replace(/^fake: (.*) \d+$/, "$1")]
          : []
      )
    const all = 1 + fakes + run.plants
    expect(passedAt(1).length).toBeGreaterThan(passedAt(all).length)
    expect(check.fakesPassed.sort()).toEqual(passedAt(all).sort())
    expect(check.statedRate).toBe(statedRate(all, DAYS))
  })

  it("calls a program broken that buys more in a round than it said, and says so of thin days", () => {
    const greedy = { ...honest, most: 0.5 }
    const { words, numbers } = readBatch({ ...run, candidates: [greedy] })
    expect(words.get("honest")).toBe("broken")
    expect(numbers["candidate: honest"]?.error).toContain("than it said")
    const thin = { ...run, trades: markets.slice(0, 40), candidates: [honest] }
    expect(() => readBatch(thin)).toThrow(ThinDays)
    const other = markets.map((one) => ({ ...one, kind: "other" as const }))
    expect(() =>
      readBatch({ ...run, trades: other, candidates: [honest] })
    ).toThrow(ThinDays)
  })

  it("counts only what opened in the days that are read", () => {
    const from = markets[8 * 96]!.openTs
    const { numbers, moments } = readBatch({
      ...run,
      candidates: [honest],
      from,
      days: 20,
    })
    const first = Number(
      [...moments.get("honest")!].at(0)?.split(" ")[0]?.split("-")[1]
    )
    expect(first).toBeGreaterThanOrEqual(8 * 96)
    expect(numbers["candidate: honest"]?.stats?.days).toBeLessThanOrEqual(21)
  })

  it("reads no few days", () => {
    expect(() =>
      readBatch({ ...run, candidates: [honest], days: 19 })
    ).toThrow()
  })
})
