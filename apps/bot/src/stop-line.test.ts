/**
 * A rule that buys in turns and has a stop line (`exit.stopLine`): the one sale that such a
 * rule ever makes. Once the best bid for what it holds is at the line or below it, the bot
 * sells everything that the strategy holds on that market and buys nothing more there.
 * The rule engine's own tests say what the order looks like: `sim/rule-engine.test.ts` of the core.
 */
import { CONTRACT } from "@ktrader/core"
import type { BotControl, Rule } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { heldByLeg } from "./legs"
import { bench, market, ruleWith } from "./testing/bench"

const bitcoin = market({ ticker: "BTC15-1", seriesTicker: "BTC15" })
const AWAY = "Bitcoin's official index has not arrived yet."

/** Buys one YES contract in every minute, at 45 cents or more, and holds everything to the result. */
const TURNS = ruleWith({
  every: 60,
  maxEntries: 13,
  filters: { price: { min: 45, max: 99 } },
})
/** The same, and is out of the market once YES is bid at 40 cents or less. */
const LINE: Rule = { ...TURNS, exit: { ...TURNS.exit, stopLine: 40 } }

function onBitcoin() {
  const desk = bench()
  let isAway = false
  const trader = desk.trader("a", {
    seriesProblem: () => (isAway ? AWAY : null),
  })
  desk.list(bitcoin)
  return {
    desk,
    trader,
    /** The index stops, or comes back. */
    away: (value: boolean) => {
      isAway = value
    },
    /** Lets time pass with prices of the contract that stay fresh. */
    pass: async (ms: number, bid: number, ask = bid + 2): Promise<void> => {
      for (let passed = 0; passed < ms; passed += 1_000) {
        desk.quote(bitcoin.ticker, bid, ask)
        await desk.run(1_000)
      }
    },
    held: (): number =>
      trader.state?.account.positions[bitcoin.ticker]?.qty ?? 0,
    sales: () => desk.sends.filter(({ reduceOnly }) => reduceOnly),
    buys: () => desk.sends.filter(({ reduceOnly }) => !reduceOnly),
  }
}

describe("a rule in turns with a stop line", () => {
  it("holds what its turns bought while the bid is above the line", async () => {
    const bot = onBitcoin()
    await bot.desk.arm(LINE)
    await bot.pass(125_000, 48)
    expect(bot.held()).toBeGreaterThanOrEqual(2 * CONTRACT)
    await bot.pass(20_000, 41)
    expect(bot.sales()).toEqual([])
    expect(bot.held()).toBeGreaterThanOrEqual(2 * CONTRACT)
  })

  it("sells everything at the first look with the bid at the line, long before the next turn", async () => {
    const bot = onBitcoin()
    await bot.desk.arm(LINE)
    await bot.pass(125_000, 48)
    const bought = bot.held()
    expect(bought).toBeGreaterThanOrEqual(2 * CONTRACT)
    await bot.pass(2_000, 40)
    expect(bot.held()).toBe(0)
    expect(bot.sales().length).toBe(1)
    // The same rule without the line holds on.
    const plain = onBitcoin()
    await plain.desk.arm(TURNS)
    await plain.pass(125_000, 48)
    await plain.pass(2_000, 40)
    expect(plain.held()).toBe(bought)
    expect(plain.sales()).toEqual([])
  })

  it("buys nothing more on that market, although the price comes back and turns go by", async () => {
    const bot = onBitcoin()
    await bot.desk.arm(LINE)
    await bot.pass(125_000, 48)
    await bot.pass(2_000, 40)
    const before = bot.buys().length
    await bot.pass(185_000, 48)
    expect(bot.held()).toBe(0)
    expect(bot.buys().length).toBe(before)
    // Without the line it buys in each of those minutes.
    const plain = onBitcoin()
    await plain.desk.arm(TURNS)
    await plain.pass(125_000, 48)
    await plain.pass(2_000, 40)
    const sofar = plain.buys().length
    await plain.pass(185_000, 48)
    expect(plain.buys().length).toBeGreaterThan(sofar)
  })

  it("sells at the line while the coin's index is away and nothing can be bought", async () => {
    const bot = onBitcoin()
    await bot.desk.arm(LINE)
    await bot.pass(125_000, 48)
    expect(bot.held()).toBeGreaterThanOrEqual(2 * CONTRACT)
    bot.away(true)
    await bot.pass(20_000, 45)
    expect(bot.sales()).toEqual([])
    await bot.pass(2_000, 38)
    expect(bot.held()).toBe(0)
    expect(bot.trader.state?.run?.endedTs).toBeNull()
  })

  it("sells what its own strategy holds, and leaves what another strategy of the run holds there", async () => {
    const bot = onBitcoin()
    const set: Partial<BotControl> = {
      plan: {
        kind: "set",
        legs: [
          {
            id: "out",
            rule: LINE,
            markets: [{ series: "BTC15", share: 1 }],
          },
          {
            id: "stays",
            rule: TURNS,
            markets: [{ series: "BTC15", share: 1 }],
          },
        ],
      },
    }
    await bot.desk.arm(LINE, set)
    await bot.pass(125_000, 48)
    const parts = () => bot.trader.state?.parts ?? {}
    const of = (leg: string): number =>
      heldByLeg(parts(), leg, bitcoin.ticker).qty
    const kept = of("stays")
    expect(of("out")).toBeGreaterThan(0)
    expect(kept).toBeGreaterThan(0)
    await bot.pass(2_000, 40)
    expect(of("out")).toBe(0)
    expect(of("stays")).toBe(kept)
    expect(bot.held()).toBe(kept)
  })
})
