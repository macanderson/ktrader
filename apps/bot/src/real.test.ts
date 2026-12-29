/**
 * The bot with real money, from the commands of its owner to the orders at the
 * exchange. The exchange is the stand-in on this computer: no order of these tests
 * leaves it.
 */
import { CONTRACT, DOLLAR } from "@ktrader/core"
import { openOrders } from "@ktrader/core/risk/order-machine"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import type { DocumentStore } from "@ktrader/db"
import { armBot, assignRule, readBotState, stopBot } from "@ktrader/db"
import { afterEach, describe, expect, it } from "vitest"

import { NO_TRADE_KEY, OWNER } from "./testing/bench"
import {
  A,
  B,
  LIMITS,
  positionOf,
  setUp,
  stopAll,
  TAKE,
  WAIT,
} from "./testing/exchange-desk"
import { venueOpener } from "./venues"

afterEach(stopAll)

/** What the bench has on offer. The ten contracts of the first settings for real money do not all fit. */
const OFFERED = 5 * CONTRACT

const NO_LIMITS = {
  maxOrderContracts: null,
  maxMarketLoss: null,
  maxOpenLoss: null,
  maxDailyLoss: null,
  maxTotalLoss: null,
  maxDrawdown: null,
  maxOrdersPerMinute: null,
  maxOpenOrders: null,
  maxQuoteAgeMs: null,
  minSecondsToClose: null,
}

const names = async (store: DocumentStore): Promise<string[]> =>
  (await store.list("", null)).documents.map(({ name }) => name)

describe("the bot with real money", () => {
  it("trades after an arm, sizes by the owner's settings and keeps books of its own", async () => {
    const desk = await setUp("real")
    desk.show(A, 45, 47, 400)
    const trader = desk.trader("a")
    await desk.arm(TAKE, {
      limits: NO_LIMITS,
      armedUntil: null,
      money: {
        bankroll: 0,
        openedTs: 0,
        sizing: { kind: "contracts", contracts: 150 },
        minTrade: 0,
        maxTrade: null,
      },
    })
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(150 * CONTRACT)
      expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
    })
    expect(desk.held(A)).toBe(150 * CONTRACT)
    const { cash } = desk.exchange.floor.account(0)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        mode: "live",
        state: "running",
        cash,
        armedUntil: null,
        limits: NO_LIMITS,
        openEnds: true,
        strategy: bodyHash(TAKE),
        problem: null,
      })
    })
    expect(trader.state?.run?.id).toMatch(/^m/)
    // Nothing of it is in the folder of the paper bot.
    const documents = await names(desk.store)
    expect(documents.length).toBeGreaterThan(0)
    for (const name of documents) expect(name).toMatch(/^bot\/owner\/real\//)
    expect((await readBotState(desk.store, OWNER)).saved).toBe(null)
  })

  it("does nothing before its owner starts it, and shows the cash at Kalshi", async () => {
    const desk = await setUp("real")
    desk.show(A, 45, 47)
    desk.trader("a")
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        mode: "live",
        state: "off",
        cash: desk.exchange.floor.account(0).cash,
      })
    })
    await desk.pass(300)
    expect(desk.created()).toEqual([])
  })

  it("goes on with a newly assigned strategy by itself, and keeps what it holds", async () => {
    const desk = await setUp("real")
    desk.show(A, 45, 47)
    const trader = desk.trader("a")
    await desk.arm(TAKE, { flattenOnStop: true })
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(OFFERED)
    })
    const before = trader.state?.run?.id
    desk.clock.jump(1_000)
    desk.show(A, 45, 47)
    desk.show(B, 30, 40)
    await assignRule(desk.store, desk.owner, desk.clock.now(), WAIT)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "running",
        strategy: bodyHash(WAIT),
        stopReason: null,
      })
      expect(desk.exchange.floor.resting()).not.toEqual([])
    })
    expect(trader.state?.run?.id).not.toBe(before)
    expect(desk.held(A)).toBe(OFFERED)
  })

  it("stays off after its owner stopped it, whatever strategy is assigned", async () => {
    const desk = await setUp("real")
    desk.show(A, 45, 47)
    const trader = desk.trader("a")
    await desk.arm(WAIT)
    await desk.until(() => {
      expect(desk.exchange.floor.resting()).toHaveLength(1)
    })
    await stopBot(desk.store, desk.owner, desk.clock.now())
    await desk.until(async () => {
      expect(desk.exchange.floor.resting()).toEqual([])
      expect((await desk.status())?.state).toBe("off")
    })
    await assignRule(desk.store, desk.owner, desk.clock.now(), TAKE)
    await desk.pass(400)
    expect(positionOf(trader, A)).toBe(0)
    expect((await desk.status())?.state).toBe("off")
    // The next start trades it.
    desk.clock.jump(1_000)
    desk.show(A, 45, 47)
    await armBot(desk.store, desk.owner, desk.clock.now(), null)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(OFFERED)
    })
  })

  it("sees money that is paid in while it runs", async () => {
    const desk = await setUp("real")
    const trader = desk.trader("a")
    await desk.arm(TAKE)
    await desk.until(async () => {
      expect((await desk.status())?.state).toBe("running")
    })
    const { cash } = desk.exchange.floor.account(0)
    desk.exchange.floor.deposit(200 * DOLLAR)
    await desk.until(() => {
      expect(trader.state?.account.cash).toBe(cash + 200 * DOLLAR)
    })
    // It is no profit.
    expect(await desk.status()).toMatchObject({ pnlTotal: 0, pnlToday: 0 })
  })

  it("says that Kalshi refused the key, and says it once", async () => {
    const desk = await setUp("real")
    desk.exchange.trouble(
      "POST /portfolio/order_groups/create",
      { kind: "refused", status: 403, code: "insufficient_permissions" },
      1_000
    )
    const said: string[] = []
    desk.trader("a", { log: (_level, words) => said.push(words) })
    await desk.until(async () => {
      expect((await desk.status())?.problem).toContain(
        "Kalshi refused the key. It needs one that may trade."
      )
    })
    await desk.pass(400)
    expect(said.filter((words) => words.includes("refused"))).toHaveLength(1)
  })

  it("says what to set when there is no key that may trade", async () => {
    const desk = await setUp("real")
    desk.show(A, 45, 47)
    desk.trader("a", {
      open: venueOpener({
        switches: { allowDemo: false },
        holder: "a",
        demoKey: null,
        tradeKey: NO_TRADE_KEY,
      }),
    })
    await desk.arm(TAKE, { limits: LIMITS })
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "starting",
        note: "There is no key for real money.",
        problem: "There is no key for real money.",
      })
    })
    expect(desk.created()).toEqual([])
  })
})
