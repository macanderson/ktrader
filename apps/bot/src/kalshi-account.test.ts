/**
 * The account at Kalshi that real money trades in, picked while the bot is on its
 * server: `accountPicked` and `changeAccount` in trader.ts. The setting of the server
 * by itself is in `subaccount.test.ts`.
 *
 * Real-money mode against the stand-in exchange on this computer. No order of
 * these tests leaves it.
 */
import type { BotControl } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { armBot, setKalshiAccount, stopBot } from "@ktrader/db"
import { windowSpec } from "@ktrader/kalshi/testing/markets"
import { afterEach, describe, expect, it } from "vitest"

import { readConfig } from "./config"
import { A, first, positionOf, setUp, stopAll } from "./testing/exchange-desk"
import {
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

afterEach(stopAll)

const MAIN = 0
const OTHER = 3
const next = windowSpec(first.closeTs)

/** A desk with $500 in the main account and $100 in subaccount 3, and a trader whose server names `setting`. */
async function openDesk({
  setting = "",
  lockedTo = null,
}: { setting?: string; lockedTo?: number | null } = {}): Promise<{
  desk: Desk
  trader: Trader
  another: () => Trader
}> {
  const desk = await setUp("real")
  const { exchange } = desk
  exchange.floor.open(dollars(500))
  exchange.floor.openSubaccount(OTHER, dollars(100))
  exchange.lockedTo = lockedTo
  const { switches } = readConfig({ KALSHI_TRADE_SUBACCOUNT: setting })
  const another = () => desk.trader("b", { switches })
  return { desk, trader: desk.trader("a", { switches }), another }
}

/** Half of the account in every trade, so that a size shows whose cash it is. */
const arm = (desk: Desk, changes: Partial<BotControl> = {}) =>
  desk.arm(FAVORITE, {
    limits: NO_LIMITS,
    armedUntil: null,
    money: HALF,
    ...changes,
  })
const pick = ({ store, owner, clock }: Desk, subaccount: number) =>
  setKalshiAccount(store, owner, clock.now(), subaccount)
const stop = ({ store, owner, clock }: Desk) =>
  stopBot(store, owner, clock.now())
const start = ({ store, owner, clock }: Desk) =>
  armBot(store, owner, clock.now(), null)

/** What an account holds of a market, by the exchange. */
const heldIn = (desk: Desk, subaccount: number, ticker = A): number =>
  desk.exchange.floor
    .account(0, subaccount)
    .positions.find((one) => one.ticker === ticker)?.qty ?? 0

/** The bot says that it is off, in this account, with its cash. */
const isOffIn = (desk: Desk, used: number, cash: number): Promise<void> =>
  desk.until(async () => {
    const status = await desk.status()
    expect(status).toMatchObject({
      state: "off",
      problem: null,
      accounts: { used, isBound: false },
    })
    // Kalshi tells its cash to a hundredth of a cent.
    expect(Math.abs((status?.cash ?? NaN) - cash)).toBeLessThan(100)
  })

/** Buys in the first window, and waits until the bot holds it. */
async function buys(desk: Desk, trader: Trader): Promise<void> {
  await turn(desk, 10, 86, 88)
  await desk.until(async () => {
    expect(positionOf(trader, A)).toBeGreaterThan(0)
    expect((await desk.status())?.openOrders).toEqual([])
  })
}

describe("another account at Kalshi", () => {
  it("is picked while the bot is stopped, and trades from the next start on", async () => {
    const { desk, trader, another } = await openDesk()
    await arm(desk)
    await running(desk)
    await buys(desk, trader)
    // Half of $500, at up to 98 cents.
    expect(sent(desk)[0]?.contracts).toBeGreaterThan(200)
    desk.settle(A, "no")
    await stop(desk)
    const { cash } = desk.exchange.floor.account(0, MAIN)
    await isOffIn(desk, MAIN, cash)
    const stopped = trader.state?.run

    await pick(desk, OTHER)
    await isOffIn(desk, OTHER, dollars(100))
    // It is still the owner who starts it.
    await desk.pass(300)
    expect(trader.state?.run).toEqual(stopped)
    desk.list(next)
    await start(desk)
    await running(desk)
    expect(trader.state?.run?.id).not.toBe(stopped?.id)
    // The loss of the day counts on, and none of it is the new run's.
    expect(await desk.status()).toMatchObject({ pnlRun: 0 })

    // A new process goes on in the same account.
    desk.kill(trader)
    const other = another()
    await toTurn(desk, 12, next)
    desk.show(next.ticker, 86, 88, PLENTY)
    await desk.until(() => {
      expect(positionOf(other, next.ticker)).toBeGreaterThan(0)
    })
    // Half of $100.
    expect(sent(desk)).toHaveLength(2)
    expect(sent(desk)[1]?.contracts).toBeLessThan(60)
    expect(heldIn(desk, OTHER, next.ticker)).toBeGreaterThan(0)
    expect(desk.exchange.floor.account(0, MAIN).cash).toBe(cash)
    expect(heldIn(desk, MAIN, next.ticker)).toBe(0)
    expect(turnedDown(desk)).toEqual([])
  })

  it("is listed with its cash, and picking it is enough for a key that is locked to it", async () => {
    const { desk, trader } = await openDesk({ lockedTo: OTHER })
    await arm(desk)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "starting",
        problem: expect.stringMatching(/Pick an account/) as string,
        accounts: {
          used: MAIN,
          usable: [{ subaccount: OTHER, cash: dollars(100) }],
          isBound: false,
        },
      })
    })
    await pick(desk, OTHER)
    await running(desk)
    await buys(desk, trader)
    expect(heldIn(desk, OTHER)).toBe(positionOf(trader, A))
    expect(await desk.status()).toMatchObject({
      problem: null,
      accounts: { used: OTHER, isBound: true },
    })
  })

  it("takes a bot that runs along at once, in a new run that needs no new start", async () => {
    const { desk, trader } = await openDesk()
    await arm(desk)
    await running(desk)
    const before = trader.state?.run?.id
    await pick(desk, OTHER)
    await desk.until(async () => {
      expect(trader.state?.run?.id).not.toBe(before)
      expect(await desk.status()).toMatchObject({
        state: "running",
        cash: dollars(100),
        accounts: {
          used: OTHER,
          usable: [
            { subaccount: MAIN, cash: dollars(500) },
            { subaccount: OTHER, cash: dollars(100) },
          ],
        },
      })
    })
    await buys(desk, trader)
    expect(heldIn(desk, OTHER)).toBe(positionOf(trader, A))
    expect(heldIn(desk, MAIN)).toBe(0)
  })

  it("waits until what the bot bought in the one before has its result", async () => {
    const { desk, trader } = await openDesk()
    await arm(desk)
    await running(desk)
    await buys(desk, trader)
    // The page refuses this. A purchase can come right after it has looked.
    await pick(desk, OTHER)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "starting",
        problem:
          "The bot still has orders, or contracts without a result, in the main account. Once they have ended it goes to subaccount 3.",
        accounts: { used: MAIN, isBound: true },
      })
    })
    await turn(desk, 9, 86, 88)
    await desk.pass(300)
    expect(sent(desk)).toHaveLength(1)
    desk.settle(A, "yes")
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "running",
        cash: dollars(100),
        accounts: { used: OTHER, isBound: false },
      })
    })
  })

  it("does not wait for what a person holds by hand", async () => {
    const { desk, trader } = await openDesk()
    const { floor } = desk.exchange
    await arm(desk)
    await running(desk)
    desk.show(A, 40, 60, PLENTY)
    floor.byHand(A, "bid", 6_000, 10 * CONTRACT)
    await desk.until(async () => {
      expect(positionOf(trader, A)).toBe(10 * CONTRACT)
      expect(await desk.status()).toMatchObject({
        accounts: { used: MAIN, isBound: false },
      })
    })
    await pick(desk, OTHER)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "running",
        problem: null,
        positions: [],
        accounts: { used: OTHER },
      })
    })
    expect(desk.held(A)).toBe(10 * CONTRACT)
  })

  it("stays when the commands are damaged later", async () => {
    const { desk, trader, another } = await openDesk()
    await pick(desk, OTHER)
    await isOffIn(desk, OTHER, dollars(100))
    desk.kill(trader)
    await desk.store.write("bot/owner/real/control.json", "{")
    const other = another()
    await desk.until(() => {
      expect(other.status).toMatchObject({
        state: "off",
        problem: expect.stringMatching(/cannot read/) as string,
        cash: dollars(100),
        accounts: { used: OTHER },
      })
    })
  })
})

describe("a bot for which nobody picked an account", () => {
  it.each([
    { setting: "", used: MAIN },
    { setting: "3", used: OTHER },
  ])(
    "goes on in the one of its server when KALSHI_TRADE_SUBACCOUNT is '$setting', also after a restart and a new start",
    async ({ setting, used }) => {
      const { desk, trader, another } = await openDesk({ setting })
      await arm(desk)
      await running(desk)
      const runId = trader.state?.run?.id
      desk.kill(trader)
      const other = another()
      await buys(desk, other)
      expect(other.state?.run?.id).toBe(runId)
      expect(heldIn(desk, used)).toBe(positionOf(other, A))
      expect(heldIn(desk, used === MAIN ? OTHER : MAIN)).toBe(0)
      expect(await desk.status()).toMatchObject({
        state: "running",
        accounts: { used },
      })
      desk.settle(A, "yes")
      await stop(desk)
      await start(desk)
      await running(desk)
      expect(await desk.status()).toMatchObject({ accounts: { used } })
      // Its books are as an older bot left them.
      expect(other.state).not.toHaveProperty("subaccount")
    }
  )

  it("keeps its run when the account that it is in is picked, and a pick wins over the setting", async () => {
    const { desk, trader } = await openDesk({ setting: "3" })
    await arm(desk)
    await running(desk)
    const runId = trader.state?.run?.id
    await pick(desk, OTHER)
    await desk.until(() => {
      expect(trader.state?.subaccount).toBe(OTHER)
    })
    await running(desk)
    expect(trader.state?.run?.id).toBe(runId)
    await pick(desk, MAIN)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "running",
        cash: dollars(500),
        accounts: { used: MAIN },
      })
    })
  })
})
