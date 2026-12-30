/**
 * The account at Kalshi that real money trades in, picked while the bot is on its
 * server: `accountPicked` and `changeAccount` in trader.ts. The setting of the server
 * by itself is in `subaccount.test.ts`.
 *
 * Real-money mode against the stand-in exchange on this computer. No order of
 * these tests leaves it.
 */
import type { BotControl, OrderGateway } from "@ktrader/core"
import { CONTRACT, DAY_PAUSE } from "@ktrader/core"
import { armBot, memoryStore, setKalshiAccount, stopBot } from "@ktrader/db"
import { windowSpec } from "@ktrader/kalshi/testing/markets"
import { afterEach, describe, expect, it } from "vitest"

import { readConfig } from "./config"
import {
  A,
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
  NO_LIMITS,
  PLENTY,
  running,
  sent,
  toTurn,
  turn,
  turnedDown,
} from "./testing/shared-account"
import type { Desk } from "./testing/shared-account"
import type { Trader, TraderOptions } from "./trader"

afterEach(stopAll)

const MAIN = 0
const OTHER = 3
/** Kalshi is asked for the cash and the contracts this rarely in truth. */
const AS_AT_KALSHI = { ...TIMING, positionsMs: 30_000, recheckMs: 5_000 }
const next = windowSpec(first.closeTs)

interface DeskOptions {
  setting?: string
  lockedTo?: number | null
  timing?: TraderOptions["timing"]
  /** Runs once, while the look is being saved that takes the books to subaccount 3. */
  whileMoving?: () => Promise<void>
  /** Sees every place that is opened, before the trader does. Null is the account of the server. */
  onOpen?: (gateway: OrderGateway, subaccount: number | null) => void
}

/** A desk with $500 in the main account and $100 in subaccount 3, and a trader whose server names `setting`. */
async function openDesk({
  setting = "",
  lockedTo = null,
  timing = TIMING,
  whileMoving,
  onOpen,
}: DeskOptions = {}): Promise<{
  desk: Desk
  trader: Trader
  another: () => Trader
}> {
  const store = memoryStore()
  const swap = store.compareAndSwap.bind(store)
  let isMoved = false
  store.compareAndSwap = async (name, body, expected) => {
    if (
      !isMoved &&
      name === "bot/owner/real/state.json" &&
      String(body).includes(`"subaccount":${OTHER}`)
    ) {
      isMoved = true
      await whileMoving?.()
    }
    return swap(name, body, expected)
  }
  const desk = await setUp("real", { store })
  const { exchange } = desk
  exchange.floor.open(dollars(500))
  exchange.floor.openSubaccount(OTHER, dollars(100))
  exchange.lockedTo = lockedTo
  const { switches } = readConfig({ KALSHI_TRADE_SUBACCOUNT: setting })
  const trader = (holder: string): Trader => {
    const opens = desk.openFor(holder, switches)
    return desk.trader(holder, {
      switches,
      timing,
      open(...about) {
        const venue = opens(...about)
        onOpen?.(venue.gateway, about[5] ?? null)
        return venue
      },
    })
  }
  return { desk, trader: trader("a"), another: () => trader("b") }
}

/** Lets everything run that waits for nothing outside this process. */
const settle = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve))

/** Holds the first answer about what lies in an account back until `tell`: what it holds and its cash, or that Kalshi failed. */
function holdBack(gateway: OrderGateway, fails = false) {
  let open: () => void = () => undefined
  const gate = new Promise<void>((resolve) => (open = resolve))
  const [positions, balance] = [
    gateway.positions.bind(gateway),
    gateway.balance.bind(gateway),
  ]
  const answers = Promise.all([positions(), balance()])
  const held = async <T>(answer: Promise<T>): Promise<T> => {
    const said = await answer
    await gate
    if (fails) throw new Error("Kalshi is busy.")
    return said
  }
  gateway.positions = () => held(answers.then(([said]) => said))
  gateway.balance = () => held(answers.then(([, said]) => said))
  return {
    /** Comes back once the trader has heard it. */
    async tell(): Promise<void> {
      await answers
      open()
      await settle()
    },
  }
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

/** What the bot keeps about all of its trades, whichever account they were in. */
async function recordOf(desk: Desk, trader: Trader) {
  const { pnlToday, pnlTotal } = (await desk.status()) ?? {}
  const { edge, account } = trader.state ?? {}
  return {
    pnlToday,
    pnlTotal,
    days: account?.days,
    tallies: Object.values(edge?.tallies ?? {}),
  }
}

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
    // The rule expects something of its order, so that the trade is measured.
    desk.setOdds(A, 0.95)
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
    const record = await recordOf(desk, trader)
    expect(record).toMatchObject({
      pnlToday: cash - dollars(500),
      pnlTotal: cash - dollars(500),
      tallies: [expect.objectContaining({ orders: 1 })],
    })

    await pick(desk, OTHER)
    await isOffIn(desk, OTHER, dollars(100))
    // It is still the owner who starts it.
    await desk.pass(300)
    expect(trader.state?.run).toEqual(stopped)
    desk.list(next)
    await start(desk)
    await running(desk)
    expect(trader.state?.run?.id).not.toBe(stopped?.id)
    // The loss of the day counts on, and none of it is the new run's. The record and the measured edge go along too.
    expect(await desk.status()).toMatchObject({ pnlRun: 0 })
    expect(await recordOf(desk, trader)).toEqual(record)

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
          usable: [{ subaccount: OTHER, cash: dollars(100), cashElsewhere: 0 }],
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
    // The list is asked for once a minute, and names the same cash as the rest of the page all the same.
    const status = await desk.status()
    expect(status?.cash).toBeLessThan(dollars(100))
    expect(status?.accounts?.usable).toEqual([
      { subaccount: MAIN, cash: dollars(500), cashElsewhere: 0 },
      { subaccount: OTHER, cash: status?.cash, cashElsewhere: 0 },
    ])
  })

  it("does not go on past a limit for the day that was reached in the one before", async () => {
    const { desk, trader } = await openDesk()
    await arm(desk)
    await running(desk)
    await buys(desk, trader)
    // The bot buys no more than the limit lets it lose, so the limit comes after the purchase.
    await desk.control({ limits: { ...NO_LIMITS, maxDailyLoss: dollars(20) } })
    desk.settle(A, "no")
    await desk.until(async () => {
      expect((await desk.status())?.problem).toBe(DAY_PAUSE)
    })
    await pick(desk, OTHER)
    desk.list(next)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "halted",
        cash: dollars(100),
        problem: DAY_PAUSE,
        accounts: { used: OTHER },
      })
    })
    await toTurn(desk, 12, next)
    desk.show(next.ticker, 86, 88, PLENTY)
    await desk.pass(300)
    expect(sent(desk)).toHaveLength(1)
  })

  it("is traded with its own cash from the first order on, also where a person holds contracts by hand", async () => {
    // The other tests ask five times a second, which would hide what the first answer says.
    const { desk, trader } = await openDesk({
      setting: "3",
      timing: AS_AT_KALSHI,
    })
    const { floor } = desk.exchange
    desk.show(A, 40, 60, PLENTY)
    floor.byHand(A, "bid", 6_000, 10 * CONTRACT)
    const { cash } = floor.account(0, MAIN)
    await arm(desk)
    await running(desk)
    expect((await desk.status())?.cash).toBe(dollars(100))
    await toTurn(desk, 11)
    await pick(desk, MAIN)
    await desk.until(async () => {
      const status = await desk.status()
      expect(status).toMatchObject({
        state: "running",
        accounts: { used: MAIN },
      })
      expect(Math.abs((status?.cash ?? NaN) - cash)).toBeLessThan(100)
    })
    await turn(desk, 10, 86, 88)
    await desk.until(() => {
      expect(sent(desk)).toHaveLength(1)
    })
    // Half of $494, at up to 98 cents and not half of $100.
    expect(sent(desk)[0]?.contracts).toBeGreaterThan(200)
    expect(turnedDown(desk)).toEqual([])
    // What the person holds is taken for that, and for no trade of the bot.
    await desk.until(() => {
      expect(trader.state?.byHand).toEqual({ [A]: 10 * CONTRACT })
    })
  })

  it("is traded with its own cash when the process ends before that account has answered", async () => {
    let silent: ReturnType<typeof holdBack> | null = null
    const { desk, trader, another } = await openDesk({
      setting: "3",
      timing: AS_AT_KALSHI,
      onOpen(gateway, subaccount) {
        // Only the first process gets no answer from there.
        if (subaccount === MAIN) silent ??= holdBack(gateway)
      },
    })
    const { floor } = desk.exchange
    desk.show(A, 40, 60, PLENTY)
    floor.byHand(A, "bid", 6_000, 10 * CONTRACT)
    const { cash } = floor.account(0, MAIN)
    await isOffIn(desk, OTHER, dollars(100))
    await pick(desk, MAIN)
    await desk.until(async () => {
      expect(silent).not.toBeNull()
      expect(await desk.status()).toMatchObject({
        // The list says what lies there, although the books do not know it yet.
        accounts: { used: MAIN, usable: [{ cash }, { cash: dollars(100) }] },
      })
    })
    expect(trader.state?.account.cash).toBe(dollars(100))
    desk.kill(trader)
    another()
    await isOffIn(desk, MAIN, cash)
  })

  it.each([
    { said: "what lies there", fails: false },
    { said: "that Kalshi failed", fails: true },
  ])(
    "is not taken for the one before, when that one says $said in the moment of the change",
    async ({ fails }) => {
      const places: {
        subaccount: number | null
        answer: ReturnType<typeof holdBack>
      }[] = []
      const { desk, trader } = await openDesk({
        onOpen(gateway, subaccount) {
          places.push({ subaccount, answer: holdBack(gateway, fails) })
        },
        whileMoving: async () => places[0]?.answer.tell(),
      })
      await pick(desk, OTHER)
      await desk.until(() => {
        expect(places.map(({ subaccount }) => subaccount)).toEqual([
          null,
          OTHER,
        ])
      })
      // The old answer is in the inbox if it was kept, so these looks would take it in.
      for (let i = 0; i < 3; i++) await trader.look(desk.clock.now())
      expect(trader.state?.account.cash).toBe(0)
      expect(trader.status?.problem).toBeNull()
      expect(places).toHaveLength(2)
    }
  )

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
