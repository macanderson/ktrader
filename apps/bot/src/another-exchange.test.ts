/**
 * Kalshi runs several exchanges side by side, and may list new markets on another
 * one than before. The bot with real money follows them: `followMarkets` in
 * trader.ts.
 *
 * Real-money mode against the stand-in exchange on this computer. No order of
 * these tests leaves it.
 */
import type { MarketSpec } from "@ktrader/core"
import { CONTRACT, planFor, UNKNOWN_SHARD } from "@ktrader/core"
import { memoryStore } from "@ktrader/db"
import { windowSpec } from "@ktrader/kalshi/testing/markets"
import { afterEach, describe, expect, it } from "vitest"

import { shardOf } from "./saved"
import {
  A,
  CREATE,
  first,
  positionOf,
  setUp,
  stopAll,
  TIMING,
} from "./testing/exchange-desk"
import {
  dollars,
  FAVORITE,
  HALF,
  PLENTY,
  running,
  sent,
  settled,
  started,
  toTurn,
  turnedDown,
} from "./testing/shared-account"
import type { Desk } from "./testing/shared-account"
import type { Trader } from "./trader"

afterEach(stopAll)

/** Where Kalshi lists the markets until now, and where it lists the next one. */
const OLD = 2
const NEW = 5
/** The two windows after `first`. Kalshi has gone back with the last one. */
const next = windowSpec(first.closeTs, { shard: NEW })
const last = windowSpec(next.closeTs, { shard: OLD })

/** The exchange that every order named, oldest first. */
const exchangesOf = (desk: Desk): unknown[] =>
  desk.exchange.requests
    .filter(({ call }) => call === CREATE)
    .map(({ body }) => body?.exchange_index)

/** The turn with so many minutes left, with the favourite of a window at 88 cents. */
async function favorite(
  desk: Desk,
  spec: MarketSpec,
  minutesLeft: number
): Promise<void> {
  await toTurn(desk, minutesLeft, spec)
  desk.show(spec.ticker, 86, 88, PLENTY)
}

/** Buys in such a turn. */
async function buys(
  desk: Desk,
  trader: Trader,
  spec: MarketSpec,
  minutesLeft: number
): Promise<void> {
  await favorite(desk, spec, minutesLeft)
  await desk.until(() => {
    expect(positionOf(trader, spec.ticker)).toBeGreaterThan(0)
  })
  await settled(desk, trader, spec.shard)
}

/** The bot is on this exchange, ready to trade there. */
const isOn = (desk: Desk, trader: Trader, shard: number): Promise<void> =>
  desk.until(async () => {
    expect(shardOf(trader.state ?? {})).toBe(shard)
    expect(await desk.status()).toMatchObject({
      state: "running",
      problem: null,
    })
  })

describe("a bot whose next market is on another of Kalshi's exchanges", () => {
  it("goes there once its last result is in, and trades with the cash that lies there", async () => {
    // It leaves the other cash where it is. `cash-moves-real.test.ts` is about the bot that brings it along.
    const { desk, trader } = await started(dollars(100), {
      money: { ...HALF, moveCash: false },
    })
    const { floor } = desk.exchange
    floor.deposit(dollars(60), NEW)
    desk.list(next)
    const runId = trader.state?.run?.id
    await buys(desk, trader, first, 13)
    // Half of the $100 on the old exchange.
    expect(sent(desk)).toEqual([{ contracts: 56.34, cents: 98 }])

    // The window is over and has no result yet. The turn passes without an order.
    await favorite(desk, next, 13)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        problem: expect.stringMatching(
          /once the last results are in/
        ) as string,
        counts: { run: { exchange: 1 } },
      })
    })
    expect(sent(desk)).toHaveLength(1)
    expect(shardOf(trader.state ?? {})).toBe(OLD)

    desk.settle(A, "yes")
    await isOn(desk, trader, NEW)
    // The $100 less the first trade, and what the result paid.
    const left = floor.cash
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        cash: dollars(60),
        cashElsewhere: left - (left % 100),
      })
    })
    await buys(desk, trader, next, 12)
    // Half of the $60 on the new one, in the same run.
    expect(sent(desk)[1]).toEqual({ contracts: 33.8, cents: 98 })
    expect(exchangesOf(desk)).toEqual([OLD, NEW])
    expect(floor.cash).toBe(left)
    expect(turnedDown(desk)).toEqual([])
    expect(trader.state?.run).toMatchObject({ id: runId, endedTs: null })
  })

  it("goes on there after a restart, and comes back when Kalshi does", async () => {
    const { desk, trader } = await started(dollars(100))
    desk.exchange.floor.deposit(dollars(60), NEW)
    await buys(desk, trader, first, 13)
    desk.list(next)
    await toTurn(desk, 14, next)
    desk.settle(A, "yes")
    await isOn(desk, trader, NEW)
    desk.kill(trader)

    const other = desk.trader("b")
    await isOn(desk, other, NEW)
    await buys(desk, other, next, 11)
    desk.list(last)
    await toTurn(desk, 14, last)
    desk.settle(next.ticker, "no")
    await isOn(desk, other, OLD)
    await buys(desk, other, last, 13)
    expect(exchangesOf(desk)).toEqual([OLD, NEW, OLD])
    expect(turnedDown(desk)).toEqual([])
  })

  it("leaves behind what a person holds by hand, and calls none of it a trade", async () => {
    const said: string[] = []
    const { desk, trader } = await started(dollars(100), {}, 0, {
      log: (_level, message, { event }) =>
        void said.push(`${event} ${message}`),
    })
    const { floor } = desk.exchange
    floor.deposit(dollars(60), NEW)
    // A market that stays open on the old exchange for much longer than the windows.
    const long = windowSpec(first.openTs, {
      ticker: "KXBTC15M-27JAN051300-00",
      closeTs: first.openTs + 60 * 60_000,
    })
    desk.list(long)
    desk.show(long.ticker, 40, 60, PLENTY)
    floor.place({
      clientId: "by-hand",
      ticker: long.ticker,
      book: "bid",
      price: 6_000,
      qty: 10 * CONTRACT,
      tif: "ioc",
      postOnly: false,
      reduceOnly: false,
      expiresTs: null,
      groupId: null,
    })
    await desk.until(() => {
      expect(positionOf(trader, long.ticker)).toBe(10 * CONTRACT)
    })
    expect(said.filter((line) => line.startsWith("hand_trade"))).toHaveLength(1)
    desk.list(next)
    await toTurn(desk, 13, next)
    await isOn(desk, trader, NEW)
    await settled(desk, trader, NEW)
    // Long enough for more than two lists of what the account holds there.
    await desk.pass(1_000)
    expect(positionOf(trader, long.ticker)).toBe(0)
    expect(said.filter((line) => line.startsWith("hand_trade"))).toHaveLength(1)
    expect(said).toContainEqual(
      expect.stringMatching(/^exchange_changed .* 5\./)
    )
    // The person's contracts are untouched.
    expect(desk.held(long.ticker)).toBe(10 * CONTRACT)
  })

  it("trades with the cash there from the first order on, also where a person holds contracts by hand", async () => {
    // As rarely as in truth. Asked five times a second, the bot would soon know better than the first answer.
    const timing = { ...TIMING, positionsMs: 30_000, recheckMs: 5_000 }
    // It leaves the cash there until it follows, so that the person can buy with it first.
    const money = { ...HALF, moveCash: false } as const
    const { desk, trader } = await started(dollars(100), { money }, 0, {
      timing,
    })
    const { floor } = desk.exchange
    floor.deposit(dollars(660), NEW)
    // A person is faster than the list that the bot reads.
    floor.addMarket(next)
    await toTurn(desk, 14, next)
    floor.setBook(next.ticker, { ask: [[6_000, PLENTY * CONTRACT]] })
    floor.byHand(next.ticker, "bid", 6_000, 10 * CONTRACT)
    desk.list(next)
    await favorite(desk, next, 13)
    await isOn(desk, trader, NEW)
    await desk.until(() => {
      expect(sent(desk)).toHaveLength(1)
    })
    // Half of $653, at up to 98 cents, and not half of the $100 on the old one.
    expect(sent(desk)[0]?.contracts).toBeGreaterThan(300)
    expect(turnedDown(desk)).toEqual([])
  })

  it("goes on with its run when the old one stops trading in the moment in which it leaves", async () => {
    const store = memoryStore()
    const swap = store.compareAndSwap.bind(store)
    const halts: ((why: string) => void)[] = []
    let isMoved = false
    store.compareAndSwap = (name, body, expected) => {
      const isBooks = name === "bot/owner/real/state.json"
      if (
        !isMoved &&
        isBooks &&
        (JSON.parse(String(body)) as { shard?: number }).shard === NEW
      ) {
        isMoved = true
        halts[0]?.("The order group was tripped.")
      }
      return swap(name, body, expected)
    }
    const desk = await setUp("real", { store })
    desk.exchange.floor.open(dollars(100))
    desk.exchange.floor.deposit(dollars(60), NEW)
    const opens = desk.openFor("a")
    const trader = desk.trader("a", {
      open(...about) {
        const venue = opens(...about)
        const { gateway } = venue
        const listen = gateway.onHalt.bind(gateway)
        gateway.onHalt = (listener) => {
          halts.push(listener)
          return listen(listener)
        }
        return venue
      },
    })
    await desk.arm(FAVORITE, { armedUntil: null })
    await running(desk)
    const runId = trader.state?.run?.id
    desk.list(next)
    await toTurn(desk, 13, next)
    await isOn(desk, trader, NEW)
    expect(isMoved).toBe(true)
    await desk.pass(200)
    expect(trader.state?.run).toMatchObject({ id: runId, endedTs: null })
  })

  it("trades what it can reach there, and says that the other strategies wait", async () => {
    const elsewhere = windowSpec(first.openTs, {
      ticker: "KXETH15M-27JAN051215-15",
      seriesTicker: "KXETH15M",
      shard: NEW,
    })
    const on = (id: string, series: string) => ({
      id,
      rule: FAVORITE,
      markets: [{ series, share: 1 }],
    })
    const { desk, trader } = await started(dollars(100), {
      plan: {
        kind: "set",
        legs: [on("btc", first.seriesTicker), on("eth", "KXETH15M")],
      },
    })
    desk.list(elsewhere)
    await toTurn(desk, 13)
    desk.show(A, 86, 88, PLENTY)
    desk.show(elsewhere.ticker, 86, 88, PLENTY)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "running",
        problem: expect.stringMatching(/some strategies/) as string,
        counts: { legs: { eth: { exchange: 1 } } },
      })
    })
    expect(positionOf(trader, A)).toBeGreaterThan(0)
    expect(positionOf(trader, elsewhere.ticker)).toBe(0)
    expect(exchangesOf(desk)).toEqual([OLD])
    expect(shardOf(trader.state ?? {})).toBe(OLD)
  })

  it("shows the cash there as soon as a strategy is chosen, before anything was started", async () => {
    const desk = await setUp("real")
    desk.exchange.floor.open(dollars(100))
    desk.exchange.floor.deposit(dollars(60), NEW)
    desk.trader("a")
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({ cash: dollars(100) })
    })
    desk.list(next)
    desk.clock.jump(next.openTs + 1_000 - desk.clock.now())
    await desk.control({ plan: planFor(FAVORITE) })
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        cash: dollars(60),
        cashElsewhere: dollars(100),
      })
    })
    // Nothing was made there: it has only looked.
    expect(desk.exchange.floor.groups.size).toBe(0)
  })

  it("stays where it is when Kalshi does not say where a market is", async () => {
    const { desk, trader } = await started(dollars(100))
    const unsaid = { ...next, shard: UNKNOWN_SHARD }
    desk.list(unsaid)
    // Kalshi itself knows.
    desk.exchange.floor.addMarket({ ...next, shard: OLD })
    await favorite(desk, unsaid, 13)
    await desk.until(() => {
      expect(positionOf(trader, next.ticker)).toBeGreaterThan(0)
    })
    expect(exchangesOf(desk)).toEqual([OLD])
    // Books that never went anywhere name no exchange, as before.
    expect(trader.state).not.toHaveProperty("shard")
  })
})
