/**
 * The bot brings the cash of the account at Kalshi to the exchange of its markets:
 * `cash-moves.ts`.
 *
 * Real-money mode against the stand-in exchange on this computer. No order and no
 * move of cash of these tests leaves it.
 */
import type { BotControl, BotMoney } from "@ktrader/core"
import { DAY_PAUSE, planFor } from "@ktrader/core"
import { setKalshiAccount } from "@ktrader/db"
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

/** The books have this much cash. The exchange tells it to the hundredth of a cent. */
const has = (desk: Desk, trader: Trader, cash: number): Promise<void> =>
  desk.until(() => {
    const { cash: booked = NaN } = trader.state?.account ?? {}
    expect(Math.abs(booked - cash)).toBeLessThan(100)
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

/** Everything that the bot writes in its live log, and what it tells of its orders. */
function listener() {
  const said: string[] = []
  const told: string[] = []
  return {
    said,
    told,
    log: (_level: string, message: string, { event }: { event: string }) =>
      void said.push(`${event}: ${message}`),
    trace: ({ text }: { text: string }) => void told.push(text),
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
        `cash_moved: Moved $${cash}.00 from Kalshi's main exchange to Kalshi's exchange for crypto predictions. The bot trades with it from now on.`,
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
      // Until the bot has asked there, the books still have the cash of the old place.
      expect(floor.cash).toBe(0)
      expect(trader.state?.account.cash).toBe(dollars(100))
    })
    await toTurn(desk, 13, next)
    desk.show(next.ticker, 86, 88, PLENTY)
    await desk.until(() => {
      expect(positionOf(trader, next.ticker)).toBeGreaterThan(0)
    })
    expect(turnedDown(desk)).toEqual([])
  })
})

describe("cash that somebody else than the bot moves away", () => {
  const byHand = { clientId: null, from: CRYPTO, to: MAIN }

  it("is back on the bot's exchange within half a minute, each time, and the page has nothing to ask for", async () => {
    const { desk } = await started(dollars(100))
    const { floor } = desk.exchange
    await reads(desk, 1)
    for (const round of [1, 2]) {
      floor.transfer({ ...byHand, amount: dollars(40) })
      expect(floor.cash).toBe(dollars(60))
      await seconds(desk, 30)
      await desk.until(() => {
        expect(floor.cash).toBe(dollars(100))
      })
      expect(floor.elsewhere).toBe(0)
      expect(moves(desk)).toHaveLength(round)
    }
    expect(await desk.status()).not.toHaveProperty("cashStuck")
  })

  it("is brought back after a restart too", async () => {
    const { desk, trader } = await started(dollars(100))
    const { floor } = desk.exchange
    await reads(desk, 1)
    floor.transfer({ ...byHand, amount: dollars(40) })
    desk.kill(trader)
    const other = desk.trader("b")
    await reads(desk)
    await has(desk, other, dollars(100))
    expect(floor.elsewhere).toBe(0)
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

  it("for a bot in a numbered subaccount", async () => {
    const desk = await setUp("real")
    const { floor } = desk.exchange
    floor.open(dollars(10), dollars(90))
    floor.openSubaccount(3, dollars(50), dollars(25))
    desk.trader("a", {
      switches: { allowDemo: false, tradeSubaccount: 3 },
      open: desk.openFor("a", { allowDemo: false, tradeSubaccount: 3 }),
    })
    /** The same before the start: no page promises a move that never comes. */
    const says = () =>
      desk.until(async () => {
        expect(await desk.status()).toMatchObject({
          cash: dollars(50),
          cashElsewhere: dollars(25),
          movesCash: false,
          cashStuck: expect.stringMatching(/numbered subaccount/) as string,
        })
      })
    await desk.control({ plan: planFor(FAVORITE), money: HALF })
    await says()
    expect(await desk.status()).toMatchObject({ state: "off" })
    await start(desk)
    await running(desk)
    await says()
    await desk.pass(300)
    expect(moves(desk)).toEqual([])
    expect(asked(desk, TRANSFERS)).toBe(0)
  })

  it("while the bot opens no new trades because of the day's loss", async () => {
    const { desk, trader } = await started(dollars(100))
    const { floor } = desk.exchange
    await buys(desk, trader, 13)
    desk.settle(A, "no")
    await desk.until(() => {
      expect(trader.state?.account.results[A]).toBeDefined()
    })
    // Half of the account was lost.
    await desk.control({ limits: { ...NO_LIMITS, maxDailyLoss: dollars(10) } })
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "halted",
        problem: DAY_PAUSE,
      })
    })
    floor.deposit(dollars(30), MAIN)
    await reads(desk)
    expect(moves(desk)).toEqual([])
    expect(await desk.status()).toMatchObject({
      cashElsewhere: dollars(30),
      cashStuck: "The bot moves it when it opens new trades again.",
    })
    // The pause ends, and it goes at once.
    await desk.control({ limits: NO_LIMITS })
    await desk.until(() => {
      expect(floor.elsewhere).toBe(0)
    })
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

  it("is on the page and in the log once Kalshi has had it on its way for a minute", async () => {
    const { log, about } = listener()
    const { desk } = await started(dollars(10), {}, 0, { log })
    const { floor } = desk.exchange
    floor.transferring = "pending"
    floor.deposit(dollars(90), MAIN)
    await reads(desk)
    expect(floor.transfers).toHaveLength(1)
    // For the first minute it counts as money that is coming.
    const status = await desk.status()
    expect(status).toMatchObject({
      cash: dollars(10),
      worth: dollars(100),
      cashElsewhere: dollars(90),
      movesCash: true,
    })
    expect(status).not.toHaveProperty("cashStuck")
    await reads(desk, 4)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "running",
        worth: dollars(10),
        cashElsewhere: dollars(90),
        cashStuck: expect.stringMatching(/more than a minute/) as string,
      })
    })
    expect(about("cash_not_moved")).toHaveLength(1)
  })

  it("leaves the cash there while Kalshi does not say what was moved", async () => {
    const { log, about } = listener()
    const desk = await setUp("real")
    desk.exchange.floor.open(dollars(10), dollars(90))
    desk.exchange.trouble(
      TRANSFERS,
      { kind: "refused", status: 403, code: "forbidden" },
      1_000
    )
    desk.trader("a", { log })
    await start(desk)
    await running(desk)
    await seconds(desk, 66)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        cashElsewhere: dollars(90),
        cashStuck: expect.stringMatching(
          /does not say what was moved/
        ) as string,
      })
    })
    expect(moves(desk)).toEqual([])
    expect(about("cash_not_moved")).toHaveLength(1)
  })
})

describe("a move of cash whose answer never comes", () => {
  it("is in the log at once and on the page after a minute when Kalshi only ever answers with an error, and the run goes on", async () => {
    const { log, about } = listener()
    const desk = await setUp("real")
    const { floor } = desk.exchange
    floor.open(0, dollars(60))
    desk.exchange.trouble(
      MOVE,
      { kind: "refused", status: 503, code: "service_unavailable" },
      1_000
    )
    desk.trader("a", { log })
    await start(desk)
    await running(desk)
    await desk.until(() => {
      expect(about("cash_not_moved")).toEqual([
        expect.stringMatching(/does not know what came of it\. .*503/),
      ])
    })
    await reads(desk, 5)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "running",
        cashElsewhere: dollars(60),
        cashStuck: expect.stringMatching(/503/) as string,
      })
    })
    // One line for all its tries.
    expect(about("cash_not_moved")).toHaveLength(1)
    expect(moves(desk)).toEqual([])
  })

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

  it.each([
    ["Kalshi took it in", "answer lost"],
    ["it never arrived", "request lost"],
  ] as const)(
    "waits while the bot trades in another account at Kalshi, and happens once when it is back: %s",
    async (_, kind) => {
      const desk = await setUp("real")
      const { store, owner, clock, exchange } = desk
      const { floor } = exchange
      floor.open(0, dollars(60))
      floor.openSubaccount(3, dollars(100), dollars(25))
      exchange.trouble(MOVE, { kind })
      const trader = desk.trader("a")
      await desk.arm(FAVORITE, {
        limits: NO_LIMITS,
        armedUntil: null,
        money: HALF,
      })
      await desk.until(() => {
        expect(trader.state?.cashMoves?.open).toBeTruthy()
      })
      const open = trader.state?.cashMoves?.open
      await setKalshiAccount(store, owner, clock.now(), 3)
      await has(desk, trader, dollars(100))
      await running(desk)
      const before = moves(desk).length
      await seconds(desk, 45)
      // Nothing of the main account is touched, counted or forgotten here.
      expect(moves(desk)).toHaveLength(before)
      expect(trader.state?.cashMoves?.open).toEqual(open)
      expect(await desk.status()).toMatchObject({
        worth: dollars(100),
        cashElsewhere: dollars(25),
        movesCash: false,
      })

      await setKalshiAccount(store, owner, clock.now(), 0)
      await desk.until(() => {
        expect(trader.state?.subaccount).toBe(0)
      })
      await running(desk)
      await reads(desk, 4)
      await has(desk, trader, dollars(60))
      expect(floor.transfers.map(({ clientId }) => clientId)).toEqual([
        open?.id,
      ])
      expect(trader.state?.cashMoves?.open).toBeNull()
    }
  )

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
    await has(desk, other, dollars(60))
    // Not at once: cash that is new on the other exchange is left there for a few seconds.
    await reads(desk)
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

describe("the size of an order while cash is on its way", () => {
  /** $20 are here and $80 on their way, a few seconds before the turn with 12 minutes left. */
  const halfway = async (changes: Partial<BotControl> = {}) => {
    const { log, trace, told } = listener()
    const { desk, trader } = await started(dollars(20), changes, 0, {
      log,
      trace,
    })
    const { floor } = desk.exchange
    await toTurn(desk, 13)
    floor.transferring = "pending"
    floor.deposit(dollars(80), MAIN)
    await seconds(desk, 9)
    await desk.until(() => {
      expect(floor.transfers).toHaveLength(1)
    })
    return { desk, trader, floor, told }
  }

  it("is worked out from both and cut to what is here, and the bot says so", async () => {
    const { desk, trader, told } = await halfway()
    await turn(desk, 12, 86, 88)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBeGreaterThan(0)
    })
    // Half of $100 are $50. The $20 that are here pay for 20 contracts at the limit of 98 cents, with the fee.
    expect(sent(desk)[0]?.contracts).toBeGreaterThan(20)
    expect(turnedDown(desk)).toEqual([])
    expect(told).toContainEqual(
      expect.stringMatching(
        /^Made smaller .* \$20\.00 in cash does not cover this order .* Another \$80\.00 is on its way from another of Kalshi's exchanges\.$/
      )
    )
  })

  it("is nothing when less than the smallest trade is here, and the turn says what is coming", async () => {
    const { desk } = await halfway({
      money: { ...HALF, minTrade: dollars(30) },
    })
    await turn(desk, 12, 86, 88)
    await desk.until(async () => {
      const { turns = [] } = (await desk.status()) ?? {}
      expect(turns.at(-1)?.refused).toMatch(
        /^Only \$19\.\d\d of it fits, and your smallest trade is \$30\.00\. \$20\.00 in cash does not cover .* Another \$80\.00 is on its way/
      )
    })
    expect(sent(desk)).toEqual([])
  })

  it("is half of all of it once it has arrived", async () => {
    const { desk, trader, floor } = await halfway()
    floor.finishTransfers()
    await has(desk, trader, dollars(100))
    await turn(desk, 12, 86, 88)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBeGreaterThan(0)
    })
    expect(sent(desk)).toEqual([{ contracts: 56.34, cents: 98 }])
  })

  it("is nothing when nothing is here yet, and the turn says what is coming", async () => {
    const { desk, floor } = await halfway()
    floor.deposit(-dollars(20))
    await turn(desk, 12, 86, 88)
    await desk.until(async () => {
      const { turns = [] } = (await desk.status()) ?? {}
      expect(turns.at(-1)?.refused).toMatch(
        /^\$0\.00 is there\..* Another \$80\.00 is on its way/
      )
    })
    expect(sent(desk)).toEqual([])
  })
})

describe("an order that Kalshi refuses for lack of money", () => {
  it("makes the bot ask for the cash on every exchange at once, and it brings what is elsewhere", async () => {
    const { desk, trader } = await started(dollars(100))
    const { floor } = desk.exchange
    await toTurn(desk, 13)
    await desk.pass(300)
    // The $100 are gone from here since the bot's last look, and $40 were paid in on the main exchange.
    floor.deposit(dollars(5) - floor.cash)
    floor.deposit(dollars(40), MAIN)
    desk.trouble({ kind: "refused", status: 400, code: "insufficient_balance" })
    // Kalshi says what is here before it says what was moved. The order waits for both.
    desk.exchange.trouble(TRANSFERS, { kind: "answer late", ms: 400 })
    const before = asked(desk, TRANSFERS)
    desk.show(A, 86, 88, PLENTY)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBeGreaterThan(0)
    })
    // The clock of the test stood still meanwhile, so no usual question was due.
    expect(asked(desk, TRANSFERS)).toBeGreaterThan(before)
    // Half of the $45, as far as the $5 pay for it. Half of the $5 alone would be 2.8 contracts at the most.
    expect(sent(desk)[0]?.contracts).toBeGreaterThan(5)
    await seconds(desk, 9)
    await desk.until(() => {
      expect(floor.elsewhere).toBe(0)
    })
  })
})

describe("a clock that is set back", () => {
  it("does not keep the bot from asking what lies elsewhere and from bringing it", async () => {
    const { desk, trader } = await started(dollars(100))
    const { floor } = desk.exchange
    await reads(desk, 1)
    desk.clock.jump(-3_600_000)
    await desk.pass(100)
    floor.deposit(dollars(30), MAIN)
    await reads(desk, 2)
    await has(desk, trader, dollars(130))
  })
})
