/**
 * A coin whose official index is away. Nobody vouches for its price then, so the
 * bot opens nothing on its contracts. What it holds there it can still sell: the
 * contract's own price comes from Kalshi's order book, and that goes on.
 */
import { CONTRACT } from "@ktrader/core"
import type { BotControl, Rule } from "@ktrader/core"
import { openPositions } from "@ktrader/core/risk/account"
import { openOrders } from "@ktrader/core/risk/order-machine"
import { describe, expect, it } from "vitest"

import { bench, market, ruleWith } from "./testing/bench"

const bitcoin = market({ ticker: "BTC15-1", seriesTicker: "BTC15" })
const ether = market({ ticker: "ETH15-1", seriesTicker: "ETH15" })
const AWAY = "Ethereum's official index has not arrived yet."

/** Buys one YES contract at the price on offer and holds it to the result. */
const TAKE = ruleWith()
/** The same, and gets out when the price has fallen by five cents. */
const STOPS = ruleWith({ exit: { stop: 5 } })
/** Bids next to the best bid and waits there. */
const WAITS = ruleWith({
  order: { kind: "wait", offset: 0, cancelAfter: 600, cancelOnMove: null },
})
/** Buys in every minute. */
const TURNS = ruleWith({ every: 60, maxEntries: 13 })

/** A bot with one strategy on Ether, whose index comes and goes. */
function onEther() {
  const desk = bench()
  let isAway = false
  const trader = desk.trader("a", {
    seriesProblem: (series) => (series === "ETH15" && isAway ? AWAY : null),
  })
  desk.list(bitcoin, ether)
  return {
    desk,
    trader,
    /** The index stops, or comes back. */
    away: (value: boolean) => {
      isAway = value
    },
    arm: (rule: Rule, changes: Partial<BotControl> = {}) =>
      desk.arm(rule, {
        plan: {
          kind: "set",
          legs: [{ id: "eth", rule, markets: [{ series: "ETH15", share: 1 }] }],
        },
        ...changes,
      }),
    /** Lets time pass with prices of the contract that stay fresh. */
    pass: async (ms: number, bid: number, ask: number): Promise<void> => {
      for (let passed = 0; passed < ms; passed += 1_000) {
        desk.quote(ether.ticker, bid, ask)
        await desk.run(1_000)
      }
    },
    held: (): number =>
      openPositions(trader.state!.account).find(
        ({ ticker }) => ticker === ether.ticker
      )?.qty ?? 0,
    waiting: () => openOrders(trader.state!.ledger),
    placed: () => desk.trail.filter((step) => step.startsWith("place ")),
  }
}

describe("a coin whose official index is away", () => {
  it("is not bought until the index is back", async () => {
    const bot = onEther()
    bot.away(true)
    await bot.arm(TAKE)
    await bot.pass(10_000, 48, 50)
    expect(bot.trader.state?.run?.endedTs).toBeNull()
    expect(bot.placed()).toEqual([])
    bot.away(false)
    await bot.pass(3_000, 48, 50)
    expect(bot.held()).toBe(CONTRACT)
  })

  it("is sold by the strategy's own exit plan", async () => {
    const bot = onEther()
    await bot.arm(STOPS)
    await bot.pass(3_000, 48, 50)
    expect(bot.held()).toBe(CONTRACT)
    bot.away(true)
    // Bought at 50 cents. At 47 the strategy holds on, and at 40 it gets out.
    await bot.pass(3_000, 47, 49)
    expect(bot.held()).toBe(CONTRACT)
    await bot.pass(3_000, 40, 42)
    expect(bot.held()).toBe(0)
  })

  it("is sold after a stop, when the owner asked for that", async () => {
    const bot = onEther()
    await bot.arm(TAKE, { flattenOnStop: true })
    await bot.pass(3_000, 48, 50)
    expect(bot.held()).toBe(CONTRACT)
    bot.away(true)
    await bot.desk.control({ enabled: false })
    await bot.pass(8_000, 48, 50)
    expect(bot.trader.state?.run?.endedTs).not.toBeNull()
    expect(bot.held()).toBe(0)
    expect((await bot.desk.status())?.unsold ?? null).toBeNull()
  })

  it("loses the bids that wait there, and keeps the offers of what it holds", async () => {
    const bids = onEther()
    await bids.arm(WAITS)
    await bids.pass(3_000, 48, 50)
    expect(bids.waiting()).toMatchObject([{ status: "resting" }])
    bids.away(true)
    await bids.pass(5_000, 48, 50)
    expect(bids.waiting()).toEqual([])
    // It bids again as soon as the index is back.
    bids.away(false)
    await bids.pass(5_000, 48, 50)
    expect(bids.waiting()).toMatchObject([{ status: "resting" }])

    const offers = onEther()
    await offers.arm(ruleWith({ exit: { target: 20, targetStyle: "wait" } }))
    await offers.pass(5_000, 48, 50)
    expect(offers.held()).toBe(CONTRACT)
    const [offer] = offers.waiting()
    expect(offer?.status).toBe("resting")
    offers.away(true)
    await offers.pass(5_000, 48, 50)
    expect(offers.waiting()).toMatchObject([
      { clientId: offer?.clientId, status: "resting" },
    ])
  })

  it("leaves a turn open for as long as a turn lasts, and then counts it as one without odds", async () => {
    const bot = onEther()
    const counts = () => bot.trader.status?.counts?.run
    await bot.arm(TURNS)
    // The bot starts on a turn: the first purchase.
    await bot.pass(3_000, 48, 50)
    expect(bot.held()).toBe(CONTRACT)
    expect(counts()).toMatchObject({ bought: 1 })

    // The index is away when the second turn begins, and back three seconds later.
    await bot.pass(54_000, 48, 50)
    bot.away(true)
    await bot.pass(5_000, 48, 50)
    expect(bot.held()).toBe(CONTRACT)
    bot.away(false)
    await bot.pass(2_000, 48, 50)
    expect(bot.held()).toBe(2 * CONTRACT)
    expect(counts()).toMatchObject({ bought: 2 })
    expect(counts()?.no_odds ?? 0).toBe(0)

    // It is away for the whole of the third turn.
    bot.away(true)
    await bot.pass(70_000, 48, 50)
    expect(bot.held()).toBe(2 * CONTRACT)
    expect(counts()).toMatchObject({ bought: 2, no_odds: 1 })
    expect(bot.trader.status?.counts?.legs?.eth).toMatchObject({ no_odds: 1 })
    // The turn after that is bought again.
    bot.away(false)
    await bot.pass(60_000, 48, 50)
    expect(bot.held()).toBe(3 * CONTRACT)
  })

  it("changes nothing for another coin", async () => {
    const bot = onEther()
    bot.away(true)
    await bot.desk.arm(TAKE, {
      plan: {
        kind: "set",
        legs: [
          { id: "btc", rule: TAKE, markets: [{ series: "BTC15", share: 1 }] },
          { id: "eth", rule: TAKE, markets: [{ series: "ETH15", share: 1 }] },
        ],
      },
    })
    bot.desk.quote(bitcoin.ticker, 48, 50)
    await bot.pass(3_000, 48, 50)
    expect(bot.placed()).toHaveLength(1)
    expect(bot.placed()[0]).toContain("-btc-BTC15-1-")
  })
})

describe("a market that the bot hears nothing of", () => {
  it("is not sold after a stop, and the status says that no price comes", async () => {
    const bot = onEther()
    await bot.arm(TAKE, { flattenOnStop: true })
    await bot.pass(3_000, 48, 50)
    expect(bot.held()).toBe(CONTRACT)
    // Ether's prices are gone, and the stream lists Bitcoin's contracts alone.
    bot.desk.list(bitcoin)
    await bot.desk.control({ enabled: false })
    await bot.desk.run(5_000)
    expect(bot.held()).toBe(CONTRACT)
    expect((await bot.desk.status())?.unsold).toBe(
      `What is held on ${ether.ticker} cannot be sold. The bot hears no prices of this market right now.`
    )
    // The prices come back, and the sale goes out.
    bot.desk.list(bitcoin, ether)
    await bot.pass(5_000, 48, 50)
    expect(bot.held()).toBe(0)
    expect((await bot.desk.status())?.unsold ?? null).toBeNull()
  })
})
