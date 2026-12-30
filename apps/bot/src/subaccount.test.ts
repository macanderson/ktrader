/**
 * The bot in a Kalshi subaccount of its own, and a person who trades by hand in
 * the main account. Nothing the person does there reaches the bot's books, its
 * sizes or its run.
 *
 * Real-money mode against the stand-in exchange on this computer. No order of
 * these tests leaves it.
 */
import type { BotControl } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { openOrders } from "@ktrader/core/risk/order-machine"
import { afterEach, describe, expect, it } from "vitest"

import { readConfig } from "./config"
import {
  A,
  first,
  GATEWAY_TIMING,
  positionOf,
  setUp,
  stopAll,
} from "./testing/exchange-desk"
import {
  contracts,
  dollars,
  FAVORITE,
  HALF,
  NO_LIMITS,
  PLENTY,
  running,
  sent,
  toTurn,
  turn,
  turnedDown,
} from "./testing/shared-account"
import type { Desk } from "./testing/shared-account"
import type { Trader } from "./trader"
import { venueOpener } from "./venues"

afterEach(stopAll)

const OWN = 3
const ALL = PLENTY * CONTRACT

/** A desk with $500 in the main account and $100 in subaccount 3, and a trader whose settings name `setting`. */
async function openDesk(
  lockedTo: number | null,
  setting: string
): Promise<{ desk: Desk; trader: Trader }> {
  const desk = await setUp("real")
  const { exchange, clock } = desk
  exchange.floor.open(dollars(500))
  exchange.floor.openSubaccount(OWN, dollars(100))
  exchange.lockedTo = lockedTo
  const trader = desk.trader("a", {
    open: venueOpener({
      switches: readConfig({ KALSHI_TRADE_SUBACCOUNT: setting }).switches,
      holder: "a",
      demoKey: null,
      tradeKey: { credentials: exchange.credentials },
      gateway: {
        hosts: exchange.hosts,
        timing: GATEWAY_TIMING,
        now: clock.now,
      },
    }),
  })
  return { desk, trader }
}

const arm = (desk: Desk, changes: Partial<BotControl> = {}) =>
  desk.arm(FAVORITE, {
    limits: NO_LIMITS,
    armedUntil: null,
    money: contracts(10),
    ...changes,
  })

/** The books hold what subaccount 3 holds, and nothing is on its way. */
async function settled(desk: Desk, trader: Trader): Promise<void> {
  await desk.until(() => {
    const { cash, positions } = desk.exchange.floor.account(0, OWN)
    expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
    expect(trader.state?.account.cash).toBe(cash)
    expect(positionOf(trader, A)).toBe(
      positions.find(({ ticker }) => ticker === A)?.qty ?? 0
    )
  })
}

const stillRunning = async (desk: Desk, runId: string | undefined) => {
  expect(runId).toBeDefined()
  const stops = (await desk.signals()).filter(({ kind }) => kind === "stop")
  expect(stops).toEqual([])
  expect(await desk.status()).toMatchObject({
    runId,
    state: "running",
    stopReason: null,
    problem: null,
  })
}

describe.each([
  { key: "a key that is locked to it", lockedTo: OWN },
  { key: "a key that may use every subaccount", lockedTo: null },
])("the bot in its own subaccount, with $key", ({ lockedTo }) => {
  it("trades its full size while a person trades the same market in the main account", async () => {
    const { desk, trader } = await openDesk(lockedTo, "3")
    const { floor } = desk.exchange
    await arm(desk)
    await running(desk)
    const runId = trader.state?.run?.id

    floor.setBook(A, { bid: [[8_600, ALL]], ask: [[8_800, ALL]] })
    floor.byHand(A, "bid", 8_800, 7 * CONTRACT)
    await turn(desk, 10, 78, 80)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(10 * CONTRACT)
    })
    expect(desk.held(A)).toBe(7 * CONTRACT)

    // The person sells all of it and goes to the other side.
    floor.byHand(A, "ask", 7_800, 12 * CONTRACT)
    await desk.pass(400)
    await settled(desk, trader)
    expect(positionOf(trader, A)).toBe(10 * CONTRACT)
    expect(desk.held(A)).toBe(-5 * CONTRACT)

    desk.settle(A, "yes")
    await desk.until(() => {
      expect(trader.state?.account.cash).toBe(floor.account(0, OWN).cash)
      expect(trader.state?.account.cash).toBeGreaterThan(dollars(100))
    })
    expect(turnedDown(desk)).toEqual([])
    await stillRunning(desk, runId)
  })

  it("sizes by its own money when a person pays in and takes out in the main account", async () => {
    const { desk, trader } = await openDesk(lockedTo, "3")
    const { floor } = desk.exchange
    await arm(desk, { money: HALF })
    await running(desk)
    const runId = trader.state?.run?.id
    floor.deposit(dollars(1_000))
    await desk.pass(300)
    expect(trader.state?.account.cash).toBe(dollars(100))
    floor.deposit(-dollars(1_400))
    await desk.pass(300)
    expect(trader.state?.account.cash).toBe(dollars(100))

    await turn(desk, 10, 78, 80)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBeGreaterThan(0)
    })
    await settled(desk, trader)
    const [order] = sent(desk)
    // Half of $100, at a price from 80 to 90 cents.
    expect(order?.contracts).toBeGreaterThan(50)
    expect(order?.contracts).toBeLessThan(63)
    expect(floor.account(0).cash).toBe(dollars(100))
    await stillRunning(desk, runId)
  })

  it("goes on when its order meets one that a person has waiting, and leaves that one alone", async () => {
    const { desk, trader } = await openDesk(lockedTo, "3")
    const { floor } = desk.exchange
    await arm(desk)
    await running(desk)
    const runId = trader.state?.run?.id
    await toTurn(desk, 10)
    const hand = floor.place({
      clientId: "by hand",
      ticker: A,
      book: "ask",
      price: 7_900,
      qty: 5 * CONTRACT,
      tif: "gtc",
      postOnly: false,
      reduceOnly: false,
      expiresTs: null,
      groupId: null,
    })
    desk.show(first.ticker, 78, 80, PLENTY)
    await desk.until(() => {
      expect(sent(desk).length).toBeGreaterThan(0)
    })
    await settled(desk, trader)
    expect(positionOf(trader, A)).toBe(0)
    expect(trader.state?.account.cash).toBe(dollars(100))
    expect(hand).toMatchObject({ status: "resting", filled: 0 })
    await stillRunning(desk, runId)

    floor.cancel(hand.orderId)
    await turn(desk, 8, 78, 80)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(10 * CONTRACT)
    })
    await settled(desk, trader)
    await stillRunning(desk, runId)
  })
})

describe("a setting that does not fit the key", () => {
  it.each([
    {
      setting: "4",
      says: "KALSHI_TRADE_SUBACCOUNT is 4, but the trading key is locked to subaccount 3: set it to 3, or use a key for subaccount 4.",
    },
    {
      setting: "",
      says: "KALSHI_TRADE_SUBACCOUNT is not set, but the trading key is locked to subaccount 3: set it to 3, or use a key for the main account.",
    },
  ])("stops the start with $setting and says so", async ({ setting, says }) => {
    const { desk } = await openDesk(OWN, setting)
    desk.show(A, 78, 80, PLENTY)
    await arm(desk)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "starting",
        problem: says,
      })
    })
    await desk.pass(300)
    expect(sent(desk)).toEqual([])
    expect([...desk.exchange.floor.groups.keys()]).toEqual([])
  })
})
