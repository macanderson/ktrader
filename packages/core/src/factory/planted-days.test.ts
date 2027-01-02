import { describe, expect, it } from "vitest"

import type { MarketBars } from "../backtest"
import type { Rule } from "../rule"
import { BOT_REACTION } from "../rule"
import { replayRun } from "../sim/backtest"
import { fairMarkets, ruleWith } from "../sim/testing"
import {
  costFreeMarkets,
  daysWithEdge,
  plantProblem,
  worthlessDays,
} from "./planted-days"
import type { PlantInput } from "./planted-days"

/** Made-up days of 15-minute markets, one price a minute. */
const DAYS = 20
const fair = fairMarkets({
  seed: 7,
  count: DAYS * 96,
  bars: 15,
  stepMs: 60_000,
})

/** The favourite ten minutes in, at 60 to 90 cents. */
const favourite = ruleWith({
  entry: { kind: "leader", pick: "leader" },
  filters: { secondsLeft: { min: 120, max: 300 }, price: { min: 60, max: 90 } },
})
const follower = ruleWith({
  entry: { kind: "price_move", move: 3, seconds: 60, stance: "follow" },
})

const run = (
  rule: Rule,
  markets: readonly MarketBars[] = fair
): PlantInput => ({
  rule,
  markets,
  reaction: BOT_REACTION,
  dataset: { id: "made-up", version: "1", lockedFrom: Infinity },
  locked: false,
  tried: 1,
})

/** What the rule makes on each contract over many copies, in cents, and its standard error with a copy as one observation. */
function earns(
  rule: Rule,
  copies: readonly (readonly MarketBars[])[]
): { net: number; error: number; fee: number } {
  let fees = 0
  let qty = 0
  const nets = copies.map((markets) => {
    const { trades } = replayRun(run(rule, markets))
    const size = trades.reduce((sum, one) => sum + one.qty, 0)
    fees += trades.reduce((sum, one) => sum + one.fees, 0)
    qty += size
    return trades.reduce((sum, one) => sum + one.pnl, 0) / size / 100
  })
  const net = nets.reduce((sum, one) => sum + one, 0) / nets.length
  const spread = nets.reduce((sum, one) => sum + (one - net) ** 2, 0)
  const error = Math.sqrt(spread / (nets.length - 1) / nets.length)
  return { net, error, fee: fees / qty / 100 }
}

const seeds = Array.from({ length: 16 }, (_, at) => at + 1)

/** Days with a large real edge: whoever is ahead late wins far more often than the price says, and the price keeps going where it went. */
const generous = fair.map((market): MarketBars => {
  const late = (market.bid[10] ?? 0) + (market.ask[10] ?? 0)
  return { ...market, result: late > 10_000 ? "yes" : "no" }
})

describe("worthless days", () => {
  it("leave a rule its costs and nothing else, whatever it earned on the real days", () => {
    const real = earns(favourite, [generous, generous])
    expect(real.net).toBeGreaterThan(5)
    for (const rule of [favourite, follower]) {
      const copies = seeds.map((seed) =>
        worthlessDays(run(rule, generous), seed)
      )
      const { net, error, fee } = earns(rule, copies)
      expect(error).toBeLessThan(0.7)
      // Half the spread of a cent is lost with the fee, and up to half a cent more by rounding to a price that exists.
      expect(net).toBeLessThan(-fee + 3 * error)
      expect(net).toBeGreaterThan(-fee - 1 - 3 * error)
    }
  })

  it("keep the size of every move, and coins that moved as one still do", () => {
    const twin = fair.map((one) => ({ ...one, ticker: `TWIN-${one.ticker}` }))
    const copies = worthlessDays(run(favourite, [...fair, ...twin]), 3)
    const [a, b] = [copies.slice(0, fair.length), copies.slice(fair.length)]
    expect(b.map(({ bid, result }) => ({ bid, result }))).toEqual(
      a.map(({ bid, result }) => ({ bid, result }))
    )
    const real = fair[5]!
    const copy = a[5]!
    for (let bar = 1; bar < 15; bar++) {
      const step = (from: Float64Array): number =>
        Math.abs(Math.log(from[bar]! / from[bar - 1]!))
      expect(step(copy.index)).toBeCloseTo(step(real.index), 9)
    }
    expect(copy.index).not.toEqual(real.index)
  })

  it("are the same for the same seed, others for another, and leave the real days alone", () => {
    const before = JSON.stringify(fair[0])
    const one = worthlessDays(run(favourite), 1)
    expect(worthlessDays(run(favourite), 1)).toEqual(one)
    expect(worthlessDays(run(favourite), 2)).not.toEqual(one)
    expect(JSON.stringify(fair[0])).toBe(before)
  })
})

describe("days without an edge and without costs", () => {
  it("sell at the fair price, and offer nothing that is certain", () => {
    const copy = costFreeMarkets(generous, 4)
    expect(copy).toEqual(costFreeMarkets(generous, 4))
    let buys = 0
    let profit = 0
    const byMarket = copy.map(({ bid, ask, result }) => {
      bid.forEach((one, bar) => {
        const offer = ask[bar] ?? 0
        expect(offer === 0 || offer === one + 1).toBe(true)
        expect(offer).toBeLessThan(10_000)
      })
      const price = ask[10] ?? 0
      if (price === 0) return 0
      buys++
      const made = (result === "yes" ? 10_000 : 0) - price
      profit += made
      return made
    })
    const spread = Math.sqrt(byMarket.reduce((sum, one) => sum + one ** 2, 0))
    expect(buys).toBeGreaterThan(1_000)
    expect(Math.abs(profit)).toBeLessThan(3 * spread)
  })
})

describe("days with an edge", () => {
  it("give the rule its edge after all costs, and to no other rule", () => {
    for (const edge of [300, 600]) {
      const copies = seeds.map((seed) =>
        daysWithEdge(run(favourite, generous), edge, seed)
      )
      const { net, error } = earns(favourite, copies)
      expect(error).toBeLessThan(0.7)
      expect(Math.abs(net - edge / 100)).toBeLessThan(3 * error)
    }
    const copies = seeds.map((seed) => daysWithEdge(run(favourite), 300, seed))
    const underdog = {
      ...favourite,
      entry: { kind: "leader", pick: "trailer" },
    } as Rule
    expect(
      earns(
        {
          ...underdog,
          filters: { ...favourite.filters, price: { min: 10, max: 40 } },
        },
        copies
      ).net
    ).toBeLessThan(-3)
  })

  it("refuse an edge that the price has no room for, and a rule that buys nothing", () => {
    expect(() => daysWithEdge(run(favourite), 5_000, 1)).toThrow(
      /nothing that dear/
    )
    const never = ruleWith({ filters: { maxSpread: 0.1 } })
    expect(() => daysWithEdge(run(never), 300, 1)).toThrow(/buys nothing/)
  })
})

it("refuses a rule of which nobody can say what it earns in a copy", () => {
  const waits = ruleWith({
    order: { kind: "wait", offset: 0, cancelAfter: 60, cancelOnMove: null },
  })
  expect(plantProblem(waits, { withEdge: false })).toMatch(/orders wait/)
  expect(() => worthlessDays(run(waits), 1)).toThrow(/cannot be planted/)
  const sells = ruleWith({ exit: { stop: 5 } })
  expect(plantProblem(sells, { withEdge: false })).toBeNull()
  expect(plantProblem(sells, { withEdge: true })).toMatch(/before the result/)
  const target = ruleWith({ exit: { target: 5 } })
  expect(plantProblem(target, { withEdge: false })).toMatch(
    /profit target waits/
  )
  const learns = ruleWith({
    entry: { kind: "edge", minEdge: 1, odds: "blended" },
  })
  expect(plantProblem(learns, { withEdge: true })).toMatch(/results before/)
})
