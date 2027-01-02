import { describe, expect, it } from "vitest"

import { market, OPEN } from "../flow/testing"
import type { SavedPick } from "../journal"
import type { Side } from "../market"
import { planOf } from "../plan"
import { buildPrediction } from "../records/prediction"
import { createRandom } from "../testing/random"
import { finishOdds, scorePicks } from "./picks"
import type { SettledPick } from "./picks"

const MINUTE = 60_000
/** Windows per day. */
const DAY = 96

const PICK: SavedPick = {
  finish: "yes",
  side: "yes",
  buyUpTo: 5_000,
  sellFrom: null,
  confidence: "unproven",
}

/** The pick of one window, made with five minutes left. The side is on offer at 48¢ a minute later. */
function settled(
  window: number,
  result: Side,
  {
    pick,
    ...over
  }: Partial<Omit<SettledPick, "pick">> & {
    pick?: Partial<SavedPick>
  } = {}
): SettledPick {
  const closeTs = OPEN + (window + 1) * 15 * MINUTE
  const ts = closeTs - 5 * MINUTE
  return {
    ticker: `W${window}`,
    ts,
    closeTs,
    settledTs: closeTs + MINUTE,
    model: 0.6,
    blended: 0.55,
    pick: { ...PICK, ...pick },
    result,
    quotes: [{ ts: ts + MINUTE, bid: 4_700, ask: 4_800 }],
    ...over,
  }
}

const scored = (picks: readonly SettledPick[]) => {
  const record = scorePicks(picks)
  if (!record) throw new Error("nothing was scored")
  return record
}

/** What one contract bought at 50¢ makes after a fee of 1.75¢. */
const WON = 4_825
const LOST = -5_175

describe("how often the likely finish was right", () => {
  it("counts the finish and not the side to buy, against the odds that were given", () => {
    const { all } = scored([
      settled(0, "yes"),
      settled(1, "yes", { pick: { side: "no" } }),
      settled(DAY, "no"),
      settled(DAY + 1, "no", { pick: { finish: "no" }, model: 0.2 }),
    ])
    expect(all).toMatchObject({ contracts: 4, days: 2, right: 0.75 })
    expect(all.expected).toBeCloseTo((0.6 + 0.6 + 0.6 + 0.8) / 4, 12)
    // Two days say next to nothing, and the interval says so.
    expect(all.low).toBeLessThan(0.1)
    expect(all.high).toBeGreaterThan(0.95)
    expect(all.hasEnough).toBe(false)
  })

  it("splits them by confidence, the strongest first", () => {
    const of = (confidence: SavedPick["confidence"]) => ({
      pick: { confidence },
    })
    const { all, lines } = scored([
      settled(0, "no", of("against")),
      settled(1, "yes", of("unproven")),
      settled(2, "no", of("unproven")),
      settled(3, "yes", of("backed")),
    ])
    expect(
      lines.map(({ confidence, contracts, right }) => [
        confidence,
        contracts,
        right,
      ])
    ).toEqual([
      ["backed", 1, 1],
      ["unproven", 2, 0.5],
      ["against", 1, 0],
    ])
    expect(all).toMatchObject({ confidence: null, contracts: 4, right: 0.5 })
  })

  it("counts a contract once, by its earliest pick, however many minutes there are", () => {
    const early = settled(0, "yes")
    const late = settled(0, "yes", {
      ts: early.ts + MINUTE,
      pick: { finish: "no" },
    })
    for (const picks of [
      [early, late],
      [late, early],
    ])
      expect(scored(picks).all).toMatchObject({ contracts: 1, right: 1 })
  })

  it("claims nothing after one day, however good it was", () => {
    const picks = Array.from({ length: 30 }, (_, i) => settled(i, "yes"))
    expect(scored(picks).all).toMatchObject({
      right: 1,
      days: 1,
      low: 0,
      high: 1,
      hasEnough: false,
      buying: { made: WON, margin: null, hasEnough: false },
    })
  })

  it("has enough with a hundred contracts on twenty days, and not before", () => {
    const over = (contracts: number, days: number) =>
      scored(
        Array.from({ length: contracts }, (_, i) =>
          settled((i % days) * DAY + Math.floor(i / days), "yes")
        )
      ).all
    expect(over(100, 20)).toMatchObject({
      hasEnough: true,
      buying: { hasEnough: true },
    })
    expect(over(99, 20)).toMatchObject({
      hasEnough: false,
      buying: { hasEnough: false },
    })
    expect(over(100, 19)).toMatchObject({
      hasEnough: false,
      // The same win every time leaves no margin at all, which proves nothing yet.
      buying: { margin: 0, hasEnough: false },
    })
  })

  it("is null when nothing has settled", () => {
    expect(scorePicks([])).toBeNull()
  })
})

describe("what buying at the price would have made", () => {
  const bought = (over: Parameters<typeof settled>[2], result: Side = "yes") =>
    scored([settled(0, result, over)]).all.buying
  const after = (minutes: number, bid: number | null, ask: number | null) => ({
    ts: settled(0, "yes").ts + minutes * MINUTE,
    bid,
    ask,
  })

  it("pays the price the pick named and the fee, and holds to the result", () => {
    const { buying } = scored([
      settled(0, "yes"),
      settled(1, "no"),
      settled(DAY, "yes"),
    ]).all
    expect(buying).toMatchObject({ priced: 3, bought: 3, days: 2 })
    expect(buying.made).toBeCloseTo((2 * WON + LOST) / 3, 9)
    // The first day is 3,333 below the average in all, the second as much above.
    const error = (Math.sqrt(2 * 2) * (10_000 / 3)) / 3
    expect(buying.margin).toBeCloseTo(12.70620474 * error, 4)
  })

  it("buys only what was on offer at that price or less", () => {
    const at = (ask: number | null) =>
      bought({ quotes: [after(1, 4_000, ask)] })
    expect(at(5_000)).toMatchObject({ priced: 1, bought: 1, made: WON })
    expect(at(5_100)).toEqual({
      priced: 1,
      bought: 0,
      days: 0,
      made: null,
      margin: null,
      hasEnough: false,
    })
    expect(at(null).bought).toBe(0)
    expect(bought({ quotes: [] }).bought).toBe(0)
    // One good minute is enough.
    const quotes = [after(1, 6_000, 6_100), after(2, 4_900, 5_000)]
    expect(bought({ quotes }).bought).toBe(1)
  })

  it("buys NO from whoever bids for YES", () => {
    const no = { side: "no", finish: "no" } as const
    const at = (bid: number | null, result: Side) =>
      bought({ pick: no, quotes: [after(1, bid, 9_900)] }, result)
    expect(at(5_000, "no").made).toBe(WON)
    expect(at(5_000, "yes").made).toBe(LOST)
    expect(at(4_900, "no").bought).toBe(0)
    expect(at(null, "no").bought).toBe(0)
  })

  it("does not count a pick that named no price", () => {
    expect(bought({ pick: { buyUpTo: null } })).toMatchObject({
      priced: 0,
      bought: 0,
      made: null,
    })
  })
})

describe("no look-ahead", () => {
  const { ts, closeTs } = settled(0, "yes")
  const cheap = (at: number) => ({ ts: at, bid: 100, ask: 200 })

  it("buys nothing at a price from before the pick, from its own moment or from after the close", () => {
    const outside = [ts - MINUTE, ts, closeTs, closeTs + MINUTE].map(cheap)
    const { buying } = scored([settled(0, "yes", { quotes: outside })]).all
    expect(buying).toMatchObject({ priced: 1, bought: 0 })
    for (const inside of [ts + 1, closeTs - 1])
      expect(
        scored([settled(0, "yes", { quotes: [cheap(inside)] })]).all.buying
          .bought
      ).toBe(1)
  })

  it("leaves out a pick made when the contract had closed, and a result from before that", () => {
    expect(scorePicks([settled(0, "yes", { ts: closeTs })])).toBeNull()
    expect(
      scorePicks([settled(0, "yes", { settledTs: closeTs - 1 })])
    ).toBeNull()
    expect(
      scorePicks([settled(0, "yes", { settledTs: closeTs })])
    ).not.toBeNull()
  })
})

describe("finishOdds", () => {
  it("are the odds that were on the card, worked out from what is saved", () => {
    const random = createRandom(7)
    const spec = market()
    const now = spec.openTs + 10 * MINUTE
    const seen = new Set<string>()
    for (let i = 0; i < 2_000; i++) {
      const bid = Math.round(random.uniform() * 97) * 100
      const quote =
        random.uniform() < 0.1
          ? null
          : {
              ticker: spec.ticker,
              ts: now,
              bid,
              bidQty: 100,
              ask: bid + 200,
              askQty: 100,
              last: null,
            }
      const yes = random.uniform()
      const kalshi = quote && (quote.bid + quote.ask) / 20_000
      const modelWeight = kalshi === null ? 0 : ([-0.2, 0, 0.3, 1][i % 4] ?? 0)
      // As in the engine: without Kalshi's price nothing is combined.
      const blended =
        kalshi === null ? null : kalshi + modelWeight * (yes - kalshi)
      const plan = planOf({
        now,
        spec,
        quote,
        fair: { ticker: spec.ticker, ts: now, yes, expected: 1, sd: 1, z: 0 },
        blended,
        modelWeight,
        oddsError: random.uniform() < 0.2 ? null : 0.05 * random.uniform(),
      })
      const made = buildPrediction({
        spec,
        score: {
          ticker: spec.ticker,
          ts: now,
          model: yes,
          market: kalshi,
          blended,
          modelWeight,
          edgeYes: null,
          edgeNo: null,
          verdict: { kind: "wait", reason: "fair_price" },
        },
        quote,
        plan,
        spot: null,
        index: { value: 50_000, source: "estimate" },
        features: [],
        featureVersion: 1,
        modelVersion: "test",
      })
      if (!plan || !made?.pick || made.blended === null)
        throw new Error("no pick")
      seen.add(made.pick.confidence)
      expect(
        finishOdds({ pick: made.pick, model: yes, blended: made.blended })
      ).toBeCloseTo(plan.finishOdds, 12)
    }
    expect([...seen].sort()).toEqual([
      "against",
      "backed",
      "margin",
      "unknown",
      "unproven",
    ])
  })
})
