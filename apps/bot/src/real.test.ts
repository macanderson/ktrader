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
  later,
  LIMITS,
  positionOf,
  setUp,
  stopAll,
  TAKE,
  WAIT,
} from "./testing/exchange-desk"
import { venueOpener } from "./venues"

afterEach(stopAll)

/** What the bench has on offer. The ten contracts that the desk trades real money with do not all fit. */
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
    const { floor, requests } = desk.exchange
    desk.show(A, 45, 47)
    const theirs = floor.createGroup(3_000)
    const trader = desk.trader("a")
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        mode: "live",
        state: "off",
        cash: floor.account(0).cash,
      })
    })
    // Money that is paid in shows without a start as well.
    floor.deposit(200 * DOLLAR)
    await desk.until(() => {
      expect(trader.state?.account.cash).toBe(floor.account(0).cash)
    })
    expect(desk.created()).toEqual([])
    // It has only read the account.
    expect(requests.filter(({ call }) => !call.startsWith("GET "))).toEqual([])
    expect([...floor.groups.keys()]).toEqual([theirs.id])
  })

  it("reads the account again after a failure, and a late failure does not break off the first start", async () => {
    const desk = await setUp("real")
    const { exchange } = desk
    const balance = "GET /portfolio/balance"
    const refused = { kind: "refused", status: 403, code: "no" } as const
    exchange.trouble(balance, refused)
    desk.trader("a")
    await desk.until(async () => {
      expect((await desk.status())?.problem).toEqual(expect.any(String))
    })
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        problem: null,
        cash: exchange.floor.account(0).cash,
      })
    })

    const other = await setUp("real")
    let fail = (): void => undefined
    let opened = 0
    const open = other.openFor("b")
    other.trader("b", {
      open(...asked) {
        opened += 1
        const venue = open(...asked)
        const read = venue.gateway.balance.bind(venue.gateway)
        let isFirst = true
        venue.gateway.balance = () => {
          if (!isFirst) return read()
          isFirst = false
          return new Promise((_, reject) => {
            fail = () => {
              reject(new Error("Too late."))
            }
          })
        }
        return venue
      },
    })
    await other.pass(50)
    await other.arm(TAKE)
    // The next look reads the start and renews the lease. The failure comes in while that is being saved.
    other.clock.jump(700)
    const swap = other.store.compareAndSwap.bind(other.store)
    let hasFailed = false
    other.store.compareAndSwap = async (name, body, expected) => {
      if (!hasFailed && name.endsWith("/state.json")) {
        hasFailed = true
        fail()
        await later(5)
      }
      return swap(name, body, expected)
    }
    await other.until(() => {
      expect(hasFailed).toBe(true)
    })
    await other.until(async () => {
      expect((await other.status())?.state).toBe("running")
    })
    expect(opened).toBe(1)
  })

  it("takes a position that was bought by hand before the first start into its books, and its sale too", async () => {
    const desk = await setUp("real")
    const { floor } = desk.exchange
    desk.show(A, 45, 47)
    const byHand = (book: "bid" | "ask", price: number) =>
      floor.place({
        clientId: `by hand ${book}`,
        ticker: A,
        book,
        price,
        qty: CONTRACT,
        tif: "ioc",
        postOnly: false,
        reduceOnly: false,
        expiresTs: null,
        groupId: null,
      })
    byHand("bid", 4_700)
    expect(desk.held(A)).toBe(CONTRACT)
    // A person who trades on the same account is no fault: the books hold what the account holds, and the status has nothing to complain about.
    const trader = desk.trader("a")
    await desk.until(async () => {
      expect(positionOf(trader, A)).toBe(CONTRACT)
      expect(await desk.status()).toMatchObject({ state: "off", problem: null })
    })
    byHand("ask", 4_500)
    expect(desk.held(A)).toBe(0)
    await desk.until(async () => {
      expect(positionOf(trader, A)).toBe(0)
      expect(await desk.status()).toMatchObject({ state: "off", problem: null })
    })
  })

  it("changes nothing at Kalshi when it leaves or loses its lease before the first start", async () => {
    const desk = await setUp("real")
    const { requests } = desk.exchange
    const first = desk.trader("a")
    await desk.until(() => {
      expect(first.isHolding).toBe(true)
    })
    // Another process takes over, because this one was silent for too long.
    desk.clock.jump(2_500)
    const second = desk.trader("b")
    await second.look(desk.clock.now())
    expect(second.isHolding).toBe(true)
    await desk.until(() => {
      expect(first.isHolding).toBe(false)
    })
    second.leave()
    await desk.until(() => {
      expect(first.isHolding).toBe(true)
    })
    expect(requests.filter(({ call }) => !call.startsWith("GET "))).toEqual([])
  })

  it("clears away its own order group after a restart, and never another one", async () => {
    const desk = await setUp("real")
    const { floor } = desk.exchange
    desk.show(A, 45, 47)
    const theirs = floor.createGroup(3_000)
    const own = (): string[] =>
      [...floor.groups.keys()].filter((id) => id !== theirs.id)
    /** What was saved when the first order went out, so that the next process knows its group. */
    const savedAt: unknown[] = []
    const open = desk.openFor("a")
    const old = desk.trader("a", {
      open(...asked) {
        const venue = open(...asked)
        const place = venue.gateway.place.bind(venue.gateway)
        venue.gateway.place = async (request) => {
          savedAt.push((await readBotState(desk.store, desk.owner)).saved)
          return place(request)
        }
        return venue
      },
    })
    await desk.arm(WAIT)
    await desk.until(() => {
      expect(floor.resting()).toHaveLength(1)
    })
    const before = own()
    expect(before).toHaveLength(1)
    expect(savedAt[0]).toMatchObject({ groups: before })
    desk.kill(old)
    desk.clock.jump(2_500)
    desk.show(A, 45, 47)
    desk.trader("b")
    await desk.until(async () => {
      expect((await desk.status())?.state).toBe("running")
      expect(own()).toHaveLength(1)
      expect(own()).not.toEqual(before)
    })
    await stopBot(desk.store, desk.owner, desk.clock.now())
    await desk.until(async () => {
      expect((await desk.status())?.state).toBe("off")
      expect(floor.resting()).toEqual([])
    })
    expect(floor.groups.get(theirs.id)?.tripped).toBe(false)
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
    // A key that may only read says no at the first start.
    await desk.arm(TAKE)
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
