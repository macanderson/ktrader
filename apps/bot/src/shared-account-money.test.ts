/**
 * One account, three users: the bot, a person who trades by hand, and a person
 * who pays money in and takes it out. These tests are about the money: the bot
 * sizes every trade from the cash that is at the exchange at that moment, one
 * dollar is enough, and nothing about the money ends a run.
 *
 * Real-money mode against the stand-in exchange on this computer. No order of
 * these tests leaves it.
 */
import { CONTRACT, tradeFee } from "@ktrader/core"
import { afterEach, describe, expect, it } from "vitest"

import { A, B, first, positionOf, stopAll } from "./testing/exchange-desk"
import {
  contracts,
  dollars,
  HALF,
  NO_LIMITS,
  PLENTY,
  running,
  sent,
  settled,
  started,
  toTurn,
  turn,
  turnedDown,
} from "./testing/shared-account"
import type { Desk } from "./testing/shared-account"

afterEach(stopAll)

/** What the exchange charges for so many hundredths of a contract at a price in cents. */
const fee = (cents: number, qty: number): number =>
  tradeFee(cents * 100, qty, first.fees, "taker")

/** Kalshi's list of what each subaccount has on each exchange. */
const ELSEWHERE = "GET /portfolio/subaccounts/balances"

/** The newest turn on a market, the first one unless another is named, as the status tells it. */
const lastTurn = async (desk: Desk, market = A) =>
  (await desk.status())?.turns?.filter(({ ticker }) => ticker === market).at(-1)

describe("money that is taken out and paid in while the bot trades", () => {
  it("sizes the next trade from the cash that is left after most of it was taken out, and no order is refused", async () => {
    const { desk, trader } = await started(dollars(100))
    const { floor } = desk.exchange
    await turn(desk, 13, 86, 88)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBeGreaterThan(0)
    })
    await settled(desk, trader)
    // Half of $100 at 88 cents and its fee, $0.887392 for each contract.
    expect(sent(desk)).toEqual([{ contracts: 56.34, cents: 98 }])

    // All but $5 leaves while the position is open.
    floor.deposit(dollars(5) - floor.cash)
    await turn(desk, 12, 86, 88)
    await desk.until(() => {
      expect(sent(desk)).toHaveLength(2)
    })
    await settled(desk, trader)
    // What $5 pays for at the order's worst price of 98 cents with the fee, and a cent of room.
    expect(sent(desk)[1]).toEqual({ contracts: 5.08, cents: 98 })
    expect(turnedDown(desk)).toEqual([])
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
    })
  })

  it("reads the balance after Kalshi refused an order for lack of money, sizes again and buys in the same turn", async () => {
    const { desk, trader } = await started(dollars(100))
    const { floor } = desk.exchange
    const runId = trader.state?.run?.id
    await toTurn(desk, 13)
    // The money leaves between the bot's last look at the balance and its order.
    floor.deposit(dollars(5) - floor.cash)
    desk.trouble({
      kind: "refused",
      status: 400,
      code: "insufficient_balance",
    })
    desk.show(A, 86, 88, PLENTY)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBeGreaterThan(0)
    })
    await settled(desk, trader)
    // The order that Kalshi refused never reached the floor. The next one of the same turn is for half of the $5.
    const refused = Object.values(trader.state?.ledger ?? {}).filter(
      ({ order }) => order.status === "rejected"
    )
    expect(refused).toHaveLength(1)
    expect(sent(desk)).toEqual([{ contracts: 2.81, cents: 98 }])
    expect(await lastTurn(desk)).toMatchObject({ why: null, refused: null })
    // No pause: the next turn buys again, in the same run.
    await turn(desk, 12, 86, 88)
    await desk.until(() => {
      expect(sent(desk)).toHaveLength(2)
    })
    await settled(desk, trader)
    expect(turnedDown(desk)).toEqual([])
    expect(trader.state?.run?.id).toBe(runId)
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
      problem: null,
    })
  })

  it("uses money that was paid in while a position is open for the next size", async () => {
    const { desk, trader } = await started(dollars(20))
    await turn(desk, 13, 86, 88)
    await desk.until(() => {
      expect(sent(desk)).toEqual([{ contracts: 11.26, cents: 98 }])
    })
    await settled(desk, trader)
    desk.exchange.floor.deposit(dollars(80))
    await turn(desk, 12, 86, 88)
    await desk.until(() => {
      expect(sent(desk)).toHaveLength(2)
    })
    await settled(desk, trader)
    // Half of the $99.916766 that the account is worth now: the $100 without the fee of the first trade.
    expect(sent(desk)[1]).toEqual({ contracts: 56.29, cents: 98 })
    expect(turnedDown(desk)).toEqual([])
  })
})

/** The bot leaves the cash on the other exchanges where it is. `cash-moves-real.test.ts` is about the bot that brings it here. */
const STAYS = { money: { ...HALF, moveCash: false } }

describe("cash on another of Kalshi's exchanges", () => {
  it("is told to whoever looks, is never traded with, and counts once a person has moved it", async () => {
    const { desk, trader } = await started(dollars(100), STAYS, dollars(25))
    const { floor } = desk.exchange
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        cash: dollars(100),
        cashElsewhere: dollars(25),
      })
    })
    await turn(desk, 13, 86, 88)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBeGreaterThan(0)
    })
    await settled(desk, trader)
    // Half of the $100 here, as without the $25.
    expect(sent(desk)).toEqual([{ contracts: 56.34, cents: 98 }])

    floor.transfer({ clientId: null, from: 0, to: 2, amount: dollars(25) })
    await turn(desk, 12, 86, 88)
    await desk.until(async () => {
      expect(sent(desk)).toHaveLength(2)
      expect(await desk.status()).not.toHaveProperty("cashElsewhere")
    })
    // Half of the $125 without the fee of the first trade.
    expect(sent(desk)[1]).toEqual({ contracts: 70.19, cents: 98 })
    expect(await desk.status()).toMatchObject({ state: "running" })
    // The one move was the person's.
    expect(floor.transfers).toHaveLength(1)
  })

  it("stays as Kalshi said it last while Kalshi does not answer, and the bot trades all the same", async () => {
    const { desk, trader } = await started(dollars(100), STAYS, dollars(25))
    const { exchange } = desk
    const told = async (cash: number) =>
      desk.until(async () => {
        expect(await desk.status()).toMatchObject({ cashElsewhere: cash })
      })
    await told(dollars(25))
    const { arrived, release } = exchange.hold(ELSEWHERE, "answer")
    exchange.floor.deposit(dollars(5), 0)
    // More than a minute after the first question.
    await turn(desk, 12, 86, 88)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBeGreaterThan(0)
    })
    await arrived
    await settled(desk, trader)
    expect(await desk.status()).toMatchObject({
      state: "running",
      problem: null,
      cashElsewhere: dollars(25),
    })
    release()
    await told(dollars(30))
  })
})

describe("a small account", () => {
  // Half of the dollar, divided by the price with its fee, to the hundredth. The order may pay 10 cents more than the price, and never more than 99.
  it.each([
    { ask: 70, hundredths: 69, worst: 80 },
    { ask: 86, hundredths: 57, worst: 96 },
    { ask: 89, hundredths: 55, worst: 99 },
    { ask: 97, hundredths: 51, worst: 99 },
    { ask: 99, hundredths: 50, worst: 99 },
  ])(
    "starts with exactly one dollar and buys $hundredths hundredths of a contract at $ask cents",
    async ({ ask, hundredths, worst }) => {
      const { desk, trader } = await started(dollars(1))
      await turn(desk, 13, ask - 2, ask)
      await desk.until(() => {
        expect(positionOf(trader, A)).toBe(hundredths)
      })
      await settled(desk, trader)
      expect(sent(desk)).toEqual([
        { contracts: hundredths / CONTRACT, cents: worst },
      ])
      expect(turnedDown(desk)).toEqual([])
      expect(await lastTurn(desk)).toMatchObject({ why: null, refused: null })
    }
  )

  it("loses its trade, falls to three cents, and trades on in the same run each time", async () => {
    const { desk, trader } = await started(dollars(1))
    const { floor } = desk.exchange
    const runId = trader.state?.run?.id
    await turn(desk, 13, 84, 86)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(57)
    })
    await settled(desk, trader)
    desk.settle(A, "no")
    const left = dollars(1 - 0.57 * 0.86) - fee(86, 57)
    await desk.until(() => {
      expect(trader.state?.account.results[A]).toBeDefined()
      expect(Math.abs(floor.cash - left)).toBeLessThan(100)
    })
    // The next market: half of the $0.505 that is left.
    await toTurn(desk, 12)
    desk.show(B, 84, 86, PLENTY)
    await desk.until(() => {
      expect(positionOf(trader, B)).toBe(29)
    })
    await settled(desk, trader)
    // All but three cents is taken out. They still pay for something.
    floor.deposit(dollars(0.03) - floor.cash)
    await toTurn(desk, 11)
    desk.show(B, 84, 86, PLENTY)
    await desk.until(() => {
      expect(sent(desk)).toHaveLength(3)
    })
    await settled(desk, trader)
    // The $0.2494 in the contracts and the three cents are what the account is worth. Three cents cover three hundredths at 96 cents.
    expect(sent(desk)[2]).toEqual({ contracts: 0.03, cents: 96 })
    expect(turnedDown(desk)).toEqual([])
    expect(trader.state?.run?.id).toBe(runId)
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
    })
  })

  it("asks for no more than the cash covers at the order's worst price when the whole account is staked", async () => {
    const { desk, trader } = await started(dollars(0.9), {
      money: { ...HALF, sizing: { kind: "percent", percent: 100 } },
    })
    await turn(desk, 13, 84, 86)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBeGreaterThan(0)
    })
    await settled(desk, trader)
    // 1.03 contracts at 86 cents, and 0.92 at the 96 cents that the order may pay.
    expect(sent(desk)).toEqual([{ contracts: 0.92, cents: 96 }])
    expect(turnedDown(desk)).toEqual([])
  })

  it.each([
    { cash: 0.005, name: "half a cent" },
    { cash: 0, name: "nothing" },
  ])(
    "keeps running with $name in the account, says what is missing, and trades by itself once money has come",
    async ({ cash }) => {
      const { desk, trader } = await started(dollars(cash))
      const runId = trader.state?.run?.id
      await turn(desk, 13, 84, 86)
      await desk.until(async () => {
        expect((await lastTurn(desk))?.refused).toBe(
          "$0.00 is there. The smallest order, a hundredth of a contract, costs $0.01 with its fee."
        )
      })
      await desk.pass(400)
      expect(sent(desk)).toEqual([])
      expect(await desk.status()).toMatchObject({
        state: "running",
        stopReason: null,
      })

      desk.exchange.floor.deposit(dollars(5))
      await turn(desk, 12, 84, 86)
      await desk.until(() => {
        expect(positionOf(trader, A)).toBeGreaterThan(0)
      })
      await settled(desk, trader)
      expect(sent(desk)).toEqual([
        { contracts: cash === 0 ? 2.87 : 2.88, cents: 96 },
      ])
      expect(turnedDown(desk)).toEqual([])
      expect(trader.state?.run?.id).toBe(runId)
    }
  )

  it("says what is free, and what holds the rest, when an order of the same look takes all of the cash", async () => {
    const { desk, trader } = await started(dollars(0.9), {
      money: { ...HALF, sizing: { kind: "percent", percent: 100 } },
    })
    await toTurn(desk, 13)
    desk.show(A, 84, 86, PLENTY)
    desk.show(B, 84, 86, PLENTY)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBeGreaterThan(0)
    })
    // 92 hundredths at 96 cents with their fee and the cent of room leave half a cent.
    expect(sent(desk)).toEqual([{ contracts: 0.92, cents: 96 }])
    expect((await lastTurn(desk, B))?.refused).toBe(
      "$0.00 of the $0.90 in cash is free. Open orders hold the rest. The smallest order, a hundredth of a contract, costs $0.01 with its fee."
    )
  })

  it("never asks for more than is there with the orders of one look", async () => {
    // Two markets signal at the same moment, and the cash does not pay for both stakes at their worst price.
    const { desk, trader } = await started(dollars(1.5))
    await toTurn(desk, 13)
    desk.show(A, 84, 86, PLENTY)
    desk.show(B, 84, 86, PLENTY)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBeGreaterThan(0)
      expect(positionOf(trader, B)).toBeGreaterThan(0)
    })
    await settled(desk, trader)
    await desk.pass(400)
    // Half of $1.50 on the first one, and on the second one what is left beside the first at 96 cents.
    expect(sent(desk)).toEqual([
      { contracts: 0.86, cents: 96 },
      { contracts: 0.68, cents: 96 },
    ])
    expect(turnedDown(desk)).toEqual([])
  })
})

describe("loss limits beside money that moves", () => {
  const SHARES = {
    ...HALF,
    shares: { maxDailyLoss: 0.2, maxTotalLoss: 0.2, maxDrawdown: 0.2 },
  }

  it("does not end the run over a withdrawal when the loss limits are shares of the account", async () => {
    const { desk, trader } = await started(dollars(100), { money: SHARES })
    const { floor } = desk.exchange
    const runId = trader.state?.run?.id
    await turn(desk, 13, 86, 88)
    await desk.until(() => {
      expect(sent(desk)).toHaveLength(1)
    })
    await settled(desk, trader)
    floor.deposit(dollars(5) - floor.cash)
    await settled(desk, trader)
    // What is held is now most of the account, and a fifth of the account is a small sum. So the limits let nothing more be bought. That is a turn without an order, and no end.
    await turn(desk, 12, 86, 88)
    await desk.until(async () => {
      expect((await lastTurn(desk))?.refused).toMatch(/The limit is \$/)
    })
    expect(sent(desk)).toHaveLength(1)
    expect(trader.state?.run?.id).toBe(runId)
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
    })
  })

  it("keeps trading after a loss of 10% and a withdrawal of most of the account, with a limit of 20%", async () => {
    // $100, a loss of about $10, then $60 are taken out. The loss is still a tenth of what the money was.
    const { desk, trader } = await started(dollars(100), {
      money: { ...SHARES, sizing: { kind: "contracts", contracts: 11 } },
    })
    const { floor } = desk.exchange
    const runId = trader.state?.run?.id
    await turn(desk, 13, 86, 88)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(11 * CONTRACT)
    })
    desk.settle(A, "no")
    await desk.until(async () => {
      expect((await desk.status())?.pnlTotal).toBeLessThan(-dollars(9.6))
    })
    floor.deposit(-dollars(60))
    await settled(desk, trader)
    await desk.pass(600)
    expect(trader.state?.run?.id).toBe(runId)
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
    })
    // The limit is still a fifth: a loss of the same share again ends the run.
    const status = await desk.status()
    expect(status?.limits.maxTotalLoss).toBeGreaterThan(
      -(status?.pnlTotal ?? 0)
    )
    expect(status?.limits.maxTotalLoss).toBeLessThan(dollars(20))
  })

  it.each([
    { name: "", restart: false },
    { name: ", and the bot's program starts again", restart: true },
  ])(
    "goes on after a loss that was at stake when most of the money was taken out$name",
    async ({ restart }) => {
      // About $9.76 of $100 are at stake when $80 are taken out. They are lost: a tenth of the account, and not half of the $20 that were left.
      const { desk, trader: old } = await started(dollars(100), {
        money: { ...SHARES, sizing: { kind: "contracts", contracts: 11 } },
      })
      const { floor } = desk.exchange
      const runId = old.state?.run?.id
      await turn(desk, 13, 86, 88)
      await desk.until(() => {
        expect(positionOf(old, A)).toBe(11 * CONTRACT)
      })
      await settled(desk, old)
      floor.deposit(-dollars(80))
      await settled(desk, old)
      let trader = old
      if (restart) {
        desk.kill(old)
        trader = desk.trader("b")
        await running(desk)
      }
      const atStake = 11 * dollars(0.88)
      const lost = atStake + fee(88, 11 * CONTRACT)
      desk.settle(A, "no")
      await desk.until(async () => {
        expect((await desk.status())?.pnlTotal).toBe(-lost)
      })
      await settled(desk, trader)
      await desk.pass(600)
      expect(trader.state?.run?.id).toBe(runId)
      expect(await desk.status()).toMatchObject({
        state: "running",
        stopReason: null,
        problem: null,
      })

      // What is left of the limit is what the next order may lose, in the money that is there: a fifth of the account less the tenth that is lost.
      const left = dollars(20) - lost
      const share = lost / dollars(100)
      const room = (left / (1 - share)) * (0.2 - share)
      await toTurn(desk, 9)
      desk.show(B, 86, 88, PLENTY)
      await desk.until(() => {
        expect(sent(desk)).toHaveLength(2)
      })
      const [, next] = sent(desk)
      const worst = (qty: number): number => qty * 9_800 + fee(98, qty)
      const qty = Math.round((next?.contracts ?? NaN) * CONTRACT)
      expect(next?.cents).toBe(98)
      expect(worst(qty)).toBeLessThanOrEqual(room)
      // Two cents are kept for rounding.
      expect(worst(qty + 1)).toBeGreaterThan(room - dollars(0.02))
    }
  )

  it("does not hide a loss behind money that was paid in", async () => {
    const { desk, trader } = await started(dollars(20), {
      money: contracts(5),
      limits: { ...NO_LIMITS, maxTotalLoss: dollars(8) },
    })
    await turn(desk, 13, 86, 88)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(5 * CONTRACT)
    })
    desk.settle(A, "no")
    const lost = -(
      5 * dollars(0.88) +
      tradeFee(8_800, 5 * CONTRACT, first.fees, "taker")
    )
    await desk.until(async () => {
      expect((await desk.status())?.pnlTotal).toBe(lost)
    })
    desk.exchange.floor.deposit(dollars(100))
    await settled(desk, trader)
    // The $100 are no profit: the loss is what it was, for the run and for the day.
    expect(await desk.status()).toMatchObject({
      pnlTotal: lost,
      pnlToday: lost,
      pnlRun: lost,
    })
  })
})
