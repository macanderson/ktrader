/**
 * One account, three users: the bot, a person who trades by hand, and a person
 * who pays money in and takes it out. These tests are about the person who
 * trades by hand: nothing that person does ends a run, the books hold what the
 * exchange holds, and only the bot's own orders are the strategy's trades.
 *
 * Real-money mode against the stand-in exchange on this computer. No order of
 * these tests leaves it.
 */
import { CONTRACT, tradeFee } from "@ktrader/core"
import { NOON, windowSpec } from "@ktrader/kalshi/testing/markets"
import { afterEach, describe, expect, it } from "vitest"

import { gainOfRun } from "./saved"
import { A, first, positionOf, stopAll } from "./testing/exchange-desk"
import {
  BID_FIRST,
  contracts,
  dollars,
  NO_LIMITS,
  ownContracts,
  PLENTY,
  running,
  seconds,
  sent,
  settled,
  started,
  toTurn,
  turn,
  turnedDown,
} from "./testing/shared-account"
import type { Desk } from "./testing/shared-account"
import type { Trader } from "./trader"

afterEach(stopAll)

const ALL = PLENTY * CONTRACT
/** Ten contracts an order, and no more than $10 at risk on one market. */
const TEN = {
  money: contracts(10),
  limits: { ...NO_LIMITS, maxMarketLoss: dollars(10) },
}

/** A person trades on the first market: buys YES at 88 cents, or sells YES at 86. Nobody tells the bot. */
const byHand = (desk: Desk, what: "buys" | "sells", n: number): void => {
  const { floor } = desk.exchange
  floor.setBook(A, { bid: [[8_600, ALL]], ask: [[8_800, ALL]] })
  if (what === "buys") floor.byHand(A, "bid", 8_800, n * CONTRACT)
  else floor.byHand(A, "ask", 8_600, n * CONTRACT)
}

/** The fee of a trade that fills at once, at so many cents. */
const fee = (cents: number, n: number): number =>
  tradeFee(cents * 100, n * CONTRACT, first.fees, "taker")

/** What the run on duty made by its own orders so far, after fees. */
const ownProfit = (trader: Trader): number => {
  const { state } = trader
  return state?.run ? gainOfRun(state, state.run).pnl : NaN
}

/** The process ends and another one takes over, when the test asks for that. */
const maybeRestart = (desk: Desk, trader: Trader, restart: boolean): Trader => {
  if (!restart) return trader
  desk.kill(trader)
  return desk.trader("b")
}

const stillRunning = async (desk: Desk, runId: string | undefined) => {
  const stops = (await desk.signals()).filter(({ kind }) => kind === "stop")
  expect(stops).toEqual([])
  expect(await desk.status()).toMatchObject({
    runId,
    state: "running",
    stopReason: null,
  })
}

describe.each([
  { name: "", restart: false },
  { name: " when the bot's program starts again in the middle", restart: true },
])(
  "a person trades by hand on a market the bot follows$name",
  ({ restart }) => {
    it("buys less when a person bought the same side, and the trade by hand is not the strategy's", async () => {
      const { desk, trader: old } = await started(dollars(100), TEN)
      const runId = old.state?.run?.id
      // The rule puts YES at 95%, so the bot's own order has an edge to measure.
      desk.setOdds(A, 0.95)
      byHand(desk, "buys", 5)
      const trader = maybeRestart(desk, old, restart)
      // The books hold what the account holds, and the run holds nothing of it.
      await desk.until(() => {
        expect(positionOf(trader, A)).toBe(5 * CONTRACT)
      })
      expect(ownContracts(trader, A)).toBe(0)
      await stillRunning(desk, runId)

      await turn(desk, 13, 86, 88)
      await desk.until(() => {
        expect(sent(desk)).toHaveLength(1)
      })
      await settled(desk, trader)
      // $10 may be at risk on this market, and the $4.40 of the person's five contracts are part of it. The rest pays for 5.69 at 98 cents with the fee and a cent of room.
      expect(sent(desk)).toEqual([{ contracts: 5.69, cents: 98 }])
      expect(positionOf(trader, A)).toBe(5 * CONTRACT + 569)
      expect(ownContracts(trader, A)).toBe(5.69)
      // The measure of the edge has the bot's own contracts, and nothing of the person's.
      expect(trader.state?.edge.open[A]?.[runId ?? ""]).toMatchObject({
        qty: 569,
        mixed: false,
      })

      desk.settle(A, "yes")
      await desk.until(() => {
        expect(ownProfit(trader)).toBe(
          569 * 1_200 - tradeFee(8_800, 569, first.fees, "taker")
        )
      })
      await settled(desk, trader)
      expect(turnedDown(desk)).toEqual([])
      await stillRunning(desk, runId)
    })

    it("judges the bot's order by the result when a person sold its contracts before", async () => {
      const { desk, trader: old } = await started(dollars(100), TEN)
      const runId = old.state?.run?.id
      await turn(desk, 13, 86, 88)
      await desk.until(() => {
        expect(positionOf(old, A)).toBe(10 * CONTRACT)
      })
      await settled(desk, old)
      byHand(desk, "sells", 10)
      const trader = maybeRestart(desk, old, restart)
      // The account holds nothing there any more. The run still has its ten contracts to be judged.
      await desk.until(() => {
        expect(positionOf(trader, A)).toBe(0)
      })
      await settled(desk, trader)
      expect(ownContracts(trader, A)).toBe(10)
      await stillRunning(desk, runId)

      desk.settle(A, "yes")
      await desk.until(() => {
        expect(ownProfit(trader)).toBe(10 * dollars(0.12) - fee(88, 10))
      })
      // The cash is the exchange's: it paid nothing for contracts that were sold.
      await settled(desk, trader)
      await stillRunning(desk, runId)
    })
  }
)

describe("a person trades by hand", () => {
  it.each(["yes", "no"] as const)(
    "beside the bot, and %s wins: what the bot reports is of its own orders alone",
    async (outcome) => {
      const told: string[] = []
      const { desk, trader } = await started(
        dollars(100),
        { money: contracts(10), limits: NO_LIMITS },
        0,
        { trace: ({ text }) => void told.push(text) }
      )
      byHand(desk, "buys", 5)
      await desk.until(() => {
        expect(positionOf(trader, A)).toBe(5 * CONTRACT)
      })
      // The account holds five contracts, and none of them is a trade of the bot.
      expect((await desk.status())?.ownPositions).toEqual([])
      await turn(desk, 13, 86, 88)
      await desk.until(() => {
        expect(positionOf(trader, A)).toBe(15 * CONTRACT)
      })
      await settled(desk, trader)
      const holding = await desk.status()
      expect(holding?.positions).toMatchObject([{ qty: 15 * CONTRACT }])
      expect(holding?.ownPositions).toMatchObject([
        { ticker: A, qty: 10 * CONTRACT, cost: 10 * dollars(0.88) },
      ])

      desk.settle(A, outcome)
      const made = 10 * dollars(outcome === "yes" ? 0.12 : -0.88) - fee(88, 10)
      await desk.until(() => {
        expect(ownProfit(trader)).toBe(made)
      })
      await settled(desk, trader)
      expect(await desk.status()).toMatchObject({
        pnlRun: made,
        pnlToday: made,
        pnlTotal: made,
        ownPositions: [],
      })
      expect(told.filter((text) => text.startsWith("Settled"))).toEqual([
        outcome === "yes"
          ? "Settled: UP. Held 10 UP, made $1.20 before fees."
          : "Settled: DOWN. Held 10 UP, lost $8.80 before fees.",
      ])
    }
  )

  it("holds the other side: the bot buys its signal, and the books say what the exchange says", async () => {
    const { desk, trader } = await started(dollars(100), TEN)
    const runId = trader.state?.run?.id
    byHand(desk, "sells", 5)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(-5 * CONTRACT)
    })
    await turn(desk, 13, 86, 88)
    await desk.until(() => {
      expect(sent(desk)).toEqual([{ contracts: 10, cents: 98 }])
    })
    await settled(desk, trader)
    // The exchange nets the two.
    expect(desk.held(A)).toBe(5 * CONTRACT)
    expect(positionOf(trader, A)).toBe(5 * CONTRACT)
    expect(ownContracts(trader, A)).toBe(10)
    await stillRunning(desk, runId)
  })

  it("knows the cash in the same look in which it learns of the trade, also when money was paid in at the same time", async () => {
    const { desk, trader } = await started(dollars(100), TEN)
    const { floor } = desk.exchange
    floor.deposit(dollars(50))
    byHand(desk, "buys", 5)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(5 * CONTRACT)
    })
    // The exchange tells its cash to a hundredth of a cent.
    expect(
      Math.abs((trader.state?.account.cash ?? NaN) - floor.cash)
    ).toBeLessThan(100)
  })

  it("on a market that the bot does not follow: only the cash moves", async () => {
    const { desk, trader } = await started(dollars(100), TEN)
    const { floor } = desk.exchange
    const runId = trader.state?.run?.id
    await turn(desk, 13, 86, 88)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(10 * CONTRACT)
    })
    await settled(desk, trader)
    const before = ownProfit(trader)
    // A market of another hour, which nobody told the bot about.
    const other = windowSpec(NOON + 3_600_000)
    floor.addMarket({ ...other, openTs: NOON })
    floor.setBook(other.ticker, { bid: [[4_000, ALL]], ask: [[4_200, ALL]] })
    floor.byHand(other.ticker, "bid", 4_200, 20 * CONTRACT)
    await settled(desk, trader)
    expect(Object.keys(trader.state?.account.positions ?? {})).toEqual([A])
    expect(positionOf(trader, A)).toBe(10 * CONTRACT)
    expect(ownProfit(trader)).toBe(before)
    await stillRunning(desk, runId)
  })

  it("cancels the bot's waiting bid: the bot buys at once what the bid left, as that order does", async () => {
    const { desk, trader } = await started(dollars(100), {
      ...TEN,
      plan: { kind: "rule", rule: BID_FIRST, counted: false, checksum: null },
    })
    await running(desk)
    const { floor } = desk.exchange
    const runId = trader.state?.run?.id
    await turn(desk, 13, 86, 88)
    await desk.until(() => {
      expect(floor.resting(A)).toMatchObject([{ price: 8_600 }])
    })
    const [bid] = floor.resting(A)
    floor.cancel(bid?.orderId ?? "")
    // The five seconds of the bid pass.
    await seconds(desk, 6)
    desk.show(A, 86, 88, PLENTY)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(10 * CONTRACT)
    })
    await settled(desk, trader)
    expect(await desk.status()).toMatchObject({ problem: null })
    await stillRunning(desk, runId)
  })

  it("leaves an order alone that a person placed by hand before the bot started", async () => {
    const { desk, trader } = await started(dollars(100), TEN)
    const { floor } = desk.exchange
    floor.setBook(A, { bid: [[8_600, ALL]], ask: [[8_800, ALL]] })
    const byHandOrder = floor.place({
      clientId: "",
      ticker: A,
      book: "bid",
      price: 8_000,
      qty: 3 * CONTRACT,
      tif: "gtc",
      postOnly: false,
      reduceOnly: false,
      expiresTs: null,
      groupId: null,
    })
    desk.kill(trader)
    const next = desk.trader("b")
    await desk.until(() => {
      expect(next.state?.run?.endedTs).toBe(null)
    })
    await toTurn(desk, 13)
    desk.show(A, 86, 88, PLENTY)
    await desk.until(() => {
      expect(positionOf(next, A)).toBe(10 * CONTRACT)
    })
    expect(floor.resting(A).map(({ orderId }) => orderId)).toEqual([
      byHandOrder.orderId,
    ])
  })
})
