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
  FAVORITE,
  HALF,
  NO_LIMITS,
  PLENTY,
  sent,
  settled,
  started,
  toTurn,
  turn,
  turnedDown,
} from "./testing/shared-account"
import type { Desk } from "./testing/shared-account"

afterEach(stopAll)

const lastTurn = async (desk: Desk) => (await desk.status())?.turns?.at(-1)

describe("money that is taken out and paid in while the bot trades", () => {
  it.fails(
    "sizes the next trade from the cash that is left after most of it was taken out, and no order is refused",
    async () => {
      const { desk, trader } = await started(dollars(100))
      const { floor } = desk.exchange
      await turn(desk, 13, 86, 88)
      await desk.until(() => {
        expect(positionOf(trader, A)).toBeGreaterThan(0)
      })
      await settled(desk, trader)
      // Half of $100 at 88 cents and its fee.
      expect(sent(desk)).toEqual([{ contracts: 56, cents: 98 }])

      // All but $5 leaves while the position is open.
      floor.deposit(dollars(5) - floor.cash)
      await turn(desk, 12, 86, 88)
      await desk.until(() => {
        expect(sent(desk)).toHaveLength(2)
      })
      await settled(desk, trader)
      // $5 pays for five contracts at the order's worst price of 98 cents with the fee.
      expect(sent(desk)[1]).toEqual({ contracts: 5, cents: 98 })
      expect(turnedDown(desk)).toEqual([])
      expect(await desk.status()).toMatchObject({
        state: "running",
        stopReason: null,
        cash: floor.cash,
      })
    }
  )

  it.fails(
    "reads the balance after Kalshi refused an order for lack of money, sizes again and buys in the same turn",
    async () => {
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
      // The second order of the same turn is what $5 pays for.
      expect(sent(desk)).toHaveLength(2)
      expect(sent(desk)[1]).toEqual({ contracts: 2, cents: 98 })
      expect(await lastTurn(desk)).toMatchObject({ why: null, refused: null })
      // No pause: the next turn buys again, in the same run.
      await turn(desk, 12, 86, 88)
      await desk.until(() => {
        expect(sent(desk)).toHaveLength(3)
      })
      await settled(desk, trader)
      expect(turnedDown(desk)).toEqual([])
      expect(trader.state?.run?.id).toBe(runId)
      expect(await desk.status()).toMatchObject({
        state: "running",
        stopReason: null,
        problem: null,
      })
    }
  )

  it.fails(
    "uses money that was paid in while a position is open for the next size",
    async () => {
      const { desk, trader } = await started(dollars(20))
      await turn(desk, 13, 86, 88)
      await desk.until(() => {
        expect(sent(desk)).toEqual([{ contracts: 11, cents: 98 }])
      })
      await settled(desk, trader)
      desk.exchange.floor.deposit(dollars(80))
      await turn(desk, 12, 86, 88)
      await desk.until(() => {
        expect(sent(desk)).toHaveLength(2)
      })
      await settled(desk, trader)
      // Half of the $99.91 that the account is worth now.
      expect(sent(desk)[1]).toEqual({ contracts: 56, cents: 98 })
      expect(turnedDown(desk)).toEqual([])
    }
  )
})

describe("a small account", () => {
  it("starts with exactly $1 and buys one contract of a favourite at 86 cents with the order that pays up to 10 cents more", async () => {
    const { desk, trader } = await started(dollars(1))
    await turn(desk, 13, 84, 86)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(CONTRACT)
    })
    await settled(desk, trader)
    expect(sent(desk)).toEqual([{ contracts: 1, cents: 96 }])
    expect(turnedDown(desk)).toEqual([])
    expect(await lastTurn(desk)).toMatchObject({ why: null, refused: null })
  })

  const buysOne = async ({ ask, worst }: { ask: number; worst: number }) => {
    const { desk, trader } = await started(dollars(1))
    await turn(desk, 13, ask - 2, ask)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(CONTRACT)
    })
    await settled(desk, trader)
    expect(sent(desk)).toEqual([{ contracts: 1, cents: worst }])
    expect(turnedDown(desk)).toEqual([])
  }

  it.each([{ ask: 70, worst: 80 }])(
    "buys one contract with exactly one dollar when it is offered at $ask cents",
    buysOne
  )

  // The order may pay 99 cents, and one dollar does not cover that with its fee. It covers 98.
  it.fails.each([
    { ask: 89, worst: 98 },
    { ask: 97, worst: 98 },
  ])(
    "buys one contract with exactly one dollar when it is offered at $ask cents, at a worst price that the dollar covers",
    buysOne
  )

  it.fails(
    "sends no order with exactly $1 for a contract at 99 cents, and says in dollars and cents why",
    async () => {
      const { desk } = await started(dollars(1), {
        plan: {
          kind: "rule",
          rule: {
            ...FAVORITE,
            filters: { ...FAVORITE.filters, maxSpread: 20 },
          },
          counted: false,
          checksum: null,
        },
      })
      await turn(desk, 13, 97, 99)
      await desk.until(async () => {
        expect((await lastTurn(desk))?.refused).toMatch(
          /\$1\.00 is there, and one contract costs \$1\.01/
        )
      })
      expect(sent(desk)).toEqual([])
      expect(await desk.status()).toMatchObject({
        state: "running",
        stopReason: null,
      })
    }
  )

  it.fails(
    "brings the order's worst price down to what the cash covers when the price on offer is covered",
    async () => {
      const { desk, trader } = await started(dollars(0.9))
      await turn(desk, 13, 84, 86)
      await desk.until(() => {
        expect(positionOf(trader, A)).toBe(CONTRACT)
      })
      await settled(desk, trader)
      const [order] = sent(desk)
      expect(sent(desk)).toHaveLength(1)
      expect(order?.contracts).toBe(1)
      // Below the 96 cents that the order may pay, and no less than the price on offer.
      expect(order?.cents).toBeGreaterThanOrEqual(86)
      expect(order?.cents).toBeLessThan(96)
      expect(turnedDown(desk)).toEqual([])
    }
  )

  it.fails(
    "sends no order with $0.50, says what is missing, and buys at the next signal after $1 was paid in",
    async () => {
      const { desk, trader } = await started(dollars(0.5))
      const runId = trader.state?.run?.id
      await turn(desk, 13, 84, 86)
      await desk.until(async () => {
        expect((await lastTurn(desk))?.refused).toMatch(
          /\$0\.50 is there, and one contract costs \$0\.87/
        )
      })
      expect(sent(desk)).toEqual([])
      expect(await desk.status()).toMatchObject({
        state: "running",
        stopReason: null,
      })

      desk.exchange.floor.deposit(dollars(1))
      await turn(desk, 12, 84, 86)
      await desk.until(() => {
        expect(positionOf(trader, A)).toBe(CONTRACT)
      })
      await settled(desk, trader)
      expect(sent(desk)).toHaveLength(1)
      expect(turnedDown(desk)).toEqual([])
      expect(trader.state?.run?.id).toBe(runId)
    }
  )

  it.fails(
    "keeps running with nothing in the account, and trades once money has come",
    async () => {
      const { desk, trader } = await started(0)
      const runId = trader.state?.run?.id
      await turn(desk, 13, 84, 86)
      await desk.until(async () => {
        expect((await lastTurn(desk))?.refused).toMatch(
          /\$0\.00 is there, and one contract costs \$0\.87/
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
        expect(positionOf(trader, A)).toBe(2 * CONTRACT)
      })
      await settled(desk, trader)
      expect(turnedDown(desk)).toEqual([])
      expect(trader.state?.run?.id).toBe(runId)
    }
  )

  it("never asks for more than is there with the orders of one look", async () => {
    // Two markets signal at the same moment, and the cash pays for one order at its worst price.
    const { desk, trader } = await started(dollars(1.5))
    await toTurn(desk, 13)
    desk.show(A, 84, 86, PLENTY)
    desk.show(B, 84, 86, PLENTY)
    await desk.until(() => {
      expect(positionOf(trader, A) + positionOf(trader, B)).toBe(CONTRACT)
    })
    await settled(desk, trader)
    await desk.pass(400)
    expect(sent(desk)).toHaveLength(1)
    expect(turnedDown(desk)).toEqual([])
  })
})

describe("loss limits beside money that moves", () => {
  const SHARES = {
    ...HALF,
    shares: { maxDailyLoss: 0.2, maxTotalLoss: 0.2, maxDrawdown: 0.2 },
  }

  it.fails(
    "does not end the run over a withdrawal when the loss limits are shares of the account",
    async () => {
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
      await turn(desk, 12, 86, 88)
      await desk.until(() => {
        expect(sent(desk)).toHaveLength(2)
      })
      await settled(desk, trader)
      expect(trader.state?.run?.id).toBe(runId)
      expect(await desk.status()).toMatchObject({
        state: "running",
        stopReason: null,
        pnlToday: trader.state?.account.days
          ? Object.values(trader.state.account.days)[0]
          : 0,
      })
    }
  )

  it.fails(
    "keeps trading after a loss of 10% and a withdrawal of most of the account, with a limit of 20%",
    async () => {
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
    }
  )

  it.fails("does not hide a loss behind money that was paid in", async () => {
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
      cash: dollars(120) + lost,
    })
  })
})
