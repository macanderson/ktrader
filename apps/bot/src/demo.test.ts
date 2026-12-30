/**
 * The trader on Kalshi's demo exchange, through the real gateway, against the
 * stand-in exchange on this computer. Nothing here reaches Kalshi: the gateway
 * refuses every address that is neither Kalshi's nor this computer's, and the
 * mode is "demo" throughout.
 *
 * Nobody has a key for the real demo exchange yet, so these tests are the proof
 * for now. What they cannot show is listed in docs/bot.md.
 */
import { CONTRACT, DOLLAR } from "@ktrader/core"
import { openPositions } from "@ktrader/core/risk/account"
import { openOrders } from "@ktrader/core/risk/order-machine"
import { ruleWith } from "@ktrader/core/sim/testing"
import { checkSignalLog } from "@ktrader/db"
import type { Trouble } from "@ktrader/kalshi/testing/mock-exchange"
import { afterEach, describe, expect, it } from "vitest"

import { NO_TRADE_KEY, OWNER } from "./testing/bench"
import {
  A,
  B,
  CREATE,
  first,
  GATEWAY_TIMING,
  LIMITS,
  positionOf,
  setUp,
  stopAll,
  TAKE,
  WAIT,
} from "./testing/exchange-desk"
import type { Trader } from "./trader"
import { venueOpener } from "./venues"

/** Buys two contracts of the side that leads, in every minute with 14 to 2 minutes left, and holds them to the result. */
const EVERY_MINUTE = ruleWith({
  entry: { kind: "leader", pick: "leader" },
  every: 60,
  maxEntries: 13,
  filters: { secondsLeft: { min: 120, max: 840 } },
  size: { kind: "contracts", contracts: 2 },
})

afterEach(stopAll)

describe("the trader on the demo exchange", () => {
  it("buys through the gateway and keeps the books the exchange keeps", async () => {
    const desk = await setUp()
    desk.show(A, 45, 47)
    const trader = desk.trader("a")
    await desk.arm(TAKE)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(2 * CONTRACT)
      expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
    })
    expect(desk.held(A)).toBe(2 * CONTRACT)
    expect(desk.created()).toHaveLength(1)
    const { cash } = desk.exchange.floor.account(0)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        mode: "demo",
        state: "running",
        cash,
        positions: [{ ticker: A, qty: 2 * CONTRACT, cost: 2 * 47 * 10_000 }],
        openOrders: [],
        problem: null,
      })
    })
    // The books started with the exchange's own cash, not with paper money.
    expect(trader.state?.account.start).toBe(1_000_000_000)
    const lines = await desk.signals()
    expect(lines.map(({ kind }) => kind)).toEqual([
      "run",
      "signal",
      "fill",
      "order",
    ])
    expect(lines[0]).toMatchObject({ mode: "demo" })
    expect(lines[2]).toMatchObject({
      price: 4_700,
      qty: 2 * CONTRACT,
      maker: false,
    })
    expect(lines[3]).toMatchObject({
      status: "filled",
      filledQty: 2 * CONTRACT,
    })
    expect(await checkSignalLog(desk.store, OWNER)).toMatchObject({
      ok: true,
      count: 4,
    })
    // The comparison with the exchange's positions finds nothing to complain about.
    await desk.pass(600)
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
    })
  })

  it("books nothing for an order that the exchange refuses, and never sends it again", async () => {
    const desk = await setUp()
    desk.show(A, 45, 47)
    const trader = desk.trader("a")
    desk.trouble({ kind: "refused", status: 400, code: "insufficient_balance" })
    await desk.arm(TAKE)
    await desk.until(() => {
      const [order] = Object.values(trader.state?.ledger ?? {})
      expect(order?.order.status).toBe("rejected")
    })
    expect(desk.created()).toEqual([])
    expect(positionOf(trader, A)).toBe(0)
    const [refused] = Object.keys(trader.state?.ledger ?? {})
    // The rule tries again two seconds later, as a new order with a new line in the log.
    desk.clock.jump(2_500)
    desk.show(A, 45, 47)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(2 * CONTRACT)
    })
    expect(desk.created()).toHaveLength(1)
    expect(desk.created()).not.toContain(refused)
    const sent = desk.exchange.requests
      .filter(({ call }) => call === CREATE)
      .map(({ body }) => body?.client_order_id)
    expect(new Set(sent).size).toBe(sent.length)
    const lines = await desk.signals()
    expect(lines.filter(({ kind }) => kind === "signal")).toHaveLength(2)
    expect(lines.find((line) => line.kind === "order")).toMatchObject({
      status: "rejected",
      filledQty: 0,
    })
  })

  it.each<[string, Trouble]>([
    ["the answer is lost", { kind: "answer lost" }],
    ["the answer is late", { kind: "answer late", ms: 400 }],
    ["the order is slow to arrive", { kind: "request slow", ms: 400 }],
    [
      "the order arrives late, after the connection dropped",
      { kind: "request late", ms: 300 },
    ],
  ])("books an order once when %s", async (_name, trouble) => {
    const desk = await setUp()
    desk.show(A, 45, 47)
    const trader = desk.trader("a")
    desk.trouble(trouble)
    await desk.arm(TAKE)
    await desk.until(() => {
      expect(desk.held(A)).toBe(2 * CONTRACT)
      expect(positionOf(trader, A)).toBe(2 * CONTRACT)
      expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
    })
    expect(desk.created()).toHaveLength(1)
    const { cash } = desk.exchange.floor.account(0)
    expect(trader.state?.account.cash).toBe(cash)
    await desk.pass(500)
    expect(positionOf(trader, A)).toBe(2 * CONTRACT)
    expect(await desk.status()).toMatchObject({ stopReason: null })
    const fills = (await desk.signals()).filter(({ kind }) => kind === "fill")
    expect(fills).toHaveLength(1)
  })

  it("books nothing when the order never arrives", async () => {
    const desk = await setUp()
    desk.show(A, 45, 47)
    const trader = desk.trader("a")
    desk.trouble({ kind: "request lost" })
    await desk.arm(TAKE)
    await desk.until(() => {
      const [order] = Object.values(trader.state?.ledger ?? {})
      expect(order?.order.status).toBe("unknown")
    })
    // While nobody knows, the order counts as open, and the rule holds still.
    expect(openOrders(trader.state?.ledger ?? {})).toHaveLength(1)
    await desk.pass(300)
    expect(Object.keys(trader.state?.ledger ?? {})).toHaveLength(1)
    // Ten seconds after its last chance to trade, the gateway is sure that it never arrived.
    desk.clock.jump(16_000)
    await desk.until(() => {
      const [order] = Object.values(trader.state?.ledger ?? {})
      expect(order?.order).toMatchObject({
        status: "rejected",
        filledQty: 0,
        error: "Kalshi never answered, and the order never turned up.",
      })
    })
    expect(desk.created()).toEqual([])
    expect(positionOf(trader, A)).toBe(0)
    expect(trader.state?.account.cash).toBe(desk.exchange.floor.account(0).cash)
    expect((await desk.status())?.stopReason).toBe(null)
  })

  it("books the same trades once when the connection drops and the news comes again", async () => {
    const desk = await setUp()
    desk.show(A, 45, 55)
    const trader = desk.trader("a")
    await desk.arm(WAIT)
    await desk.until(() => {
      expect(desk.exchange.floor.resting(A)).toHaveLength(1)
      expect(openOrders(trader.state?.ledger ?? {})).toMatchObject([
        { status: "resting", price: 4_600 },
      ])
    })
    // Half of it fills, the connection drops, and the other half fills while nobody listens.
    desk.exchange.floor.trade(A, "no", 4_600, CONTRACT)
    desk.exchange.disconnect()
    desk.exchange.floor.trade(A, "no", 4_600, CONTRACT)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(2 * CONTRACT)
      expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
    })
    desk.exchange.disconnect()
    await desk.pass(600)
    expect(positionOf(trader, A)).toBe(desk.held(A))
    expect(trader.state?.account.cash).toBe(desk.exchange.floor.account(0).cash)
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
    })
    const filled = (await desk.signals()).flatMap((line) =>
      line.kind === "fill" ? [line.qty] : []
    )
    expect(filled.reduce((sum, qty) => sum + qty, 0)).toBe(2 * CONTRACT)
  })

  it("keeps a part fill and lets the rest go", async () => {
    const desk = await setUp()
    // The bot sees two contracts on offer, and only half of one is left when its order arrives.
    desk.show(A, 45, 47, 2)
    desk.exchange.floor.setBook(A, {
      bid: [[4_500, 2 * CONTRACT]],
      ask: [[4_700, CONTRACT / 2]],
    })
    const trader = desk.trader("a")
    await desk.arm(TAKE)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(CONTRACT / 2)
    })
    expect(openOrders(trader.state?.ledger ?? {})).toMatchObject([
      { status: "resting", filledQty: CONTRACT / 2 },
    ])
    // The rest waits three seconds for more, and then it is over.
    desk.clock.jump(4_000)
    await desk.until(() => {
      expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
    })
    const [tracked] = Object.values(trader.state?.ledger ?? {})
    expect(tracked?.order).toMatchObject({
      status: "canceled",
      filledQty: CONTRACT / 2,
    })
    expect(desk.held(A)).toBe(CONTRACT / 2)
    expect(trader.state?.account.cash).toBe(desk.exchange.floor.account(0).cash)
    expect((await desk.signals()).at(-1)).toMatchObject({
      kind: "order",
      status: "canceled",
      filledQty: CONTRACT / 2,
    })
  })

  it("opens nothing while it has no news about its own orders", async () => {
    const desk = await setUp()
    const trader = desk.trader("a")
    await desk.arm(TAKE)
    await desk.until(async () => {
      expect((await desk.status())?.state).toBe("running")
    })
    // The connection to the exchange goes, and stays away.
    desk.exchange.refuse = 503
    desk.exchange.disconnect()
    await desk.until(async () => {
      expect((await desk.status())?.problem).toContain(
        "There is no news about our own orders."
      )
    })
    // Now there is something to buy. The bot does not, and writes down why.
    desk.show(A, 45, 47)
    await desk.pass(500)
    expect(desk.created()).toEqual([])
    expect(trader.state?.ledger).toEqual({})
    const refusals = (await desk.signals()).filter(
      (line) => line.kind === "signal"
    )
    expect(refusals).toHaveLength(1)
    expect(refusals[0]).toMatchObject({ order: null })
    expect(JSON.stringify(refusals[0])).toContain(
      "There is no news about our own orders."
    )
    // The connection comes back, and with it the order.
    desk.exchange.refuse = null
    desk.clock.jump(2_500)
    desk.show(A, 45, 47)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(2 * CONTRACT)
    })
    expect(desk.created()).toHaveLength(1)
  })

  it("stops when the owner says so and takes its waiting orders off the exchange", async () => {
    const desk = await setUp()
    desk.show(A, 45, 55)
    desk.show(B, 30, 40)
    const trader = desk.trader("a")
    await desk.arm(WAIT)
    await desk.until(() => {
      expect(desk.exchange.floor.resting()).toHaveLength(2)
      expect(openOrders(trader.state?.ledger ?? {})).toHaveLength(2)
    })
    await desk.control({ enabled: false })
    await desk.until(async () => {
      expect(desk.exchange.floor.resting()).toEqual([])
      expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
      expect(await desk.status()).toMatchObject({
        state: "off",
        stopReason: "stopped_by_owner",
        openOrders: [],
      })
    })
    // Somebody sells into where the orders were. Nothing is bought.
    desk.exchange.floor.trade(A, "no", 4_000, 5 * CONTRACT)
    await desk.pass(300)
    expect(desk.held(A)).toBe(0)
    expect(desk.created()).toHaveLength(2)
  })

  it("opens nothing more once the loss of the day is at its limit, and takes the waiting order back", async () => {
    const desk = await setUp()
    desk.show(A, 45, 55)
    desk.show(B, 30, 40)
    const trader = desk.trader("a")
    await desk.arm(WAIT)
    await desk.until(() => {
      expect(desk.exchange.floor.resting()).toHaveLength(2)
      expect(openOrders(trader.state?.ledger ?? {})).toHaveLength(2)
    })
    // The order on the first market fills. The one on the second still waits.
    desk.exchange.floor.trade(A, "no", 4_600, 2 * CONTRACT)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(2 * CONTRACT)
    })
    await desk.control({ limits: { ...LIMITS, maxDailyLoss: DOLLAR / 2 } })
    await desk.pass(200)
    expect((await desk.status())?.state).toBe("running")
    desk.settle(A, "no")
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "halted",
        // The run is not over. It waits for the next day.
        stopReason: null,
        openOrders: [],
        positions: [],
      })
      expect(desk.exchange.floor.resting()).toEqual([])
    })
    expect((await desk.status())?.problem).toContain(
      "The loss of the day reached your limit."
    )
    expect(trader.state?.account.cash).toBe(desk.exchange.floor.account(0).cash)
    desk.exchange.floor.trade(B, "no", 2_000, 5 * CONTRACT)
    await desk.pass(300)
    expect(desk.held(B)).toBe(0)
    expect(desk.created()).toHaveLength(2)
    const kinds = (await desk.signals()).map(({ kind }) => kind)
    expect(kinds).not.toContain("stop")
    // A higher limit lets it go on at once, in the same run.
    const runId = trader.state?.run?.id
    await desk.control({ limits: { ...LIMITS, maxDailyLoss: null } })
    desk.show(B, 30, 40)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "running",
        runId,
        problem: null,
      })
    })
  })
})

describe("a rule that buys every minute on the demo exchange", () => {
  type Desk = Awaited<ReturnType<typeof setUp>>
  /**
   * Moves on to just after the turn with this many minutes left, and shows the prices of that minute.
   *
   * An answer that is on its way during a jump of a minute looks a minute old, and the gateway rightly
   * trusts nothing older than five seconds. So the long jump ends three seconds before the turn. The
   * short one waits until the gateway has read the exchange's records again.
   */
  const turn = async (
    desk: Desk,
    minutesLeft: number,
    ...prices: [bid: number, ask: number, contracts?: number]
  ): Promise<void> => {
    const { clock, exchange } = desk
    const jumpTo = (ts: number) => clock.jump(ts - clock.now())
    const turnTs = first.closeTs - minutesLeft * 60_000
    const readings = () =>
      exchange.requests.filter(
        ({ call }) => call === "GET /exchange/user_data_timestamp"
      ).length
    jumpTo(turnTs - 3_000)
    const before = readings()
    // One begins when the last has ended. So with the second one the first is through.
    await desk.until(() => {
      expect(readings()).toBeGreaterThanOrEqual(before + 2)
    })
    jumpTo(turnTs + 200)
    desk.show(A, ...prices)
  }
  /** Waits until the books and the exchange both hold `contracts` of YES, or of NO when it is negative. */
  const holds = async (desk: Desk, trader: Trader, contracts: number) => {
    await desk.until(() => {
      expect(desk.held(A)).toBe(contracts * CONTRACT)
      expect(positionOf(trader, A)).toBe(contracts * CONTRACT)
      expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
    })
    const { cash } = desk.exchange.floor.account(0)
    expect(trader.state?.account.cash).toBe(cash)
  }

  it("keeps the exchange's books when it buys again, and when it buys the other side", async () => {
    const desk = await setUp()
    const trader = desk.trader("a")
    await desk.arm(EVERY_MINUTE)
    await desk.until(async () => {
      expect((await desk.status())?.state).toBe("running")
    })
    await turn(desk, 13, 60, 62)
    await holds(desk, trader, 2)
    // Only one contract is on offer. The bot takes the other one back at once.
    await turn(desk, 12, 64, 66, 1)
    await holds(desk, trader, 3)
    // Now NO leads. Kalshi sets what is bought off against what is held.
    await turn(desk, 11, 30, 32)
    await holds(desk, trader, 1)
    // This order closes the last YES contract and opens a NO contract.
    await turn(desk, 10, 28, 30)
    await holds(desk, trader, -1)
    await turn(desk, 9, 25, 27)
    await holds(desk, trader, -3)
    // Two looks in one minute buy once.
    await desk.pass(300)
    expect(desk.created()).toHaveLength(5)
    expect(desk.held(A)).toBe(-3 * CONTRACT)

    // The positions are compared with the exchange's all the time, and nothing was wrong.
    const { positionsCheckedTs, ...status } = (await desk.status())!
    expect(positionsCheckedTs).toBeGreaterThan(0)
    expect(status).toMatchObject({
      state: "running",
      stopReason: null,
      problem: null,
      positions: [{ ticker: A, qty: -3 * CONTRACT }],
    })
    const start = trader.state!.account.start
    desk.settle(A, "no")
    await desk.until(() => {
      expect(openPositions(trader.state!.account)).toEqual([])
      expect(trader.state?.account.cash).toBe(
        desk.exchange.floor.account(0).cash
      )
    })
    // Bought at 62, 62, 66, 70, 70, 72, 72, 75 and 75 cents: three pay nothing, six a dollar.
    const fees = trader.state!.account.fees
    expect(fees).toBeGreaterThan(0)
    expect(trader.state!.account.cash - start).toBe(
      6 * DOLLAR - 624 * 10_000 - fees
    )
    expect(await checkSignalLog(desk.store, OWNER)).toMatchObject({ ok: true })
  })

  // Two contracts cost $1.24 and their fee. Two turns fit into $2.60, a third does not.
  it.each<[keyof typeof LIMITS, string]>([
    ["maxMarketLoss", "on this market"],
    ["maxDailyLoss", "loss today"],
    ["maxDrawdown", "since the best point"],
  ])("buys no more once %s is used up", async (name, words) => {
    const limit = 2.6 * DOLLAR
    const desk = await setUp()
    const trader = desk.trader("a")
    await desk.arm(EVERY_MINUTE, { limits: { ...LIMITS, [name]: limit } })
    await desk.until(async () => {
      expect((await desk.status())?.state).toBe("running")
    })
    await turn(desk, 13, 60, 62)
    await holds(desk, trader, 2)
    await turn(desk, 12, 60, 62)
    await holds(desk, trader, 4)
    const refusals = async () =>
      (await desk.signals()).flatMap((line) =>
        line.kind === "signal" && line.refused !== null ? [line.refused] : []
      )
    for (const minutesLeft of [11, 10]) {
      await turn(desk, minutesLeft, 60, 62)
      await desk.until(async () => {
        expect(await refusals()).toHaveLength(12 - minutesLeft)
      })
    }
    expect((await refusals()).join()).toContain(words)
    expect(desk.created()).toHaveLength(2)
    expect(desk.held(A)).toBe(4 * CONTRACT)
    // All of it is lost, and that is still within the limit.
    desk.settle(A, "no")
    await desk.until(() => {
      expect(openPositions(trader.state!.account)).toEqual([])
    })
    const { cash, start } = trader.state!.account
    expect(cash).toBe(desk.exchange.floor.account(0).cash)
    expect(start - cash).toBeGreaterThan(2.48 * DOLLAR)
    expect(start - cash).toBeLessThan(limit)
  })
})

describe("a restart on the demo exchange", () => {
  it("in the middle of an order finds what became of it, and sends nothing twice", async () => {
    const desk = await setUp()
    desk.show(A, 45, 55)
    const old = desk.trader("a")
    await desk.arm(WAIT)
    await desk.until(() => {
      expect(desk.exchange.floor.resting(A)).toHaveLength(1)
      expect(openOrders(old.state?.ledger ?? {})).toMatchObject([
        { status: "resting" },
      ])
    })
    // Half fills and is booked. Then the process dies, and the other half fills while nobody is there.
    desk.exchange.floor.trade(A, "no", 4_600, CONTRACT)
    await desk.until(() => {
      expect(positionOf(old, A)).toBe(CONTRACT)
    })
    desk.kill(old)
    desk.exchange.floor.trade(A, "no", 4_600, CONTRACT)
    expect(desk.held(A)).toBe(2 * CONTRACT)

    const next = desk.trader("b")
    await desk.until(() => {
      expect(next.isHolding).toBe(true)
      expect(positionOf(next, A)).toBe(2 * CONTRACT)
      expect(openOrders(next.state?.ledger ?? {})).toEqual([])
    })
    expect(next.state?.account.cash).toBe(desk.exchange.floor.account(0).cash)
    expect(
      openPositions(next.state?.account ?? old.state!.account)
    ).toMatchObject([{ ticker: A, qty: 2 * CONTRACT, cost: 2 * 46 * 10_000 }])
    await desk.pass(600)
    // One order ever reached the exchange, and the run goes on where it was.
    expect(desk.created()).toHaveLength(1)
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
      runId: old.state?.run?.id,
      shift: { holder: "b" },
    })
    const lines = await desk.signals()
    expect(lines.filter(({ kind }) => kind === "signal")).toHaveLength(1)
    const filled = lines.flatMap((line) =>
      line.kind === "fill" ? [line.qty] : []
    )
    expect(filled.reduce((sum, qty) => sum + qty, 0)).toBe(2 * CONTRACT)
    expect(await checkSignalLog(desk.store, OWNER)).toMatchObject({ ok: true })
  })

  it("between saving an order and sending it sends that order never", async () => {
    const desk = await setUp()
    desk.show(A, 45, 47)
    let died = false
    const old = desk.trader("a")
    await desk.pass(300)
    // The process dies the moment its first order is about to leave.
    const open = venueOpener({
      switches: { allowDemo: true },
      holder: "a",
      demoKey: desk.exchange.credentials,
      tradeKey: NO_TRADE_KEY,
      gateway: {
        hosts: desk.exchange.hosts,
        timing: GATEWAY_TIMING,
        now: desk.clock.now,
      },
    })
    desk.kill(old)
    const doomed = desk.trader("a2", {
      open(...asked) {
        const venue = open(...asked)
        venue.gateway.place = () => {
          died = true
          return new Promise(() => undefined)
        }
        return venue
      },
    })
    await desk.arm(TAKE)
    await desk.until(() => {
      expect(died).toBe(true)
    })
    const [saved] = openOrders(doomed.state?.ledger ?? {})
    expect(saved).toMatchObject({ status: "pending" })
    desk.kill(doomed)
    expect(desk.created()).toEqual([])

    const next = desk.trader("b")
    await desk.until(() => {
      expect(next.isHolding).toBe(true)
    })
    // The new process asks the exchange. It trades nothing until it knows what became of the order.
    await desk.pass(500)
    expect((await desk.status())?.state).toBe("starting")
    expect(desk.created()).toEqual([])
    // Half a minute after the order's last chance, the exchange's lists prove that it never arrived.
    desk.clock.jump(45_000)
    await desk.until(() => {
      expect(next.state?.ledger[saved?.clientId ?? ""]?.order).toMatchObject({
        status: "rejected",
        filledQty: 0,
      })
    })
    expect(desk.created()).not.toContain(saved?.clientId)
    expect(positionOf(next, A)).toBe(desk.held(A))
  })

  it("hands over at the end of a shift without an order sent twice or a signal lost", async () => {
    const desk = await setUp()
    desk.show(A, 45, 55)
    const old = desk.trader("a")
    await desk.arm(WAIT)
    await desk.until(() => {
      expect(desk.exchange.floor.resting(A)).toHaveLength(1)
      expect(openOrders(old.state?.ledger ?? {})).toMatchObject([
        { status: "resting" },
      ])
    })
    const next = desk.trader("b")
    await desk.pass(200)
    expect(next.isHolding).toBe(false)
    old.leave()
    await desk.until(() => {
      expect(old.isGone).toBe(true)
      expect(next.isHolding).toBe(true)
    })
    // The old shift took its order off the exchange before it gave the lease up.
    expect(next.state?.ledger).toEqual(old.state?.ledger)
    expect(Object.values(next.state?.ledger ?? {})).toMatchObject([
      { order: { status: "canceled", filledQty: 0 } },
    ])
    // The new shift goes on with the same run, and places the rule's next order itself.
    desk.clock.jump(2_500)
    desk.show(A, 45, 55)
    await desk.until(() => {
      expect(desk.exchange.floor.resting(A)).toHaveLength(1)
    })
    const created = desk.created()
    expect(created).toHaveLength(2)
    expect(new Set(created).size).toBe(2)
    expect(next.state?.run?.id).toBe(old.state?.run?.id)
    const lines = await desk.signals()
    const signals = lines.flatMap((line) =>
      line.kind === "signal" && line.order ? [line.order.clientId] : []
    )
    expect(signals.sort()).toEqual([...created].sort())
    expect(await checkSignalLog(desk.store, OWNER)).toMatchObject({ ok: true })
  })
})
