/**
 * The bot brings the cash of the account at Kalshi to the exchange of its markets:
 * `cash-moves.ts`.
 *
 * Real-money mode against the stand-in exchange on this computer. No order and no
 * move of cash of these tests leaves it.
 */
import type { BotMoney } from "@ktrader/core"
import { planFor } from "@ktrader/core"
import { windowSpec } from "@ktrader/kalshi/testing/markets"
import { afterEach, describe, expect, it } from "vitest"

import { shardOf } from "./saved"
import { A, first, positionOf, setUp, stopAll } from "./testing/exchange-desk"
import {
  dollars,
  FAVORITE,
  HALF,
  NO_LIMITS,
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

const MOVE = "POST /portfolio/intra_exchange_instance_transfer"
const TRANSFERS = "GET /portfolio/intra_exchange_instance_transfers"
/** Money is paid in on the main exchange. The bot's markets are on the one for crypto. */
const MAIN = 0
const CRYPTO = 2

const OFF: BotMoney = { ...HALF, moveCash: false }

/** A person starts the bot on an account that the test has set up before. */
const start = (desk: Desk) =>
  desk.arm(FAVORITE, { limits: NO_LIMITS, armedUntil: null, money: HALF })

/** Every request that moved cash, oldest first. */
const moves = (desk: Desk) =>
  desk.exchange.requests.filter(({ call }) => call === MOVE)

const asked = (desk: Desk, call: string): number =>
  desk.exchange.requests.filter((one) => one.call === call).length

/** The books have this much cash, to the hundredth of a cent. */
const has = (desk: Desk, trader: Trader, cash: number): Promise<void> =>
  desk.until(() => {
    expect(trader.state?.account.cash).toBeCloseTo(cash, -2)
  })

/** The bot has read what lies on the other exchanges so many times more. */
async function reads(desk: Desk, times = 2): Promise<void> {
  const before = asked(desk, TRANSFERS)
  for (let i = 1; i <= times; i++) {
    await seconds(desk, 15)
    await desk.until(() => {
      expect(asked(desk, TRANSFERS)).toBeGreaterThanOrEqual(before + i)
    })
  }
  await desk.pass(100)
}

/** Buys at 88 cents in the turn with so many minutes left. */
async function buys(
  desk: Desk,
  trader: Trader,
  minutesLeft: number
): Promise<void> {
  const before = positionOf(trader, A)
  await turn(desk, minutesLeft, 86, 88)
  await desk.until(() => {
    expect(positionOf(trader, A)).toBeGreaterThan(before)
  })
  await settled(desk, trader)
}

/** Everything that the bot writes in its live log. */
function listener() {
  const said: string[] = []
  return {
    said,
    log: (_level: string, message: string, { event }: { event: string }) =>
      void said.push(`${event}: ${message}`),
    about: (event: string) => said.filter((line) => line.startsWith(event)),
  }
}

describe("an account with all its cash on another of Kalshi's exchanges", () => {
  it.each([1, 100])(
    "buys at the first signal, with $%i",
    async (cash: number) => {
      const { log, about } = listener()
      const { desk, trader } = await started(0, {}, dollars(cash), { log })
      await has(desk, trader, dollars(cash))
      await buys(desk, trader, 13)
      // Half of the account, as if the cash had been there all along.
      expect(sent(desk)[0]?.contracts).toBeCloseTo((cash / 2) * 1.1268, 1)
      expect(turnedDown(desk)).toEqual([])
      expect(desk.exchange.floor.elsewhere).toBe(0)
      expect(moves(desk)).toHaveLength(1)
      expect(about("cash_moved")).toEqual([
        `cash_moved: Moved $${cash}.00 from Kalshi's main exchange to Kalshi's crypto exchange. The bot trades with it from now on.`,
      ])
      // The cash is no profit of the run: only the fee has gone so far.
      const { pnlRun = NaN, feesRun = NaN } = (await desk.status()) ?? {}
      expect(pnlRun).toBe(-feesRun)
    }
  )

  it("sends nothing but moves between the exchanges for event contracts, with a name of its own each", async () => {
    const { desk, trader } = await started(0, {}, dollars(20))
    await has(desk, trader, dollars(20))
    desk.exchange.floor.deposit(dollars(5), MAIN)
    await reads(desk, 1)
    await has(desk, trader, dollars(25))
    const bodies = moves(desk).map(({ body }) => body)
    expect(bodies).toHaveLength(2)
    for (const body of bodies)
      expect(body).toEqual({
        client_transfer_id: expect.stringMatching(
          /^6b747264-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/
        ) as string,
        source: "event_contract",
        destination: "event_contract",
        source_exchange_shard: MAIN,
        destination_exchange_shard: CRYPTO,
        amount: expect.any(Number) as number,
      })
    expect(new Set(bodies.map((body) => body?.client_transfer_id)).size).toBe(2)
    // Kalshi's calls for paying in and out are never used.
    const calls = desk.exchange.requests.map(({ call }) => call)
    expect(calls.filter((call) => /deposit|withdraw/.test(call))).toEqual([])
  })

  it("uses what is paid in during the run at the next signal", async () => {
    const { desk, trader } = await started(dollars(100))
    await buys(desk, trader, 13)
    const { cash } = desk.exchange.floor
    desk.exchange.floor.deposit(dollars(100), MAIN)
    await reads(desk)
    await has(desk, trader, cash + dollars(100))
    await buys(desk, trader, 12)
    const [one, two] = sent(desk)
    // Half of the $200, without what the first trade cost in fees.
    expect((two?.contracts ?? 0) / (one?.contracts ?? 1)).toBeCloseTo(2, 1)
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
    })
  })

  it("takes it along when Kalshi lists the next markets on yet another one", async () => {
    const NEW = 5
    const next = windowSpec(first.closeTs, { shard: NEW })
    const { desk, trader } = await started(dollars(100))
    const { floor } = desk.exchange
    desk.list(next)
    await toTurn(desk, 14, next)
    await desk.until(() => {
      expect(shardOf(trader.state ?? {})).toBe(NEW)
      expect(trader.state?.account.cash).toBe(dollars(100))
    })
    expect(floor.cash).toBe(0)
    await toTurn(desk, 13, next)
    desk.show(next.ticker, 86, 88, PLENTY)
    await desk.until(() => {
      expect(positionOf(trader, next.ticker)).toBeGreaterThan(0)
    })
    expect(turnedDown(desk)).toEqual([])
  })
})

describe("cash stays where it is", () => {
  it("before anybody has started the bot, and after a stop", async () => {
    const desk = await setUp("real")
    const { floor } = desk.exchange
    floor.open(0, dollars(100))
    const trader = desk.trader("a")
    await desk.control({ plan: planFor(FAVORITE), money: HALF })
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "off",
        cashElsewhere: dollars(100),
        cashStuck: "The bot moves it once it trades.",
      })
    })
    const before = asked(desk, TRANSFERS)
    desk.clock.jump(60_000)
    await desk.until(() => {
      expect(asked(desk, TRANSFERS)).toBeGreaterThan(before)
    })
    await desk.pass(100)
    expect(moves(desk)).toEqual([])

    await start(desk)
    await running(desk)
    await has(desk, trader, dollars(100))
    await desk.control({ enabled: false })
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({ state: "off" })
    })
    floor.deposit(dollars(30), MAIN)
    await reads(desk)
    expect(floor.elsewhere).toBe(dollars(30))
    expect(moves(desk)).toHaveLength(1)
  })

  it("while the setting is off, and the page says so", async () => {
    const { desk } = await started(dollars(10), { money: OFF }, dollars(90))
    await reads(desk)
    expect(moves(desk)).toEqual([])
    expect(await desk.status()).toMatchObject({
      cash: dollars(10),
      cashElsewhere: dollars(90),
      cashStuck: "Moving it is switched off in the trading settings.",
    })
    // Switched on again, it goes at once.
    await desk.control({ money: HALF })
    await desk.until(() => {
      expect(desk.exchange.floor.cash).toBe(dollars(100))
    })
  })

  it("where a person moved it by hand, also after a restart", async () => {
    const { desk, trader } = await started(dollars(100))
    const { floor } = desk.exchange
    await reads(desk, 1)
    floor.transfer({
      clientId: null,
      from: CRYPTO,
      to: MAIN,
      amount: dollars(40),
    })
    await reads(desk)
    desk.kill(trader)
    const other = desk.trader("b")
    // What is paid in there beside it is brought here.
    floor.deposit(dollars(5), MAIN)
    await has(desk, other, dollars(65))
    await reads(desk)
    expect(floor.elsewhere).toBe(dollars(40))
    expect(moves(desk)).toHaveLength(1)
    expect(await desk.status()).toMatchObject({
      cashElsewhere: dollars(40),
      cashStuck: "Someone moved it there by hand, so the bot leaves it there.",
    })
  })

  it("for a bot in a numbered subaccount", async () => {
    const desk = await setUp("real")
    const { floor } = desk.exchange
    floor.open(dollars(10), dollars(90))
    floor.openSubaccount(3, dollars(50), dollars(25))
    desk.trader("a", { open: desk.openFor("a", { tradeSubaccount: 3 }) })
    await start(desk)
    await running(desk)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        cash: dollars(50),
        cashElsewhere: dollars(25),
        cashStuck: expect.stringMatching(/numbered subaccount/) as string,
      })
    })
    await desk.pass(300)
    expect(moves(desk)).toEqual([])
    expect(asked(desk, TRANSFERS)).toBe(0)
  })

  it("for a bot on the demo exchange", async () => {
    const desk = await setUp("demo")
    desk.exchange.floor.open(dollars(10), dollars(90))
    desk.trader("a")
    await start(desk)
    await running(desk)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({ cashElsewhere: dollars(90) })
    })
    await desk.pass(300)
    expect(moves(desk)).toEqual([])
    const status = await desk.status()
    expect(status).not.toHaveProperty("movesCash")
    expect(status).not.toHaveProperty("cashStuck")
  })
})

describe("a move of cash that does not go through", () => {
  it("is not asked for again while Kalshi has it on its way", async () => {
    const desk = await setUp("real")
    const { floor } = desk.exchange
    floor.open(0, dollars(100))
    floor.transferring = "pending"
    const trader = desk.trader("a")
    await start(desk)
    await desk.until(() => {
      expect(floor.transfers).toHaveLength(1)
    })
    floor.deposit(dollars(7), MAIN)
    await reads(desk, 3)
    expect(moves(desk)).toHaveLength(1)
    floor.transferring = "complete"
    floor.finishTransfers()
    // Then what was paid in meanwhile comes too.
    await has(desk, trader, dollars(107))
    expect(moves(desk)).toHaveLength(2)
  })

  it("is written down and tried again later when Kalshi fails it, and the run goes on", async () => {
    const { log, about } = listener()
    const desk = await setUp("real")
    const { floor } = desk.exchange
    floor.open(dollars(10), dollars(90))
    floor.transferring = "failed"
    const trader = desk.trader("a", { log })
    await start(desk)
    await desk.until(() => {
      expect(about("cash_not_moved")).toHaveLength(1)
    })
    // It trades with what it has.
    await buys(desk, trader, 13)
    floor.transferring = "complete"
    // It may have failed a second time by now. Then the wait is a minute.
    await reads(desk, 6)
    expect(floor.elsewhere).toBe(0)
    await has(desk, trader, floor.cash)
    expect(about("cash_moved")).toHaveLength(1)
    const { state, runId } = (await desk.status()) ?? {}
    expect({ state, runId }).toEqual({
      state: "running",
      runId: trader.state?.run?.id,
    })
  })

  it("is said once when the key may not move money, on the page too, and the run goes on", async () => {
    const { log, about } = listener()
    const desk = await setUp("real")
    const { floor } = desk.exchange
    floor.open(dollars(10), dollars(90))
    desk.exchange.trouble(
      MOVE,
      { kind: "refused", status: 403, code: "forbidden" },
      2
    )
    const trader = desk.trader("a", { log })
    await start(desk)
    await desk.until(async () => {
      expect(about("cash_not_moved")).toHaveLength(1)
      expect(await desk.status()).toMatchObject({
        state: "running",
        problem: null,
        cashElsewhere: dollars(90),
        cashStuck: expect.stringContaining('"write::transfer"') as string,
      })
    })
    await buys(desk, trader, 13)
    expect(floor.transfers).toEqual([])
    // The key may move money now. By then Kalshi has refused twice.
    await reads(desk, 7)
    expect(floor.elsewhere).toBe(0)
    expect(about("cash_not_moved")).toHaveLength(1)
    expect(await desk.status()).not.toHaveProperty("cashStuck")
  })

  it("leaves the cash there while Kalshi does not say what was moved", async () => {
    const desk = await setUp("real")
    desk.exchange.floor.open(dollars(10), dollars(90))
    desk.exchange.trouble(
      TRANSFERS,
      { kind: "refused", status: 403, code: "forbidden" },
      1_000
    )
    desk.trader("a")
    await start(desk)
    await running(desk)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        cashElsewhere: dollars(90),
        cashStuck: expect.stringMatching(
          /did not say what was moved/
        ) as string,
      })
    })
    expect(moves(desk)).toEqual([])
  })
})

describe("a move of cash whose answer never comes", () => {
  it("happens once when Kalshi took it in and the answer got lost", async () => {
    const desk = await setUp("real")
    const { floor } = desk.exchange
    floor.open(0, dollars(60))
    desk.exchange.trouble(MOVE, { kind: "answer lost" })
    const trader = desk.trader("a")
    await start(desk)
    await has(desk, trader, dollars(60))
    await reads(desk)
    expect(floor.transfers).toHaveLength(1)
    expect(trader.state?.cashMoves?.open).toBeNull()
  })

  it("happens once when the process ended in between and another one goes on", async () => {
    const desk = await setUp("real")
    const { floor } = desk.exchange
    floor.open(0, dollars(60))
    const held = desk.exchange.hold(MOVE, "answer")
    const trader = desk.trader("a")
    await start(desk)
    await desk.until(() => {
      expect(floor.transfers).toHaveLength(1)
    })
    // Kalshi has it, and nobody told this process. More is paid in while it is down.
    expect(trader.state?.cashMoves?.open?.id).toBe(floor.transfers[0]?.clientId)
    desk.kill(trader)
    held.release()
    floor.deposit(dollars(60), MAIN)
    const other = desk.trader("b")
    await has(desk, other, dollars(120))
    expect(floor.transfers.map(({ amount }) => amount)).toEqual([
      dollars(60),
      dollars(60),
    ])
  })

  it("goes out under the same name when the process ended before Kalshi heard of it", async () => {
    const desk = await setUp("real")
    const { floor } = desk.exchange
    floor.open(0, dollars(60))
    const held = desk.exchange.hold(MOVE, "request")
    const trader = desk.trader("a")
    await start(desk)
    await desk.until(() => {
      expect(trader.state?.cashMoves?.open).toMatchObject({ from: MAIN })
    })
    await held.arrived
    desk.kill(trader)
    expect(floor.transfers).toEqual([])
    const other = desk.trader("b")
    await has(desk, other, dollars(60))
    // The first request gets there after all.
    floor.deposit(dollars(60), MAIN)
    held.release()
    await desk.until(() => {
      expect(desk.exchange.turnedDown.map(({ call }) => call)).toContain(MOVE)
    })
    const names = moves(desk).map(({ body }) => body?.client_transfer_id)
    expect(names.slice(0, 2)).toEqual([names[0], names[0]])
    expect(floor.transfers).toHaveLength(1)
  })
})
