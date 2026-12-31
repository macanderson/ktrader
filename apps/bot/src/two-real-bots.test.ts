/**
 * Several bots with real money on one account, through the real gateway against the
 * stand-in exchange: each uses its share, keeps its own books and its own profit, and
 * none of them takes the trades of another for its own or for trades by hand.
 */
import { CONTRACT, DOLLAR } from "@ktrader/core"
import type { BotMoney, MarketSpec } from "@ktrader/core"
import { cashPeers, sharersOf } from "@ktrader/core/bots/capital"
import type { Allotment } from "@ktrader/core/bots/capital"
import {
  addBot,
  type BotList,
  type ListedBot,
  OLD_BOTS,
  withShares,
} from "@ktrader/core/bots/list"
import { botOfRun } from "@ktrader/core/bots/run-id"
import { ruleWith } from "@ktrader/core/sim/testing"
import type { BotOwner } from "@ktrader/db"
import {
  changeBotControl,
  ownerOfBot,
  readBotStatus,
  setKalshiAccount,
} from "@ktrader/db"
import { NOON, windowSpec } from "@ktrader/kalshi/testing/markets"
import { afterEach, describe, expect, it } from "vitest"

import type { VenueSwitches } from "./config"
import { Crew } from "./crew"
import { openShared, wordOf } from "./shared-capital"
import { OWNER } from "./testing/bench"
import { A, positionOf, setUp, stopAll } from "./testing/exchange-desk"
import { NO_LIMITS } from "./testing/shared-account"
import type { Trader } from "./trader"

afterEach(stopAll)

const ETHER: MarketSpec = windowSpec(NOON, {
  ticker: "KXETH15M-27JAN051215-15",
  seriesTicker: "KXETH15M",
  coin: "eth",
})
const E = ETHER.ticker
/** Buys YES once at the price on offer. */
const ONCE = ruleWith({ maxEntries: 1 })
/** Half of what the bot takes its account to be worth, so that a size shows what that is. */
const HALF: BotMoney = {
  bankroll: 0,
  openedTs: 0,
  sizing: { kind: "percent", percent: 50 },
  minTrade: 0,
  maxTrade: null,
}
const NEW_BOT = {
  id: "b00001",
  name: "Ether",
  side: "real",
  series: "KXETH15M",
  share: 4_000,
  version: null,
  createdTs: 1,
} as const

/**
 * $1,000 on one account, the old bot on Bitcoin with 60 percent and a new one on Ether with 40.
 * `switches` names the account that they trade in until one is picked.
 */
async function account(
  switches: VenueSwitches = { allowDemo: false },
  paidIn: "where they trade" | "elsewhere" = "where they trade"
) {
  const desk = await setUp("real")
  const { floor } = desk.exchange
  if (paidIn === "elsewhere") {
    floor.open(0, 0)
    floor.deposit(1_000 * DOLLAR, 0)
  } else floor.open(1_000 * DOLLAR, 0)
  desk.list(ETHER)
  const crew = new Crew()
  const share = (bots: BotList): void => crew.read({ bots, changed: {} })
  share(addBot(OLD_BOTS, NEW_BOT))
  const words: string[] = []

  const bot = (id: string, series: string) => {
    const listed = crew.bots.find((one) => one.id === id) as ListedBot
    const owner: BotOwner = ownerOfBot(OWNER, listed)
    let allotment: Allotment | null = null
    const trader: Trader = desk.trader(id, {
      viewer: owner,
      switches,
      open: openShared(
        desk.openFor(id, switches),
        listed,
        crew,
        switches,
        (now) => (allotment = now)
      ),
      series: { updown: series, ladder: series },
      allotment: () => allotment,
      cashPeers: (at) => cashPeers(sharersOf(crew.claims(), id, at), id),
      log: (_, text) => void words.push(`${id}: ${text}`),
    })
    const say = (): void => {
      const { state } = trader
      if (state)
        crew.say(id, {
          ...wordOf(state, [series], switches),
          ...trader.cashPlace,
        })
    }
    return {
      trader,
      say,
      pick: (subaccount: number) =>
        setKalshiAccount(desk.store, owner, desk.clock.now(), subaccount),
      status: () => readBotStatus(desk.store, owner),
      turn: (enabled: boolean) =>
        changeBotControl(desk.store, owner, desk.clock.now(), () => ({
          enabled,
          mode: "live",
          plan: { kind: "rule", rule: ONCE, counted: false, checksum: null },
          limits: NO_LIMITS,
          armedTs: desk.clock.now(),
          armedUntil: null,
          flattenOnStop: false,
          money: HALF,
        })),
    }
  }
  const bitcoin = bot("real", "KXBTC15M")
  const ether = bot("b00001", "KXETH15M")
  const until: typeof desk.until = (check) =>
    desk.until(() => {
      bitcoin.say()
      ether.say()
      return check()
    })
  return { desk, bitcoin, ether, until, share, crew, words }
}

const isOn = ({ trader }: { trader: Trader }): void =>
  expect(trader.state?.run?.endedTs).toBeNull()

describe("two bots with real money on one account", () => {
  it("each stake their share of what is there at the time of the trade", async () => {
    const { desk, bitcoin, ether, until, words } = await account()
    await bitcoin.turn(true)
    await ether.turn(true)
    // Both are on before there is a price to buy at.
    await until(() => {
      isOn(bitcoin)
      isOn(ether)
    })
    await until(() =>
      expect([
        bitcoin.trader.state?.account.cash,
        ether.trader.state?.account.cash,
      ]).toEqual([600 * DOLLAR, 400 * DOLLAR])
    )
    desk.show(A, 48, 50, 5_000)
    desk.show(E, 48, 50, 5_000)
    await until(() => {
      expect(positionOf(bitcoin.trader, A)).toBeGreaterThan(0)
      expect(positionOf(ether.trader, E)).toBeGreaterThan(0)
    })
    // Half of $600 and half of $400 at 50 cents, a little less for the fees.
    const [much, less] = [
      positionOf(bitcoin.trader, A) / CONTRACT,
      positionOf(ether.trader, E) / CONTRACT,
    ]
    expect(much).toBeGreaterThan(560)
    expect(much).toBeLessThanOrEqual(600)
    expect(less).toBeGreaterThan(370)
    expect(less).toBeLessThanOrEqual(400)
    // Neither holds, sees or explains away what the other bought.
    await desk.pass(600)
    expect(positionOf(bitcoin.trader, E)).toBe(0)
    expect(positionOf(ether.trader, A)).toBe(0)
    isOn(bitcoin)
    isOn(ether)
    expect(words.filter((one) => one.includes("by hand"))).toEqual([])
    expect(desk.created().map((id) => id.split("-")[0]?.slice(-6))).toContain(
      "b00001"
    )
    expect(await ether.status()).toMatchObject({
      capital: { of: 4_000, whole: 10_000 },
      problem: null,
    })
  })

  it("each have a profit of their own, and what one wins is capital for both", async () => {
    const { desk, bitcoin, ether, until } = await account()
    await bitcoin.turn(true)
    await ether.turn(true)
    await until(() => {
      isOn(bitcoin)
      isOn(ether)
      expect(ether.trader.state?.account.cash).toBe(400 * DOLLAR)
    })
    desk.show(A, 48, 50, 5_000)
    await until(() =>
      expect(positionOf(bitcoin.trader, A)).toBeGreaterThan(500)
    )
    const won = (positionOf(bitcoin.trader, A) / CONTRACT) * 0.5
    desk.settle(A, "yes")
    await until(async () => {
      expect(positionOf(bitcoin.trader, A)).toBe(0)
      const [first, second] = [await bitcoin.status(), await ether.status()]
      // About $290 of profit, less the fees.
      expect((first?.pnlRun ?? 0) / DOLLAR).toBeGreaterThan(won - 25)
      expect((first?.pnlRun ?? 0) / DOLLAR).toBeLessThanOrEqual(won)
      expect(second?.pnlRun).toBe(0)
      expect(second?.pnlToday).toBe(0)
      const all = (first?.capital?.all ?? 0) / DOLLAR
      expect(all).toBeGreaterThan(1_200)
      expect((second?.worth ?? 0) / DOLLAR).toBeCloseTo(all * 0.4, 1)
      expect((first?.worth ?? 0) / DOLLAR).toBeCloseTo(all * 0.6, 1)
    })
    expect(
      botOfRun({ id: ether.trader.state?.run?.id ?? "", mode: "live" })
    ).toBe("b00001")
  })

  it("leave nothing unused: a bot that is alone at work has all of the capital", async () => {
    const { desk, bitcoin, ether, until } = await account()
    await ether.turn(true)
    await until(() => {
      isOn(ether)
      expect(bitcoin.trader.state).not.toBeNull()
      expect(ether.trader.state?.account.cash).toBe(1_000 * DOLLAR)
    })
    // The other one starts, and each goes to its own share.
    await bitcoin.turn(true)
    await until(() => {
      isOn(bitcoin)
      expect([
        bitcoin.trader.state?.account.cash,
        ether.trader.state?.account.cash,
      ]).toEqual([600 * DOLLAR, 400 * DOLLAR])
    })
    await bitcoin.turn(false)
    await until(() =>
      expect(ether.trader.state?.account.cash).toBe(1_000 * DOLLAR)
    )
    desk.show(E, 48, 50, 5_000)
    await until(() =>
      expect(positionOf(ether.trader, E) / CONTRACT).toBeGreaterThan(900)
    )
  })

  it("bring cash from another of Kalshi's exchanges once, and share it like the rest", async () => {
    const { desk, bitcoin, ether, until, words } = await account(
      { allowDemo: false },
      "elsewhere"
    )
    await bitcoin.turn(true)
    await ether.turn(true)
    await until(() => {
      isOn(bitcoin)
      isOn(ether)
    })
    await until(async () => {
      desk.clock.jump(100)
      expect([
        bitcoin.trader.state?.account.cash,
        ether.trader.state?.account.cash,
      ]).toEqual([600 * DOLLAR, 400 * DOLLAR])
      expect((await ether.status())?.worth).toBe(400 * DOLLAR)
    })
    const moves = desk.exchange.requests.filter(
      ({ call }) => call === "POST /portfolio/intra_exchange_instance_transfer"
    )
    expect(moves).toHaveLength(1)
    expect(words.filter((one) => one.includes("could not be moved"))).toEqual(
      []
    )
    expect((await bitcoin.status())?.pnlTotal).toBe(0)
    expect((await ether.status())?.pnlTotal).toBe(0)
  })

  it("share only while they trade in the same account at Kalshi", async () => {
    const { desk, bitcoin, ether, until } = await account()
    desk.exchange.floor.openSubaccount(3, 200 * DOLLAR)
    await bitcoin.turn(true)
    await ether.turn(true)
    const have = (first: number, second: number) =>
      until(() => {
        isOn(bitcoin)
        isOn(ether)
        expect([
          bitcoin.trader.state?.account.cash,
          ether.trader.state?.account.cash,
        ]).toEqual([first * DOLLAR, second * DOLLAR])
      })
    await have(600, 400)
    // Each is alone in its account, so nothing lies idle in either.
    await bitcoin.pick(3)
    await have(200, 1_000)
    await ether.pick(3)
    await have(120, 80)
  })

  it("share the account that the server names while nobody picked one", async () => {
    const { desk, bitcoin, ether, until } = await account({
      allowDemo: false,
      tradeSubaccount: 3,
    })
    desk.exchange.floor.openSubaccount(3, 200 * DOLLAR)
    await bitcoin.turn(true)
    await ether.turn(true)
    await until(() =>
      expect([
        bitcoin.trader.state?.account.cash,
        ether.trader.state?.account.cash,
      ]).toEqual([120 * DOLLAR, 80 * DOLLAR])
    )
  })

  it("each show all of the cash of the account that they share, not their part", async () => {
    const { desk, bitcoin, ether, until } = await account()
    desk.exchange.floor.openSubaccount(3, 200 * DOLLAR)
    await bitcoin.turn(true)
    await ether.turn(true)
    const usable = [
      { subaccount: 0, cash: 1_000 * DOLLAR, cashElsewhere: 0 },
      { subaccount: 3, cash: 200 * DOLLAR, cashElsewhere: 0 },
    ]
    await until(async () => {
      expect(await bitcoin.status()).toMatchObject({
        cash: 600 * DOLLAR,
        accounts: { used: 0, usable },
      })
      expect(await ether.status()).toMatchObject({
        cash: 400 * DOLLAR,
        accounts: { used: 0, usable },
      })
    })
  })

  it("follow new shares while they run, without a new run and without a profit from it", async () => {
    const { crew, bitcoin, ether, until, share } = await account()
    await bitcoin.turn(true)
    await ether.turn(true)
    await until(() => {
      isOn(bitcoin)
      isOn(ether)
      expect(ether.trader.state?.account.cash).toBe(400 * DOLLAR)
    })
    const run = ether.trader.state?.run?.id
    share(withShares(crew.list?.bots ?? [], { b00001: 9_000 }))
    await until(() =>
      expect([
        bitcoin.trader.state?.account.cash,
        ether.trader.state?.account.cash,
      ]).toEqual([100 * DOLLAR, 900 * DOLLAR])
    )
    expect(ether.trader.state?.run?.id).toBe(run)
    expect((await ether.status())?.pnlTotal).toBe(0)
    expect((await bitcoin.status())?.pnlTotal).toBe(0)
  })
})
