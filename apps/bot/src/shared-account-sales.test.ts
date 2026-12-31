/**
 * What a person bought by hand stays that person's. A sale of the bot is never
 * larger than what its own orders bought on that market, less what they sold, and
 * never larger than what the account still holds on that side.
 *
 * And what a sale of the bot lost counts when it sells, whichever run of the bot
 * bought what it sold.
 *
 * Real-money mode against the stand-in exchange on this computer. No order of
 * these tests leaves it.
 */
import { CONTRACT, tradeFee } from "@ktrader/core"
import { pnlOnDay, totalPnl } from "@ktrader/core/risk/account"
import { ruleWith } from "@ktrader/core/sim/testing"
import { afterEach, describe, expect, it } from "vitest"

import { gainOfRun } from "./saved"
import { A, CREATE, first, positionOf, stopAll } from "./testing/exchange-desk"
import {
  contracts,
  dollars,
  FAVORITE,
  NO_LIMITS,
  ownContracts,
  PLENTY,
  settled,
  started,
  turn,
  turnedDown,
} from "./testing/shared-account"
import type { Desk } from "./testing/shared-account"
import type { Trader } from "./trader"

afterEach(stopAll)

const ALL = PLENTY * CONTRACT
const PRICES = { bid: [[8_600, ALL]], ask: [[8_800, ALL]] } as const

/** A person buys YES at 88 cents, or NO at 14 cents, which the exchange counts as a sale of YES at 86. Nobody tells the bot. */
const byHand = (desk: Desk, side: "yes" | "no", n: number): void => {
  const { floor } = desk.exchange
  floor.setBook(A, PRICES)
  if (side === "yes") floor.byHand(A, "bid", 8_800, n * CONTRACT)
  else floor.byHand(A, "ask", 8_600, n * CONTRACT)
}

/** What the bot sold so far: contracts, order by order. */
const sales = (desk: Desk): number[] =>
  desk.exchange.requests
    .filter(({ call, body }) => call === CREATE && body?.side === "ask")
    .map(({ body }) => Number(body?.count))

const holds = (desk: Desk, trader: Trader, n: number): Promise<void> =>
  desk.until(() => {
    expect(positionOf(trader, A)).toBe(n * CONTRACT)
  })

/** The process ends and another one takes over, when the test asks for that. */
const maybeRestart = (desk: Desk, trader: Trader, restart: boolean): Trader => {
  if (!restart) return trader
  desk.kill(trader)
  return desk.trader("b")
}

/** The fee of a trade that fills at once, at so many cents. */
const fee = (cents: number, n: number): number =>
  tradeFee(cents * 100, n * CONTRACT, first.fees, "taker")

/** What the run on duty made by its own orders so far, after fees. */
const ownProfit = ({ state }: Trader): number =>
  state?.run ? gainOfRun(state, state.run).pnl : NaN

/** A rule that buys once, up to ten contracts, and the way that it gets out of them. */
const FILTERS = {
  secondsLeft: { min: 120, max: 900 },
  price: { min: 70, max: 99 },
  maxSpread: 20,
}
const WAYS_OUT = [
  {
    way: "a rule that sells a minute before the close",
    rule: ruleWith({
      filters: FILTERS,
      order: FAVORITE.order,
      exit: { beforeClose: 60 },
    }),
    sellNow: (desk: Desk): Promise<void> => {
      desk.clock.jump(first.closeTs - 50_000 - desk.clock.now())
      return Promise.resolve()
    },
  },
  {
    way: "a stop that sells what the bot holds",
    rule: ruleWith({
      filters: FILTERS,
      order: FAVORITE.order,
    }),
    sellNow: (desk: Desk): Promise<void> =>
      desk.control({ enabled: false, flattenOnStop: true }),
  },
].flatMap((one) => [
  { ...one, restart: false, name: one.way },
  { ...one, restart: true, name: `${one.way}, after a restart` },
])

describe.each(WAYS_OUT)("$name", ({ rule, sellNow, restart }) => {
  const TEN = {
    plan: { kind: "rule", rule, counted: false, checksum: null } as const,
    money: contracts(10),
  }

  it("sells its own ten contracts and leaves the four that a person bought before", async () => {
    const { desk, trader: old } = await started(dollars(100), TEN)
    byHand(desk, "yes", 4)
    await holds(desk, old, 4)
    // The owner chose ten contracts for every trade, whatever else is held there.
    desk.show(A, 86, 88, PLENTY)
    await holds(desk, old, 14)
    await settled(desk, old)
    expect(ownContracts(old, A)).toBe(10)
    const trader = maybeRestart(desk, old, restart)
    await holds(desk, trader, 14)
    await sellNow(desk)
    await holds(desk, trader, 4)
    await settled(desk, trader)
    expect(sales(desk)).toEqual([10])
    expect(desk.held(A)).toBe(4 * CONTRACT)
    expect(turnedDown(desk)).toEqual([])
  })

  it("sells its own ten contracts and leaves the five that a person bought after", async () => {
    const { desk, trader: old } = await started(dollars(100), TEN)
    desk.show(A, 86, 88, PLENTY)
    await holds(desk, old, 10)
    await settled(desk, old)
    byHand(desk, "yes", 5)
    await holds(desk, old, 15)
    const trader = maybeRestart(desk, old, restart)
    await holds(desk, trader, 15)
    await sellNow(desk)
    await holds(desk, trader, 5)
    await settled(desk, trader)
    expect(sales(desk)).toEqual([10])
    expect(desk.held(A)).toBe(5 * CONTRACT)
    // Ten contracts, bought at 88 cents and sold at 86.
    expect(ownProfit(trader)).toBe(-dollars(0.2) - fee(88, 10) - fee(86, 10))
    expect(turnedDown(desk)).toEqual([])
  })

  it("sells the six that are left when a person's four on the other side closed a part of its ten", async () => {
    const { desk, trader: old } = await started(dollars(100), TEN)
    desk.show(A, 86, 88, PLENTY)
    await holds(desk, old, 10)
    await settled(desk, old)
    byHand(desk, "no", 4)
    await holds(desk, old, 6)
    const trader = maybeRestart(desk, old, restart)
    await holds(desk, trader, 6)
    await sellNow(desk)
    await holds(desk, trader, 0)
    await settled(desk, trader)
    expect(sales(desk)).toEqual([6])
    // The four that the person's trade closed are still the strategy's, and the result judges them.
    expect(ownContracts(trader, A)).toBe(4)
    expect(turnedDown(desk)).toEqual([])
  })

  it("sells nothing when a person's trades on the other side turned the position around", async () => {
    const { desk, trader: old } = await started(dollars(100), TEN)
    desk.show(A, 86, 88, PLENTY)
    await holds(desk, old, 10)
    await settled(desk, old)
    byHand(desk, "no", 14)
    await holds(desk, old, -4)
    const trader = maybeRestart(desk, old, restart)
    await holds(desk, trader, -4)
    await sellNow(desk)
    await desk.pass(600)
    expect(sales(desk)).toEqual([])
    // The person's four contracts of NO are untouched.
    expect(desk.held(A)).toBe(-4 * CONTRACT)
    expect(ownContracts(trader, A)).toBe(10)
  })
})

it("leaves what a person bought while the bot had to start its run again", async () => {
  const { desk, trader } = await started(dollars(100), {
    plan: {
      kind: "rule",
      rule: WAYS_OUT[0]!.rule,
      counted: false,
      checksum: null,
    },
    money: contracts(10),
  })
  const { floor } = desk.exchange
  desk.show(A, 86, 88, PLENTY)
  await holds(desk, trader, 10)
  await settled(desk, trader)
  const first = trader.state?.run?.id
  // Kalshi stops the bot's order group. The run ends over it, and the bot reads the exchange again and starts the next one by itself.
  for (const { id } of floor.groups.values()) floor.trip(id)
  await desk.until(() => {
    expect(trader.state?.run).toMatchObject({ stopReason: "too_many_errors" })
  })
  byHand(desk, "yes", 5)
  await desk.until(() => {
    expect(trader.state?.run?.id).not.toBe(first)
    expect(trader.state?.run).toMatchObject({ endedTs: null })
    expect(positionOf(trader, A)).toBe(15 * CONTRACT)
  })
  expect(trader.state?.byHand).toEqual({ [A]: 5 * CONTRACT })
  await WAYS_OUT[0]!.sellNow(desk)
  await holds(desk, trader, 5)
  await settled(desk, trader)
  expect(sales(desk)).toEqual([10])
  expect(desk.held(A)).toBe(5 * CONTRACT)
})

/** A rule that buys one side from 55 cents on, once a run. Another side or spread is another strategy. */
const once = (maxSpread: number, side: "yes" | "no" = "yes", every?: number) =>
  ruleWith({
    ...(every && { every }),
    entry: { kind: "always", side },
    filters: {
      secondsLeft: { min: 120, max: 900 },
      price: { min: 55, max: 99 },
      maxSpread,
    },
    order: FAVORITE.order,
  })

describe("a run sells what an earlier run of the bot bought", () => {
  const TEN = {
    plan: {
      kind: "rule",
      rule: once(20),
      counted: false,
      checksum: null,
    } as const,
    money: contracts(10),
  }

  const today = (desk: Desk, trader: Trader): number =>
    pnlOnDay(trader.state!.account, desk.clock.now())

  /** Another strategy is chosen, so the next run starts. What the last one holds stays. */
  const nextRun = async (
    desk: Desk,
    trader: Trader,
    size: number,
    rule: ReturnType<typeof once>
  ): Promise<void> => {
    const last = trader.state?.run?.id
    desk.clock.jump(1_000)
    await desk.arm(rule, {
      limits: NO_LIMITS,
      armedUntil: null,
      money: contracts(size),
    })
    await desk.until(() => {
      expect(trader.state?.run?.id).not.toBe(last)
      expect(trader.state?.run).toMatchObject({ endedTs: null })
    })
  }

  /** Run A buys ten YES at 60 cents. Run B starts, and its stop sells them at 40. */
  const soldByTheNextRun = async (
    desk: Desk,
    trader: Trader,
    held: number
  ): Promise<Trader> => {
    desk.show(A, 58, 60, PLENTY)
    await holds(desk, trader, held + 10)
    await settled(desk, trader)
    desk.show(A, 40, 42, PLENTY)
    await nextRun(desk, trader, 10, once(19))
    await holds(desk, trader, held + 10)
    await desk.control({ enabled: false, flattenOnStop: true })
    await holds(desk, trader, held)
    await settled(desk, trader)
    return trader
  }

  /** Ten contracts, bought at 60 cents and sold at 40. */
  const LOST = -dollars(2) - fee(60, 10) - fee(40, 10)

  it("counts the loss on the day of the sale, and the result changes nothing", async () => {
    const { desk, trader } = await started(dollars(100), TEN)
    await soldByTheNextRun(desk, trader, 0)
    expect(sales(desk)).toEqual([10])
    expect(today(desk, trader)).toBe(LOST)
    expect(trader.state?.lossBase).toBeNull()
    expect(await desk.status()).toMatchObject({
      pnlToday: LOST,
      pnlTotal: LOST,
    })

    desk.settle(A, "no")
    await desk.until(() => {
      expect(trader.state?.account.results[A]).toBe("no")
      expect(trader.state?.shares).toEqual({})
    })
    await settled(desk, trader)
    expect(today(desk, trader)).toBe(LOST)
    expect(totalPnl(trader.state!.account)).toBe(LOST)
    expect(trader.state?.lossBase).toBeNull()
  })

  it("counts the loss when the next run buys the other side, and keeps the account's own cost", async () => {
    const { desk, trader } = await started(dollars(100), TEN)
    desk.show(A, 58, 60, PLENTY)
    await holds(desk, trader, 10)
    await settled(desk, trader)
    // Run B buys five NO at 60 cents, which closes five of A's contracts at 40.
    desk.show(A, 50, 52, PLENTY)
    await nextRun(desk, trader, 5, once(20, "no", 60))
    await turn(desk, 12, 40, 42)
    await holds(desk, trader, 5)
    await settled(desk, trader)
    const netted = -dollars(1) - fee(60, 10) - fee(40, 5)
    expect(today(desk, trader)).toBe(netted)
    expect(trader.state?.lossBase).toBeNull()
    // Run C buys five YES again. Nothing is made or lost by a purchase but its fee.
    desk.show(A, 50, 52, PLENTY)
    await nextRun(desk, trader, 5, once(19, "yes", 60))
    await turn(desk, 10, 78, 80)
    await holds(desk, trader, 10)
    await settled(desk, trader)
    expect(today(desk, trader)).toBe(netted - fee(80, 5))
    expect(trader.state?.lossBase).toBeNull()

    desk.settle(A, "no")
    await desk.until(() => {
      expect(trader.state?.shares).toEqual({})
    })
    await settled(desk, trader)
    // Five that had cost 60 cents and five that had cost 80 are lost.
    expect(today(desk, trader)).toBe(netted - fee(80, 5) - dollars(7))
    expect(trader.state?.lossBase).toBeNull()
  })

  it("counts the bot's own loss where a person holds contracts beside it at another price", async () => {
    const { desk, trader } = await started(dollars(100), TEN)
    byHand(desk, "yes", 4)
    await holds(desk, trader, 4)
    await settled(desk, trader)
    await soldByTheNextRun(desk, trader, 4)
    expect(sales(desk)).toEqual([10])
    expect(today(desk, trader)).toBe(LOST)

    desk.settle(A, "no")
    await desk.until(() => {
      expect(trader.state?.shares).toEqual({})
    })
    await settled(desk, trader)
    // The person's four are lost as well. They are not the bot's loss.
    expect(today(desk, trader)).toBe(LOST)
  })

  it("counts the bot's own loss after a person bought and sold again, also after a restart", async () => {
    const { desk, trader: old } = await started(dollars(100), TEN)
    desk.show(A, 58, 60, PLENTY)
    await holds(desk, old, 10)
    await settled(desk, old)
    // The person's ten at 88 cents change what the account says a contract cost.
    byHand(desk, "yes", 10)
    await holds(desk, old, 20)
    byHand(desk, "no", 10)
    await holds(desk, old, 10)
    await settled(desk, old)
    const trader = maybeRestart(desk, old, true)
    desk.show(A, 40, 42, PLENTY)
    await holds(desk, trader, 10)
    await nextRun(desk, trader, 10, once(19))
    await desk.control({ enabled: false, flattenOnStop: true })
    await holds(desk, trader, 0)
    await settled(desk, trader)
    expect(today(desk, trader)).toBe(LOST)
  })
})
