import { describe, expect, it } from "vitest"

import type { MarketBars } from "../backtest"
import { BOT_REACTION } from "../rule"
import { runBacktest } from "../sim/backtest"
import { fairMarkets, ruleWith } from "../sim/testing"
import { triesBar, verdictAfterTries } from "../tries"
import { checkBatch, makeBatch, reviewChecks } from "./planted-batch"
import type { Batch, BatchItem, PlantCheck, Word } from "./planted-batch"

const markets = fairMarkets({
  seed: 11,
  count: 40 * 96,
  bars: 15,
  stepMs: 60_000,
})
const favourite = ruleWith({
  entry: { kind: "leader", pick: "leader" },
  filters: { secondsLeft: { min: 120, max: 300 }, price: { min: 60, max: 90 } },
})
const run = {
  markets,
  reaction: BOT_REACTION,
  dataset: { id: "made-up", version: "1", lockedFrom: Infinity },
  locked: false,
}
/** Numbers of this test only. The search's own are settings of whoever makes a batch. */
const batchOf = (seed: number): Batch =>
  makeBatch({
    ...run,
    candidates: [
      { id: "idea-1", rule: favourite },
      {
        id: "idea-2",
        rule: ruleWith({ entry: { kind: "always", side: "yes" } }),
      },
    ],
    fakes: 5,
    plants: [{ name: "favourite +6", rule: favourite, edge: 600 }],
    seed,
  })

type Lab = (item: BatchItem) => readonly MarketBars[]
type Judge = (item: BatchItem, tried: number) => Word

const honestLab: Lab = ({ markets: days }) => days
/** Every minute of the index and of our odds carries the stamp of the minute before. The quotes are right. */
const leakingLab: Lab = ({ markets: days }) =>
  days.map((market) => {
    const early = <T extends Uint16Array | Float64Array>(column: T): T =>
      column.map((value, bar) => column[bar + 1] ?? value) as T
    return { ...market, index: early(market.index), odds: early(market.odds) }
  })

/** A stand-in for the first reading: the verdict of the backtest, with a bar for every item of the batch. */
const barJudge =
  (lab: Lab): Judge =>
  (item, tried) => {
    const { all, verdict } = runBacktest({
      ...run,
      rule: item.rule,
      markets: lab(item),
      tried,
    })
    return verdictAfterTries(verdict, triesBar(all, tried)) === "promising"
      ? "passed"
      : "not passed"
  }
const read = ({ items, key }: Batch, judge: Judge, at = 1): PlantCheck =>
  checkBatch(
    key,
    new Map(items.map((item) => [item.id, judge(item, items.length)])),
    {
      at,
      statedRate: 0.05,
    }
  )
const settings = { misses: 2 }

describe("one batch", () => {
  it("passes an honest lab with a judge that counts its tries: the plant is found and no fake", () => {
    for (const seed of [1, 2, 3]) {
      const check = read(batchOf(seed), barJudge(honestLab))
      expect(check).toMatchObject({
        fakes: 5,
        fakesPassed: [],
        plantsMissed: [],
        plantsFound: ["favourite +6"],
      })
      expect(reviewChecks([check], settings)).toEqual({
        inDoubt: [],
        firstReading: "on",
        offAt: null,
      })
    }
  })

  it("catches a judge that lets everything through", () => {
    const review = reviewChecks([read(batchOf(1), () => "passed")], settings)
    expect(review.inDoubt).toMatchObject([{ after: null, before: null }])
    expect(review.firstReading).toBe("off")
  })

  it("catches a lab that leaks one minute of the future, with a judge that is right", () => {
    for (const seed of [1, 2, 3]) {
      const check = read(batchOf(seed), barJudge(leakingLab))
      expect(check.fakesPassed).toContain("follow the index")
      expect(reviewChecks([check], settings).inDoubt).toHaveLength(1)
    }
  })

  it("does not say which items are planted", () => {
    const { items, key } = batchOf(1)
    expect(items.map(({ id }) => id)).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
    ])
    expect(key.map(({ id }) => id)).toEqual(items.map(({ id }) => id))
    for (const item of items) {
      expect(Object.keys(item)).toEqual(["id", "rule", "markets"])
      expect(item.markets.map(({ ticker }) => ticker)).toEqual(
        markets.map(({ ticker }) => ticker)
      )
      expect(Object.keys(item.markets[0]!).sort()).toEqual(
        Object.keys(markets[0]!).sort()
      )
    }
    const places = [1, 2, 3, 4].map((seed) =>
      batchOf(seed).key.findIndex(({ kind }) => kind === "plant")
    )
    expect(new Set(places).size).toBeGreaterThan(1)
    expect(batchOf(1)).toEqual({ items, key })
  })

  it("is not made without both kinds, and not opened without every word", () => {
    const input = {
      ...run,
      candidates: [],
      plants: [{ name: "p", rule: favourite, edge: 600 }],
      seed: 1,
    }
    expect(() => makeBatch({ ...input, fakes: 1 })).toThrow(/two fakes/)
    expect(() => makeBatch({ ...input, fakes: 2, plants: [] })).toThrow(
      /one plant/
    )
    expect(makeBatch({ ...input, fakes: 5 }).key).toHaveLength(6)
    expect(() =>
      checkBatch([{ id: "1", kind: "fake", name: "f" }], new Map(), {
        at: 1,
        statedRate: 0,
      })
    ).toThrow(/no word/)
  })
})

describe("all checks of a judge", () => {
  const check = (
    at: number,
    changes: Partial<PlantCheck> = {}
  ): PlantCheck => ({
    at,
    statedRate: 0.1,
    fakes: 20,
    fakesPassed: [],
    fakesBroken: [],
    plantsFound: ["a", "b"],
    plantsMissed: [],
    ...changes,
  })
  const missedA = { plantsFound: ["b"], plantsMissed: ["a"] }

  it("put results in doubt from the last good check to the next one when a fake passes, and switch off when more pass than luck explains", () => {
    // Two of twenty are what it says of itself.
    const three = { fakesPassed: ["f", "g", "h"] }
    const lucky = [check(1, { fakesPassed: ["f", "g"] }), check(2)]
    expect(reviewChecks(lucky, settings)).toMatchObject({
      inDoubt: [{ after: null, before: 2 }],
      firstReading: "on",
      offAt: null,
    })
    const more = [check(1, three)]
    expect(reviewChecks(more, settings).firstReading).toBe("off")
    const review = reviewChecks(
      [
        check(1),
        check(2, { fakesPassed: ["f", "g", "h", "i", "j"] }),
        check(3),
      ],
      settings
    )
    expect(review).toEqual({
      inDoubt: [
        {
          after: 1,
          before: 3,
          why: ["f", "g", "h", "i", "j"].map(
            (name) => `The fake "${name}" passed.`
          ),
        },
      ],
      firstReading: "off",
      offAt: 2,
    })
  })

  it("switch the first reading off for good at the first alarm of the canary", () => {
    const early = check(2, { canary: "alarm" })
    expect(reviewChecks([check(1), early, check(3)], settings)).toEqual({
      inDoubt: [
        { after: 1, before: 3, why: ["The canary found the lab early."] },
      ],
      firstReading: "off",
      offAt: 2,
    })
  })

  it("do not take a batch for good that the canary could not look at", () => {
    const passed = check(2, { fakesPassed: ["f"] })
    const blind = check(3, { canary: "blind" })
    expect(
      reviewChecks([check(1), passed, blind], settings).inDoubt
    ).toMatchObject([{ after: 1, before: null }])
    expect(
      reviewChecks([check(1), blind, check(4)], settings).inDoubt
    ).toMatchObject([{ after: 1, before: 4 }])
  })

  it("doubt when a plant is missed again", () => {
    const once = [check(1), check(2, missedA)]
    expect(reviewChecks(once, settings)).toEqual({
      inDoubt: [],
      firstReading: "on",
      offAt: null,
    })
    expect(reviewChecks([...once, check(3)], settings)).toEqual({
      inDoubt: [],
      firstReading: "on",
      offAt: null,
    })
    // The check at 2 was not good, so the doubt reaches back to 1.
    const twice = reviewChecks([...once, check(3, missedA)], settings)
    expect(twice.inDoubt).toEqual([
      { after: 1, before: null, why: ['The plant "a" was missed 2 times.'] },
    ])
    // Another plant missed is another first miss, and leaving the plant out does not make a check good.
    const other = check(3, { plantsFound: [], plantsMissed: ["b"] })
    expect(reviewChecks([...once, other], settings)).toEqual({
      inDoubt: [],
      firstReading: "on",
      offAt: null,
    })
  })

  it("catch a judge that lets nothing through at the second one", () => {
    const refuses = (at: number): PlantCheck =>
      read(batchOf(at), () => "not passed", at)
    expect(reviewChecks([refuses(1)], settings).inDoubt).toEqual([])
    expect(
      reviewChecks([refuses(1), refuses(2)], settings).inDoubt
    ).toHaveLength(1)
  })

  it("switch the first reading off, for good, when fakes pass more often than the judge says", () => {
    const two = { fakesPassed: ["f", "g"] }
    expect(reviewChecks([check(1, two)], settings).firstReading).toBe("on")
    const over = [check(1, two), check(2, { fakesPassed: ["f", "g", "h"] })]
    expect(reviewChecks(over, settings).firstReading).toBe("off")
    expect(
      reviewChecks([...over, check(3), check(4)], settings).firstReading
    ).toBe("off")
  })

  it("allow for luck as it grows with the number of fakes", () => {
    const four = { fakesPassed: ["f", "g", "h", "i"] }
    const isOn = (margin: number, count: number): boolean =>
      reviewChecks(
        Array.from({ length: count }, (_, at) => check(at, four)),
        { ...settings, margin }
      ).firstReading === "on"
    // Two expected and four passed is 1.4 roots away, and twice as often is twice as far after four checks.
    expect(isOn(1.5, 1)).toBe(true)
    expect(isOn(1.5, 4)).toBe(false)
    expect(isOn(3, 4)).toBe(true)
  })

  it("count a broken fake neither as read nor as good", () => {
    const review = reviewChecks(
      [
        check(1),
        check(2, { fakes: 19, fakesBroken: ["f"] }),
        check(3, { fakesPassed: ["f", "g", "h", "i", "j"] }),
      ],
      settings
    )
    expect(review.inDoubt[0]).toMatchObject({ after: 1 })
  })

  it("are read in the order of time", () => {
    expect(() => reviewChecks([check(2), check(1)], settings)).toThrow(
      /order of time/
    )
  })
})
