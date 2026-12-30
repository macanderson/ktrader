/**
 * The exchange says that the money for an order is not there, or does not say how
 * much there is. The bot asks again, goes by what is there, and no run ends.
 *
 * Real-money mode against the stand-in exchange on this computer. No order of
 * these tests leaves it.
 */
import { CONTRACT } from "@ktrader/core"
import { openOrders } from "@ktrader/core/risk/order-machine"
import { ruleWith } from "@ktrader/core/sim/testing"
import { afterEach, describe, expect, it } from "vitest"

import {
  A,
  first,
  positionOf,
  stopAll,
  TIMING,
  WAIT,
} from "./testing/exchange-desk"
import {
  contracts,
  dollars,
  FAVORITE,
  PLENTY,
  settled,
  started,
  toTurn,
  tried,
  turn,
} from "./testing/shared-account"
import type { Desk } from "./testing/shared-account"

afterEach(stopAll)

const NO_MONEY = {
  kind: "refused",
  status: 400,
  code: "insufficient_balance",
} as const
const BALANCE = "GET /portfolio/balance"
/** The bot asks for the balance every 30 seconds anyway, as it does at Kalshi. The other tests ask five times a second, which would hide a question that is not asked again. */
const AS_AT_KALSHI = { timing: { ...TIMING, positionsMs: 30_000 } }

const plan = (rule: typeof FAVORITE) => ({
  plan: { kind: "rule", rule, counted: false, checksum: null } as const,
})
const questions = (desk: Desk): number =>
  desk.exchange.requests.filter(({ call }) => call === BALANCE).length
const isRunning = async (desk: Desk): Promise<void> => {
  expect(await desk.status()).toMatchObject({
    state: "running",
    stopReason: null,
  })
}

describe("an order that the exchange refuses for lack of money", () => {
  it("asks for half as much, and half again, when the balance shows enough for the order", async () => {
    // Someone has an order waiting. It holds money back, and the balance still says $100.
    const { desk, trader } = await started(dollars(100))
    await toTurn(desk, 13)
    desk.trouble(NO_MONEY, 2)
    desk.show(A, 86, 88, PLENTY)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBeGreaterThan(0)
    })
    await settled(desk, trader)
    expect(tried(trader)).toEqual([
      { contracts: 56, status: "rejected" },
      { contracts: 27, status: "rejected" },
      { contracts: 13, status: "filled" },
    ])
    // The next turn begins with the whole sum: the other order may be gone by then.
    await turn(desk, 12, 86, 88)
    await desk.until(() => {
      expect(tried(trader)).toHaveLength(4)
    })
    await settled(desk, trader)
    expect(tried(trader).at(-1)).toEqual({ contracts: 56, status: "filled" })
    await isRunning(desk)
  })

  it("counts the turn once, and each of its orders", async () => {
    const { desk, trader } = await started(dollars(100))
    await toTurn(desk, 13)
    desk.trouble(NO_MONEY, 2)
    desk.show(A, 86, 88, PLENTY)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBeGreaterThan(0)
    })
    await settled(desk, trader)
    await desk.until(async () => {
      expect((await desk.status())?.counts?.run).toEqual({
        bought: 1,
        ordered: 3,
        rejected: 2,
        filled: 1,
        markets: 1,
      })
    })
  })

  it("pauses a rule without turns for two seconds, as after any order that did not fill", async () => {
    const { desk, trader } = await started(dollars(100), {
      ...plan(ruleWith({ filters: FAVORITE.filters, order: FAVORITE.order })),
      money: contracts(10),
    })
    desk.trouble(NO_MONEY, 100)
    desk.show(A, 86, 88, PLENTY)
    await desk.until(() => {
      expect(tried(trader)).toEqual([{ contracts: 10, status: "rejected" }])
    })
    const [refused] = Object.values(trader.state?.ledger ?? {})
    await desk.until(() => {
      expect(tried(trader)).toHaveLength(2)
    })
    const [, again] = Object.values(trader.state?.ledger ?? {})
    expect(
      (again?.order.createdTs ?? 0) - (refused?.order.createdTs ?? 0)
    ).toBeGreaterThanOrEqual(2_000)
    await isRunning(desk)
  })

  it("gives the turn back also when the save after the refusal fails and the look is done again", async () => {
    const { desk, trader } = await started(dollars(100))
    const save = desk.store.compareAndSwap.bind(desk.store)
    let failures = 0
    desk.store.compareAndSwap = (name, body, expected) => {
      const isRefusal =
        name.endsWith("/state.json") && String(body).includes('"rejected"')
      if (!isRefusal || failures >= 3) return save(name, body, expected)
      failures += 1
      return Promise.reject(new Error("The store does not answer."))
    }
    await toTurn(desk, 13)
    desk.exchange.floor.deposit(dollars(5) - desk.exchange.floor.cash)
    desk.trouble(NO_MONEY)
    desk.show(A, 86, 88, PLENTY)
    await desk.until(() => {
      expect(failures).toBe(3)
      expect(positionOf(trader, A)).toBe(2 * CONTRACT)
    })
    await settled(desk, trader)
    expect(tried(trader).map(({ status }) => status)).toEqual([
      "rejected",
      "filled",
    ])
  })
})

describe("a balance that the exchange does not tell", () => {
  it("is asked for again soon after a refusal for lack of money, and the bot buys in the same turn", async () => {
    const { desk, trader } = await started(dollars(100), {}, 0, AS_AT_KALSHI)
    const { floor } = desk.exchange
    await toTurn(desk, 13)
    floor.deposit(dollars(5) - floor.cash)
    desk.trouble(NO_MONEY)
    // The gateway asks twice by itself. So the whole question comes to nothing.
    desk.exchange.trouble(
      BALANCE,
      { kind: "refused", status: 503, code: "service_unavailable" },
      2
    )
    desk.show(A, 86, 88, PLENTY)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(2 * CONTRACT)
    })
    await settled(desk, trader)
    expect(tried(trader).map(({ status }) => status)).toEqual([
      "rejected",
      "filled",
    ])
    await isRunning(desk)
  })
})

describe("the moments at which the balance is asked for", () => {
  it("follows a withdrawal while an order of the bot waits in the book", async () => {
    const { desk, trader } = await started(dollars(100), {
      ...plan(WAIT),
      money: contracts(10),
    })
    const { floor } = desk.exchange
    await turn(desk, 13, 86, 88)
    await desk.until(() => {
      expect(tried(trader)).toEqual([{ contracts: 10, status: "resting" }])
    })
    floor.deposit(dollars(5) - floor.cash)
    await desk.until(() => {
      expect(trader.state?.account.cash).toBe(dollars(5))
    })
    expect(openOrders(trader.state?.ledger ?? {})).toHaveLength(1)
    await isRunning(desk)
  })

  it("asks after each trade and before each turn, and not all the time", async () => {
    const { desk, trader } = await started(dollars(100), {}, 0, AS_AT_KALSHI)
    const { floor } = desk.exchange
    await toTurn(desk, 13)
    const before = questions(desk)
    desk.show(A, 86, 88, PLENTY)
    // One question right after the trade brings what the exchange took for it.
    await desk.until(() => {
      expect(positionOf(trader, A)).toBeGreaterThan(0)
      expect(questions(desk)).toBe(before + 1)
    })
    await desk.pass(1_500)
    expect(questions(desk)).toBe(before + 1)
    // Two seconds before the next turn it is asked again, so the turn knows what was taken out in between.
    floor.deposit(dollars(5) - floor.cash)
    const nextTurnTs = first.closeTs - 12 * 60_000
    desk.clock.jump(nextTurnTs - 1_900 - desk.clock.now())
    await desk.until(() => {
      expect(trader.state?.account.cash).toBe(dollars(5))
    })
    expect(desk.clock.now()).toBeLessThan(nextTurnTs)
  })

  it("asks before a turn also after this computer's clock was set back", async () => {
    const { desk, trader } = await started(dollars(100), {}, 0, AS_AT_KALSHI)
    const { floor } = desk.exchange
    await turn(desk, 13, 86, 88)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBeGreaterThan(0)
    })
    await settled(desk, trader)
    await desk.pass(300)
    // The last question now seems to come from the future.
    desk.clock.jump(-10_000)
    await desk.pass(50)
    floor.deposit(dollars(5) - floor.cash)
    const turnTs = first.closeTs - 13 * 60_000
    desk.clock.jump(turnTs - 1_900 - desk.clock.now())
    await desk.until(() => {
      expect(trader.state?.account.cash).toBe(dollars(5))
    })
    expect(desk.clock.now()).toBeLessThan(turnTs)
  })
})
