/** An account that trades a rule whose stake goes by a model over variables. */
import { describe, expect, it, vi } from "vitest"

import { DEFAULT_ACCOUNT } from "../account"
import type { MarketBars } from "../backtest"
import type { MoneySizing } from "../money"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { createRandom } from "../math/random"
import { STANDARD_FEES } from "../risk/account"
import { EVERY_MINUTE } from "../rules/learned-odds"
import { FINE_TAILS } from "../ticks"
import { DOLLAR } from "../units"
import { playSetAccount } from "./account"
import { runBacktest } from "./backtest"
import type * as DayBook from "./day-book"
import { startMarket } from "./replay"
import { barsFrom, ruleWith } from "./testing"

/** The asks that the account has written down, and the limits of the orders that it did not send. */
const asks = vi.hoisted(() => ({ count: 0, unsent: [] as number[] }))
vi.mock("./day-book", async (original) => {
  const real = await original<typeof DayBook>()
  return {
    ...real,
    dayBook: (...given: Parameters<typeof real.dayBook>) => {
      const book = real.dayBook(...given)
      return {
        ...book,
        ask: (...asked: Parameters<typeof book.ask>) => {
          asks.count++
          return book.ask(...asked)
        },
        notSent: (...given: Parameters<typeof book.notSent>) => {
          asks.unsent.push(given[2].price)
          return book.notSent(...given)
        },
      }
    },
  }
})

const HASH = "3f2a9c1b".repeat(8)

/** YES costs 50 cents all through, and the stake's model gives it 70%. */
const bars: MarketBars = barsFrom(
  Array.from({ length: 15 }, () => [48, 50] as const),
  {
    odds: new Uint16Array(15).fill(6_000),
    stakeOdds: { modelVersion: HASH, odds: new Uint16Array(15).fill(7_000) },
  }
)
const rule: Rule = { ...ruleWith(), stakeModelVersion: HASH }

/** A market of 15 minutes that has, from each second on, this bid (two cents below the offer) and these odds. */
const stepped = (
  ...parts: readonly (readonly [from: number, bid: number, odds: number])[]
): MarketBars => {
  const column = (of: 1 | 2, more = 0) =>
    Uint16Array.from(
      { length: 900 },
      (_, at) => more + (parts.findLast(([from]) => from <= at)?.[of] ?? 0)
    )
  return {
    ...{ ...bars, stepMs: 1_000 },
    ...{ bid: column(1), low: column(1) },
    ...{ ask: column(1, 200), high: column(1, 200), odds: column(2) },
    stakeOdds: { modelVersion: HASH, odds: column(2) },
    index: new Float64Array(900).fill(50_000),
    bigNet: new Float32Array(900),
  }
}

const account = (
  traded: Rule,
  sizing: MoneySizing,
  markets: readonly MarketBars[] = [bars],
  dollars = 100
) => {
  const result = runBacktest({
    rule: traded,
    markets,
    reaction: BOT_REACTION,
    dataset: { id: "test", version: "1", lockedFrom: Infinity },
    locked: false,
    tried: 1,
    account: {
      ...DEFAULT_ACCOUNT,
      start: dollars * DOLLAR,
      money: { sizing, minTrade: 0, maxTrade: null },
      mostContracts: null,
    },
  }).account
  if (!result) throw new Error("The run has no account.")
  return result
}

describe("an account with a stake by a model", () => {
  it.each<MoneySizing>([
    { kind: "kelly", fraction: 0.5 },
    { kind: "contracts", contracts: 3 },
  ])("trades, and counts no trade as left out: $kind", (sizing) => {
    expect(account(rule, sizing)).toMatchObject({
      trades: 1,
      orders: 1,
      unstaked: 0,
    })
  })

  it("takes what a bid of a turn left for the rest of that turn", () => {
    // One entry a market: `day-again.ts` must not count the ask of the rest as a second one.
    const days = Array.from({ length: 40 }, (_, day) => ({
      ...bars,
      ticker: `TEST-${day}`,
      openTs: bars.openTs + day * 86_400_000,
      closeTs: bars.closeTs + day * 86_400_000,
      result: day % 3 === 0 ? ("no" as const) : ("yes" as const),
      stakeOdds: { modelVersion: HASH, odds: new Uint16Array(15).fill(7_000) },
    }))
    const turns: Rule = { ...rule, every: 60, maxEntries: 1 }
    const bidding: Rule = {
      ...turns,
      order: { kind: "take", maxSlippage: 0, bidFirst: 5 },
    }
    const sizing = { kind: "kelly", fraction: 0.5 } as const
    // On bars of a minute the bid never fills, and the rest goes out seconds later at the same price.
    asks.count = 0
    const plain = account(turns, sizing, days)
    const { end, trades, range, kScores, unstaked } = plain
    expect(trades).toBe(40)
    const without = asks.count
    asks.count = 0
    expect(account(bidding, sizing, days)).toMatchObject({
      ...{ end, trades, range, kScores, unstaked },
    })
    // The rest has an ask of its own, by which `day-again.ts` sizes it.
    expect(asks.count).toBe(without + 40)
  })

  it("goes after a bid with a fixed stake where the model sees no edge", () => {
    // The price goes up 3 cents before the bid's time is over, and the limit allows 5.
    const dearer = stepped([0, 4_800, 4_000], [62, 5_100, 4_000])
    const bidding: Rule = {
      ...{ ...rule, every: 60 },
      order: { kind: "take", maxSlippage: 5, bidFirst: 10 },
    }
    const sizing = { kind: "contracts", contracts: 3 } as const
    const plain = account(
      { ...bidding, stakeModelVersion: undefined },
      sizing,
      [dearer]
    )
    expect(plain.trades).toBe(1)
    const { trades, orders, end } = plain
    expect(account(bidding, sizing, [dearer])).toMatchObject({
      ...{ trades, orders, end },
    })
  })

  it("writes down no ask for the made-up odds that ask why there is no order", () => {
    const below = {
      ...bars,
      stakeOdds: { modelVersion: HASH, odds: new Uint16Array(15).fill(4_000) },
    }
    asks.count = 0
    const sizing = { kind: "kelly", fraction: 0.5 } as const
    expect(account(rule, sizing, [below]).orders).toBe(0)
    expect(asks.count).toBe(0)
  })

  it("books an order that it did not send at the limit that the model caps", () => {
    asks.unsent = []
    // A bid that the money does not pay for is booked as the order that would have taken.
    const slip: Rule = {
      ...rule,
      every: 60,
      maxEntries: 1,
      order: { kind: "take", maxSlippage: 20, bidFirst: 5 },
    }
    account(slip, { kind: "kelly", fraction: 0.5 }, [bars], 0.004)
    expect(asks.unsent.length).toBeGreaterThan(0)
    for (const price of asks.unsent) {
      expect(price).toBeGreaterThanOrEqual(5_000)
      expect(price).toBeLessThan(6_000)
    }
  })

  it("asks for no odds of our own for any kind of entry", () => {
    const bare = { ...bars, odds: new Uint16Array(15) }
    const leader: Rule = {
      ...ruleWith({ entry: { kind: "leader", pick: "trailer" } }),
      size: { kind: "kelly", fraction: 0.5, bankroll: 100, cap: null },
      stakeModelVersion: HASH,
    }
    const sizing = { kind: "kelly", fraction: 0.5 } as const
    expect(account(leader, sizing, [bare]).trades).toBe(1)
  })
})

/** A day of markets whose price and whose stake odds walk, with a price every second. */
function walked(day: number): MarketBars[] {
  const random = createRandom(900 + day)
  return Array.from({ length: 24 }, (_, n) => {
    let middle = 30 + Math.floor(40 * random.uniform())
    const isUp = random.uniform() < middle / 100 + 0.05
    const odds: number[] = []
    const minutes = Array.from({ length: 15 }, () => {
      middle = Math.min(90, Math.max(10, middle + random.uniform() * 6 - 3))
      const at = Math.round(middle)
      const lean = (isUp ? 1 : -1) * Math.round(1_500 * random.uniform())
      odds.push(100 * at + lean)
      return [at - 1, at + 1, at - 4, at + 4] as const
    })
    const quarter = barsFrom(minutes, {
      ticker: `TEST-${day}-${n}`,
      openTs: bars.openTs + day * 86_400_000 + n * 900_000,
      result: isUp ? "yes" : "no",
    })
    const bySecond = (column: Uint16Array): Uint16Array =>
      Uint16Array.from({ length: 900 }, (_, at) => column[(at / 60) | 0] ?? 0)
    const staked = Uint16Array.from(bySecond(Uint16Array.from(odds)), (one) => {
      const off = Math.round(2_000 * (random.uniform() - 0.5))
      return Math.min(9_900, Math.max(100, one + off))
    })
    return {
      ...quarter,
      stepMs: 1_000,
      bid: bySecond(quarter.bid),
      ask: bySecond(quarter.ask),
      low: bySecond(quarter.low),
      high: bySecond(quarter.high),
      odds: bySecond(Uint16Array.from(odds)),
      stakeOdds: { modelVersion: HASH, odds: staked },
      index: new Float64Array(900).fill(50_000),
      bigNet: new Float32Array(900),
    }
  })
}

describe("a day of a stake by a model that is traded again in another account", () => {
  const turns: Rule = {
    ...EVERY_MINUTE,
    entry: { kind: "edge", minEdge: 1, odds: "model" },
    stakeModelVersion: HASH,
  }
  const trade = (
    traded: Rule,
    markets: readonly MarketBars[],
    start: number,
    minTrade: number
  ) =>
    playSetAccount({
      parts: [
        {
          rule: traded,
          share: 1,
          markets,
          fees: STANDARD_FEES,
          start: (one, hooks) =>
            startMarket(one, {
              rule: traded,
              delayMs: BOT_REACTION.delayMs,
              fees: STANDARD_FEES,
              bands: FINE_TAILS,
              trust: [],
              isQuiet: () => false,
              ...hooks,
            }),
        },
      ],
      from: markets[0]?.openTs ?? 0,
      to: Math.max(...markets.map(({ closeTs }) => closeTs)),
      settings: {
        start,
        money: {
          sizing: { kind: "kelly", fraction: 0.5 },
          minTrade,
          maxTrade: null,
          edge: { follows: false, priorOrders: 10, halfLifeDays: 0 },
        },
        mostContracts: null,
      },
      seed: 1,
    })

  it("sizes what the bid of a turn left by an ask of its own", () => {
    // The model is sure when a turn begins, and much less so when its bid is over.
    const stakeOdds = Uint16Array.from({ length: 900 }, (_, at) =>
      at % 60 >= 56 || at % 60 < 2 ? 9_000 : 5_600
    )
    const flat = (price: number) => new Uint16Array(900).fill(price)
    const market: MarketBars = {
      ...bars,
      stepMs: 1_000,
      bid: flat(4_800),
      ask: flat(5_000),
      low: flat(4_800),
      high: flat(5_000),
      odds: flat(9_000),
      stakeOdds: { modelVersion: HASH, odds: stakeOdds },
      index: new Float64Array(900).fill(50_000),
      bigNet: new Float32Array(900),
    }
    const bidding: Rule = {
      ...turns,
      order: { kind: "take", maxSlippage: 10, bidFirst: 5 },
    }
    const test = trade(bidding, [market], 1_000 * DOLLAR, 0)
    for (const dollars of [250, 1_000]) {
      const start = dollars * DOLLAR
      const really = trade(bidding, [market], start, 0).result.end - start
      expect(test.days.again(0, start)).toBe(really)
    }
  })

  it("closes what it holds at a stop line while a bid for the other side is out", () => {
    const traded: Rule = {
      ...turns,
      order: { kind: "take", maxSlippage: 10, bidFirst: 45 },
      exit: { ...turns.exit, stopLine: 38 },
    }
    // It buys YES, then bids for NO, and the price falls to the line before that bid is over.
    const market = stepped(
      [0, 4_800, 9_000],
      [115, 4_800, 1_000],
      [140, 3_500, 1_000]
    )
    const start = 1_000 * DOLLAR
    const test = trade(traded, [market], start, 0)
    expect(test.days.again(0, start)).toBe(test.result.end - start)
  })

  it("buys what the bid left where the rule may buy only once", () => {
    const traded: Rule = {
      ...turns,
      maxEntries: 1,
      order: { kind: "take", maxSlippage: 10, bidFirst: 5 },
    }
    const start = 1_000 * DOLLAR
    const test = trade(traded, [stepped([0, 4_800, 7_000])], start, 0)
    expect(test.days.again(0, start)).toBe(test.result.end - start)
  })

  it("puts no smallest trade on top of a stake that is reached, as the account", () => {
    const [traded, minTrade] = [turns, 5 * DOLLAR]
    const days = [0, 1, 2].map(walked)
    const start = 1_000 * DOLLAR
    const test = trade(traded, days.flat(), start, minTrade)
    expect(test.result.orders).toBeGreaterThan(20)
    for (const [day, markets] of days.entries())
      for (const dollars of [4, 250, 9_000, 400_000]) {
        const other = dollars * DOLLAR
        const really =
          trade(traded, markets, other, minTrade).result.end - other
        expect(test.days.again(day, other)).toBe(really)
      }
  })
})
