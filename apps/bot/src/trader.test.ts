import type { BotMoney } from "@ktrader/core"
import {
  CONTRACT,
  DEFAULT_MONEY,
  defaultPlan,
  DOLLAR,
  PAPER_LIMITS,
  planFor,
  ruleChecksum,
  signalCosts,
} from "@ktrader/core"
import { causeOfLine } from "@ktrader/core/capture/causes"
import { PAPER_RUN_PLAN } from "@ktrader/core/go-live/paper-run"
import { openOrders } from "@ktrader/core/risk/order-machine"
import {
  armBot,
  readBotControl,
  startOver,
  startPaperRun,
  stopBot,
} from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { gainOfRun } from "./saved"
import {
  bench,
  CASH,
  frozen,
  LIMITS,
  market,
  OPEN,
  OWNER,
  ruleWith,
} from "./testing/bench"

const TICKER = "TEST-1"
/** Buys one YES contract at the price on offer and holds it to the result. */
const TAKE = ruleWith()
/** Bids one cent above the best bid and waits there for up to five minutes. */
const WAIT = ruleWith({
  order: { kind: "wait", offset: 1, cancelAfter: 300, cancelOnMove: null },
})

describe("the paper bot", () => {
  it("stays off until the owner arms it, and says why", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.run(3_000)
    expect(await desk.status()).toMatchObject({
      state: "off",
      mode: "paper",
      runId: null,
      note: "The bot is switched off.",
      cash: CASH,
      openOrders: [],
      positions: [],
      rule: null,
      problem: null,
      shift: { holder: "a", endsTs: null },
    })
    expect(trader.state?.ledger).toEqual({})
    expect(desk.trail.filter((step) => step.startsWith("place"))).toEqual([])
  })

  /** Buys one YES contract in every minute from 14 to 2 minutes before the close. */
  const TURNS = ruleWith({
    every: 60,
    maxEntries: 13,
    filters: { secondsLeft: { min: 120, max: 840 } },
  })
  /** Lets time pass with a new price every five seconds. */
  const trade = async (desk: ReturnType<typeof bench>, seconds: number) => {
    for (let passed = 0; passed < seconds; passed += 5) {
      desk.quote(TICKER, 48, 50)
      await desk.run(5_000)
    }
  }

  it("buys again in every minute while it holds what it bought before", async () => {
    // The first turn, with 14 minutes left, is 30 seconds away.
    const desk = bench(OPEN + 30_000)
    const trader = desk.trader("a")
    desk.list(market())
    await desk.arm(TURNS)
    await trade(desk, 220)
    expect((await desk.status())?.positions).toMatchObject([
      { ticker: TICKER, qty: 4 * CONTRACT, cost: 4 * 50 * CONTRACT * 100 },
    ])
    expect(desk.sends).toHaveLength(4)
    expect(
      desk.sends.every((one) => one.saved && one.logged && one.leased)
    ).toBe(true)
    const signals = (await desk.signals()).flatMap(({ line }) =>
      line.kind === "signal" ? [line] : []
    )
    const minutesLeft = signals.map(({ closeTs, ts }) =>
      Math.ceil((closeTs - ts) / 60_000)
    )
    expect(minutesLeft).toEqual([14, 13, 12, 11])
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })
  })

  it("stops buying in a window where its loss limit is used up", async () => {
    const desk = bench(OPEN + 30_000)
    desk.trader("a")
    desk.list(market())
    await desk.arm(TURNS, { limits: { ...LIMITS, maxMarketLoss: 1_200_000 } })
    await trade(desk, 220)
    // Two contracts at 50 cents and their fees fit into $1.20, a third does not.
    expect((await desk.status())?.positions).toMatchObject([
      { qty: 2 * CONTRACT },
    ])
    expect(desk.sends).toHaveLength(2)
    const refused = (await desk.signals()).flatMap(({ line }) =>
      line.kind === "signal" && line.refused !== null ? [line.refused] : []
    )
    // Each of the two turns after that says so.
    expect(refused).toHaveLength(2)
    expect(refused[0]).toContain("on this market")
  })

  it("has the payout of a result that it looked up itself to buy with", async () => {
    const desk = bench()
    const trader = desk.trader("a", {
      paperCash: 100 * DOLLAR,
      findResult: ({ ticker }) =>
        Promise.resolve(ticker === TICKER ? 10_000 : null),
    })
    desk.list(market())
    await desk.arm(ruleWith({ size: { kind: "contracts", contracts: 150 } }), {
      limits: PAPER_LIMITS,
    })
    desk.quote(TICKER, 48, 50, 1_000)
    await desk.run(5_000)
    expect(trader.state?.account.positions[TICKER]?.qty).toBe(150 * CONTRACT)

    // The market closes, and the stream drops it before it has a result.
    const openTs = market().closeTs
    const next = market({
      ticker: "TEST-2",
      openTs,
      closeTs: openTs + 900_000,
    })
    await desk.run(openTs + 200_000 - desk.now)
    desk.list(next)
    await desk.run(5_000)
    expect(trader.state?.account.results).toEqual({ [TICKER]: "yes" })

    // The next 150 contracts cost more than what was left without the payout.
    desk.quote("TEST-2", 48, 50, 1_000)
    await desk.run(5_000)
    expect(trader.state?.account.positions["TEST-2"]?.qty).toBe(150 * CONTRACT)
    expect(await desk.gateways.at(-1)?.balance()).toBe(
      trader.state?.account.cash
    )
  })

  describe("with the owner's money settings", () => {
    const settings = (changes: Partial<BotMoney> = {}): BotMoney => ({
      ...DEFAULT_MONEY,
      sizing: { kind: "dollars", dollars: 100 * DOLLAR },
      ...changes,
    })
    /** A bot that has bought in one turn, at 50 cents. */
    const afterOneTurn = async (money: BotMoney, limits = PAPER_LIMITS) => {
      const desk = bench(OPEN + 30_000)
      const trader = desk.trader("a")
      desk.list(market())
      await desk.arm(TURNS, { money, limits })
      for (let passed = 0; passed < 40; passed += 5) {
        desk.quote(TICKER, 48, 50, 5_000)
        await desk.run(5_000)
      }
      return { desk, trader }
    }
    const refusals = async (desk: ReturnType<typeof bench>) =>
      (await desk.signals()).flatMap(({ line }) =>
        line.kind === "signal" && line.refused !== null ? [line.refused] : []
      )

    it("buys for that much money, and not the one contract in the rule", async () => {
      const { desk } = await afterOneTurn(settings())
      // $100 pay for 193.23 contracts at 50 cents and a fee of 1.75.
      expect(await desk.status()).toMatchObject({
        positions: [{ qty: 19_323 }],
        money: settings(),
        limits: PAPER_LIMITS,
      })
    })

    it("takes a new size at its next look, without ending the run", async () => {
      const { desk } = await afterOneTurn(settings())
      const runId = (await desk.status())?.runId
      await desk.control({
        money: settings({ sizing: { kind: "contracts", contracts: 40 } }),
      })
      for (let passed = 0; passed < 60; passed += 5) {
        desk.quote(TICKER, 48, 50, 5_000)
        await desk.run(5_000)
      }
      expect(await desk.status()).toMatchObject({
        runId,
        state: "running",
        positions: [{ qty: 19_323 + 40 * CONTRACT }],
      })
    })

    it("makes an order smaller to fit a limit instead of dropping it", async () => {
      const { desk } = await afterOneTurn(settings(), {
        ...PAPER_LIMITS,
        maxMarketLoss: 30 * DOLLAR,
      })
      const [held] = (await desk.status())?.positions ?? []
      const cost = (held?.cost ?? 0) + (held?.fees ?? 0)
      expect(cost).toBeLessThanOrEqual(30 * DOLLAR)
      expect(cost).toBeGreaterThan(29 * DOLLAR)
      expect(await refusals(desk)).toEqual([])
    })

    it("sends nothing below the smallest trade, and says why", async () => {
      const { desk } = await afterOneTurn(settings({ minTrade: 50 * DOLLAR }), {
        ...PAPER_LIMITS,
        maxMarketLoss: 30 * DOLLAR,
      })
      expect(desk.sends).toEqual([])
      const [why] = await refusals(desk)
      expect(why).toContain("your smallest trade is $50.00")
      expect(why).toContain("on this market")
    })

    it("opens a new account with the money that was asked for, once the old one holds nothing", async () => {
      const { desk, trader } = await afterOneTurn(settings())
      const money = settings({ bankroll: 5_000 * DOLLAR, openedTs: desk.now })
      const before = (await desk.status())!
      expect(before.state).toBe("running")
      // Nobody has to start it again.
      await desk.control({ money })
      await trade(desk, 10)
      expect(await desk.status()).toMatchObject({
        state: "starting",
        stopReason: "stopped_by_owner",
        note: "The new paper account opens once everything the old one holds has its result.",
      })
      desk.list(market({ status: "settled", result: "yes" }))
      await desk.run(10_000)
      expect(await desk.status()).toMatchObject({
        state: "running",
        cash: 5_000 * DOLLAR,
        pnlTotal: 0,
        positions: [],
      })
      expect(trader.state?.paperOpenedTs).toBe(money.openedTs)
      // The next process goes on with the same account.
      desk.kill(trader)
      desk.trader("b")
      await desk.run(120_000)
      expect(await desk.status()).toMatchObject({
        shift: { holder: "b" },
        cash: 5_000 * DOLLAR,
      })
    })

    it("starts over on another strategy in a new $100 account, once the old one holds nothing", async () => {
      const { desk, trader } = await afterOneTurn(settings())
      const other = ruleWith({ every: 60, maxEntries: 2 })
      const openedTs = desk.now
      // The one click on a setup.
      await startOver(desk.store, OWNER, openedTs, planFor(other))
      await trade(desk, 10)
      expect(await desk.status()).toMatchObject({
        state: "starting",
        rule: { checksum: ruleChecksum(TURNS) },
        note: "The new paper account opens once everything the old one holds has its result.",
      })
      desk.list(market({ status: "settled", result: "yes" }))
      await desk.run(10_000)
      expect(await desk.status()).toMatchObject({
        state: "running",
        rule: { checksum: ruleChecksum(other), counted: false },
        money: { ...DEFAULT_MONEY, openedTs },
        limits: PAPER_LIMITS,
        cash: 100 * DOLLAR,
        pnlTotal: 0,
        positions: [],
      })
      expect(trader.state?.paperOpenedTs).toBe(openedTs)
    })

    it("opens no new account while the bot is off", async () => {
      const { desk, trader } = await afterOneTurn(settings())
      const before = trader.state?.paperOpenedTs
      await desk.control({
        enabled: false,
        money: settings({ openedTs: desk.now }),
      })
      desk.list(market({ status: "settled", result: "yes" }))
      await desk.run(10_000)
      expect((await desk.status())?.state).toBe("off")
      expect(trader.state?.paperOpenedTs).toBe(before)
    })

    it("keeps the account and the run when settings that were lost are set again", async () => {
      const opened = settings({ openedTs: OPEN })
      const { desk, trader } = await afterOneTurn(opened)
      expect(trader.state?.paperOpenedTs).toBe(OPEN)
      const runId = (await desk.status())?.runId
      await desk.control({ money: settings(), armedTs: desk.now })
      await trade(desk, 10)
      expect(await desk.status()).toMatchObject({ runId, state: "running" })
      expect(trader.state?.paperOpenedTs).toBe(OPEN)
    })

    it("leaves a run that counts with the size in its rule", async () => {
      const desk = bench(OPEN + 30_000)
      desk.trader("a")
      desk.list(market())
      await desk.arm(TURNS, { money: settings(), plan: frozen(TURNS) })
      await trade(desk, 40)
      expect(await desk.status()).toMatchObject({
        positions: [{ qty: CONTRACT }],
        money: null,
      })
    })

    it("starts the books of any run that counts anew with each arm, but for the paper run", async () => {
      const desk = bench(OPEN + 30_000)
      desk.trader("a")
      desk.list(market())
      await desk.arm(TURNS, { money: settings(), plan: frozen(TURNS) })
      await trade(desk, 40)
      desk.list(market({ status: "settled", result: "no" }))
      await desk.control({ armedUntil: 0 })
      await desk.run(8_000)
      const lapsed = (await desk.status())!
      expect(lapsed).toMatchObject({ state: "off", positions: [] })
      expect(lapsed.feesTotal).toBeGreaterThan(0)
      await desk.control({
        armedTs: desk.now,
        armedUntil: desk.now + 3_600_000,
      })
      await desk.run(8_000)
      // What the day has lost still counts, as for every run.
      expect(await desk.status()).toMatchObject({
        state: "running",
        feesTotal: 0,
        pnlTotal: lapsed.pnlTotal,
      })
    })
  })

  it("says where its prices come from and how new they are", async () => {
    const desk = bench()
    desk.trader("a")
    desk.list(market())
    await desk.run(3_000)
    expect((await desk.status())?.state).toBe("off")
    const quotedAt = desk.now
    desk.quote(TICKER, 48, 50)
    await desk.run(31_000)
    expect(await desk.status()).toMatchObject({
      prices: { source: "kalshi", lastTs: quotedAt },
    })
  })

  it("puts the rule on duty into the plan when it is armed without a rule chosen", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await armBot(desk.store, OWNER, desk.now, 3_600_000)
    await desk.run(8_000)
    const { rule } = defaultPlan()
    expect(await desk.status()).toMatchObject({
      state: "running",
      mode: "paper",
      rule: { checksum: ruleChecksum(rule), counted: false },
    })
    expect(trader.state?.run?.rule).toEqual(rule)
    const [first] = (await desk.signals()).map(({ line }) => line)
    expect(first).toMatchObject({ kind: "run", mode: "paper" })
    // The stand-in engine has no odds, and without odds this rule buys nothing.
    expect(desk.sends).toEqual([])
  })

  it("starts a run when it is armed and buys what the rule wants", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)

    const status = await desk.status()
    expect(status).toMatchObject({
      state: "running",
      stopReason: null,
      rule: { checksum: ruleChecksum(TAKE), counted: false },
      openOrders: [],
      positions: [{ ticker: TICKER, qty: CONTRACT, cost: 50 * CONTRACT * 100 }],
      atRisk: 50 * CONTRACT * 100,
      pnlToday: -17_500,
      pnlTotal: -17_500,
      feesTotal: 17_500,
      drawdown: 17_500,
      problem: null,
    })
    // One contract at 50 cents and its fee, and not a cent more.
    expect(status?.cash).toBe(CASH - 500_000 - 17_500)
    expect(status?.note).toContain("Trading the rule")

    const lines = (await desk.signals()).map(({ line }) => line)
    expect(lines.map(({ kind }) => kind)).toEqual([
      "run",
      "signal",
      "fill",
      "order",
    ])
    expect(lines[1]).toMatchObject({
      kind: "signal",
      ticker: TICKER,
      side: "yes",
      reason: "The rule always wants this side.",
      quote: { bid: 4_800, ask: 5_000, bidQty: 10_000, askQty: 10_000 },
      book: { bids: [[4_800, 10_000]], asks: [[5_000, 10_000]] },
      order: { book: "bid", price: 5_000, qty: CONTRACT },
      refused: null,
    })
    expect(lines[2]).toMatchObject({
      kind: "fill",
      signal: 2,
      price: 5_000,
      qty: CONTRACT,
      fee: 17_500,
      maker: false,
    })
    expect(lines[3]).toMatchObject({ signal: 2, status: "filled" })
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true, count: 4 })
    // The rule buys once on this market, however long it looks.
    await desk.run(20_000)
    expect(desk.trail.filter((step) => step.startsWith("place"))).toHaveLength(
      1
    )
  })

  it("saves an order, then writes its signal down, and only then sends it", async () => {
    const desk = bench()
    desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    const sent = desk.trail.findIndex((step) => step.startsWith("place"))
    expect(sent).toBeGreaterThan(1)
    // Right before the order: the state with the order in it, then the line of the signal.
    expect(desk.trail.slice(sent - 2, sent)).toEqual(["save", "log"])
    // At the moment it left, the store had the order in the books and its signal in the log.
    expect(desk.sends).toHaveLength(1)
    expect(desk.sends[0]).toMatchObject({ saved: true, logged: true })
    const saves = desk.trail.slice(0, sent).filter((step) => step === "save")
    expect(saves.length).toBeGreaterThan(1)
  })

  it("never sends an order whose run ended while it waited for the signal log", async () => {
    const desk = bench()
    const trader = desk.trader("a", { timing: { controlMs: 500 } })
    const swap = desk.store.compareAndSwap.bind(desk.store)
    let isDown = true
    desk.store.compareAndSwap = (name, body, expected) =>
      isDown && name.includes("/signals/")
        ? Promise.reject(new Error("The store did not answer."))
        : swap(name, body, expected)
    const orders = () => Object.values(trader.state?.ledger ?? {})
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    for (let tries = 0; tries < 80 && orders().length === 0; tries++)
      await desk.run(100)
    expect(orders()).toHaveLength(1)
    await stopBot(desk.store, OWNER, desk.now)
    isDown = false
    await desk.run(4_000)
    expect(desk.sends).toEqual([])
    expect(orders()[0]?.order).toMatchObject({
      status: "rejected",
      error: "It was never sent: its run had ended.",
    })
  })

  it("sends nothing while the signal log cannot be written", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    const swap = desk.store.compareAndSwap.bind(desk.store)
    let isDown = true
    desk.store.compareAndSwap = (name, body, expected) =>
      isDown && name.includes("/signals/")
        ? Promise.reject(new Error("The store did not answer."))
        : swap(name, body, expected)
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    // The order is in the books, and it has not left.
    expect(Object.values(trader.state?.ledger ?? {})).toHaveLength(1)
    expect(desk.sends).toEqual([])
    expect(await desk.signals()).toEqual([])
    expect((await desk.status())?.problem).toContain(
      "The signal log could not be written."
    )
    // An order that could not leave in time is given up. It is never sent late.
    await desk.run(8_000)
    const [first] = Object.values(trader.state?.ledger ?? {})
    expect(first?.order).toMatchObject({
      status: "rejected",
      filledQty: 0,
      error: "It was never sent: the signal log could not be written in time.",
    })
    expect(desk.sends).toEqual([])

    // The log can be written again. It gets every line it is owed, and the next order leaves after its line.
    isDown = false
    desk.quote(TICKER, 48, 50)
    await desk.run(8_000)
    expect(desk.sends.length).toBeGreaterThan(0)
    expect(desk.sends.map(({ clientId }) => clientId)).not.toContain(
      first?.order.clientId
    )
    expect(desk.sends.every(({ saved, logged }) => saved && logged)).toBe(true)
    const lines = (await desk.signals()).map(({ line }) => line)
    expect(lines[0]).toMatchObject({ kind: "run" })
    const signals = lines.filter((line) => line.kind === "signal")
    expect(signals.length).toBeGreaterThan(1)
    // The capture ledger knows by this line that the bot was too slow, although its time was not over yet.
    const given = lines
      .filter((line) => line.kind === "order")
      .find(({ clientId }) => clientId === first?.order.clientId)
    const wanted = signals.find(
      ({ order }) => order?.clientId === given?.clientId
    )
    if (!given || !wanted) throw new Error("Both are in the log.")
    expect(given.ts).toBeLessThan(wanted.order?.expiresTs ?? 0)
    expect(causeOfLine(wanted, undefined, given)).toBe("too_slow")
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })
    expect((await desk.status())?.problem).toBe(null)
  })

  it("never sends what the limits refuse, and writes the refusal down once", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(ruleWith({ size: { kind: "contracts", contracts: 3 } }), {
      limits: { ...LIMITS, maxOrderContracts: 2 },
    })
    await desk.run(30_000)
    expect(desk.trail.filter((step) => step.startsWith("place"))).toEqual([])
    expect(trader.state?.ledger).toEqual({})
    const lines = (await desk.signals()).map(({ line }) => line)
    // The rule tried again every two seconds. The log has the signal once.
    expect(lines.map(({ kind }) => kind)).toEqual(["run", "signal"])
    expect(lines[1]).toMatchObject({ kind: "signal", order: null })
    expect(lines[1]).toHaveProperty("refused")
    expect((lines[1] as { refused: string }).refused).toContain("3 contracts")
    expect(await desk.status()).toMatchObject({ state: "running", cash: CASH })
  })

  it("goes by the owner's limits alone, and by none that the owner has taken away", async () => {
    const desk = bench()
    desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    const limits = { ...LIMITS, maxOrderContracts: null, maxMarketLoss: null }
    await desk.arm(ruleWith({ size: { kind: "contracts", contracts: 40 } }), {
      limits,
    })
    await desk.run(6_000)
    expect(await desk.status()).toMatchObject({
      limits,
      positions: [{ qty: 40 * CONTRACT }],
    })
  })

  it("does not trade on a price that is too old", async () => {
    const desk = bench()
    desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.run((LIMITS.maxQuoteAgeMs ?? 0) + 1_000)
    await desk.arm(TAKE)
    await desk.run(6_000)
    expect(desk.trail.filter((step) => step.startsWith("place"))).toEqual([])
    desk.quote(TICKER, 48, 50)
    await desk.run(2_000)
    expect(desk.trail.filter((step) => step.startsWith("place"))).toHaveLength(
      1
    )
  })

  it("stops when the owner says so, and cancels what waits", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 52)
    await desk.arm(WAIT)
    await desk.run(8_000)
    expect((await desk.status())?.openOrders).toMatchObject([
      { ticker: TICKER, status: "resting", price: 4_900, postOnly: true },
    ])
    const runId = trader.state?.run?.id

    await desk.control({ enabled: false })
    await desk.run(8_000)
    expect(await desk.status()).toMatchObject({
      state: "off",
      runId,
      stopReason: "stopped_by_owner",
      note: "The bot is switched off.",
      openOrders: [],
      positions: [],
    })
    expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
    const lines = (await desk.signals()).map(({ line }) => line)
    expect(lines.map(({ kind }) => kind)).toEqual([
      "run",
      "signal",
      "stop",
      "order",
    ])
    expect(lines[3]).toMatchObject({ status: "canceled", filledQty: 0 })
    // Nothing more leaves, and the same arm does not start it again.
    await desk.control({ enabled: true })
    await desk.run(8_000)
    expect(desk.trail.filter((step) => step.startsWith("place"))).toHaveLength(
      1
    )
    expect((await desk.status())?.state).toBe("off")
  })

  it("renews an order that waits, and lets it go when the permission runs out", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 52)
    await desk.arm(WAIT, { armedUntil: desk.now + 40_000 })
    await desk.run(30_000)
    // An order lives ten seconds at a time. After thirty it is still the same one.
    const [order] = openOrders(trader.state?.ledger ?? {})
    expect(order).toMatchObject({ status: "resting" })
    expect(order?.expiresTs).toBeGreaterThan(desk.now)
    expect(desk.trail.filter((step) => step.startsWith("place"))).toHaveLength(
      1
    )

    await desk.run(20_000)
    expect(await desk.status()).toMatchObject({
      state: "off",
      stopReason: "expired",
      note: "The permission to trade has run out. Start the bot again.",
      openOrders: [],
    })
  })

  it("books the result only once the last order of its market is over", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    const spec = market()
    desk.list(spec)
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    expect(trader.state?.account.positions[TICKER]?.qty).toBe(CONTRACT)

    desk.list({ ...spec, status: "determined", result: "yes" })
    await desk.run(2_000)
    const status = await desk.status()
    // A dollar for the contract that cost 50 cents and a fee.
    expect(status).toMatchObject({
      positions: [],
      pnlTotal: 500_000 - 17_500,
      cash: CASH + 500_000 - 17_500,
      drawdown: 0,
    })
    expect(trader.state?.account.results).toEqual({ [TICKER]: "yes" })
    expect(trader.state?.results).toEqual({})
  })

  it("holds a result back while an order of that market may still trade", async () => {
    const desk = bench()
    const trader = desk.trader("a", { timing: { answerMs: 600_000 } })
    const spec = market()
    desk.list(spec)
    desk.quote(TICKER, 48, 50)
    await desk.run(1_000)
    // The answer to the order does not come: this gateway keeps it to itself.
    const [gateway] = desk.gateways
    if (!gateway) throw new Error("The trader has not opened a gateway.")
    const place = gateway.place.bind(gateway)
    let answer = (): void => undefined
    gateway.place = (request) =>
      new Promise((resolve) => {
        answer = () => {
          void place(request).then(resolve)
        }
      })
    await desk.arm(TAKE)
    await desk.run(5_000)
    desk.quote(TICKER, 48, 50)
    await desk.run(3_000)
    expect(openOrders(trader.state?.ledger ?? {})).toMatchObject([
      { status: "pending" },
    ])

    desk.list({ ...spec, status: "determined", result: "yes" })
    await desk.run(4_000)
    // The result is known and waits: the order could still have traded before it.
    expect(trader.state?.results).toMatchObject({ [TICKER]: { result: "yes" } })
    expect(trader.state?.account.results).toEqual({})

    answer()
    await desk.run(2_000)
    expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
    expect(trader.state?.results).toEqual({})
    expect(trader.state?.account.results).toEqual({ [TICKER]: "yes" })
  })

  it("halts when the run falls too far from its best point, while orders are open", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    const first = market()
    const second = market({ ticker: "TEST-2" })
    desk.list(first, second)
    desk.quote(TICKER, 48, 50)
    // Nobody offers the second market at the bot's price, so its order waits.
    desk.quote("TEST-2", 30, 60)
    const rule = ruleWith({
      size: { kind: "contracts", contracts: 4 },
      order: { kind: "wait", offset: 1, cancelAfter: 600, cancelOnMove: null },
      filters: { maxSpread: 40 },
    })
    await desk.arm(rule)
    await desk.run(6_000)
    // Somebody sells through the bid on the first market: the bot's order there fills.
    desk.feed({
      type: "prints",
      prints: [
        {
          id: "p1",
          ticker: TICKER,
          ts: desk.now,
          price: 4_800,
          qty: 4 * CONTRACT,
          taker: "no",
          block: false,
        },
      ],
    })
    await desk.run(2_000)
    expect(await desk.status()).toMatchObject({
      state: "running",
      positions: [{ ticker: TICKER, qty: 4 * CONTRACT }],
      openOrders: [{ ticker: "TEST-2", status: "resting" }],
    })

    // The owner narrows the limit, which no order has to be sent for.
    await desk.control({ limits: { ...LIMITS, maxDrawdown: DOLLAR } })
    await desk.run(6_000)
    expect((await desk.status())?.state).toBe("running")
    // The first market ends against the bot: four contracts at 49 cents are lost.
    desk.list({ ...first, status: "determined", result: "no" }, second)
    await desk.run(1_000)
    const halted = await desk.status()
    expect(halted).toMatchObject({
      stopReason: "drawdown",
      note: "The run fell as far from its best point as the limit allows.",
      positions: [],
    })
    expect(halted?.drawdown).toBeGreaterThanOrEqual(DOLLAR)
    await desk.run(8_000)
    // The order that was open when the stop fired is gone, and nothing new left.
    expect(await desk.status()).toMatchObject({
      state: "halted",
      openOrders: [],
    })
    expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
    expect(desk.trail.filter((step) => step.startsWith("place"))).toHaveLength(
      2
    )
    // The bot switched itself off. Only a new arm starts it again.
    expect((await readBotControl(desk.store, OWNER)).control.enabled).toBe(
      false
    )
    const kinds = (await desk.signals()).map(({ line }) => line.kind)
    expect(kinds.filter((kind) => kind === "stop")).toHaveLength(1)
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })

    desk.quote("TEST-2", 30, 60)
    await desk.arm(rule)
    await desk.run(8_000)
    // What the day has lost so far counts in the new run too.
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
      pnlToday: -1_960_000,
      drawdown: 1_960_000,
    })
    expect(trader.state?.run?.id).not.toBe(halted?.runId)
  })

  it("writes down the price 1, 3 and 5 minutes after a signal", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    const [, signal] = await desk.signals()
    const at = signal?.line.ts ?? 0

    await desk.run(at + 59_000 - desk.now)
    desk.quote(TICKER, 51, 53)
    await desk.run(at + 179_000 - desk.now)
    desk.quote(TICKER, 55, 57)
    await desk.run(at + 299_000 - desk.now)
    desk.quote(TICKER, 55, 57)
    await desk.run(2_000)

    const quotes = (await desk.signals()).flatMap(({ line }) =>
      line.kind === "quote" ? [line] : []
    )
    expect(quotes).toMatchObject([
      {
        signal: 2,
        afterMs: 60_000,
        quote: { bid: 5_100, ask: 5_300 },
        why: null,
      },
      {
        signal: 2,
        afterMs: 180_000,
        quote: { bid: 5_500, ask: 5_700 },
        why: null,
      },
      {
        signal: 2,
        afterMs: 300_000,
        quote: { bid: 5_500, ask: 5_700 },
        why: null,
      },
    ])
    for (const { ts, afterMs } of quotes) {
      expect(ts).toBeGreaterThanOrEqual(at + afterMs)
      expect(ts).toBeLessThan(at + afterMs + 1_000)
    }
    // Gate 4: the price three minutes later against the price paid, fee included.
    expect(signalCosts(await desk.signals())).toMatchObject([
      {
        seq: 2,
        side: "yes",
        quoted: 5_000,
        paid: 5_000,
        paidWithFee: 5_175,
        after: { 60000: 5_200, 180000: 5_600, 300000: 5_600 },
        gain3m: 425,
      },
    ])
    // Nothing is left to watch, so the state does not carry the signal along.
    expect(trader.state?.signals.watching).toEqual([])
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })
  })

  it("says so when there was no price to see after a signal", async () => {
    const desk = bench(OPEN + 12 * 60_000)
    desk.trader("a")
    const spec = market()
    desk.list(spec)
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(60_000)
    desk.quote(TICKER, 48, 50)
    await desk.run(3 * 60_000)
    desk.list({ ...spec, status: "determined", result: "yes" })
    await desk.run(2 * 60_000)
    const quotes = (await desk.signals()).flatMap(({ line }) =>
      line.kind === "quote" ? [line] : []
    )
    expect(quotes).toMatchObject([
      { afterMs: 60_000, quote: { bid: 4_800 }, why: null },
      { afterMs: 180_000, quote: null, why: "The market had closed." },
      { afterMs: 300_000, quote: null, why: "The market had closed." },
    ])
  })

  it("does not pass off an old price as the price after a signal", async () => {
    const desk = bench()
    desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    const at = (await desk.signals())[1]?.line.ts ?? 0
    // Five seconds is still the price of that moment. A little more is not.
    await desk.run(at + 55_000 - desk.now)
    desk.quote(TICKER, 51, 53)
    await desk.run(at + 174_500 - desk.now)
    desk.quote(TICKER, 55, 57)
    await desk.run(at + 181_000 - desk.now)
    const quotes = (await desk.signals()).flatMap(({ line }) =>
      line.kind === "quote" ? [line] : []
    )
    expect(quotes).toMatchObject([
      { afterMs: 60_000, quote: { bid: 5_100 }, why: null },
      {
        afterMs: 180_000,
        quote: null,
        why: "The newest price was too old.",
      },
    ])
  })

  it("takes the price after a signal as fresh when Kalshi's clock is behind", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    const at = (await desk.signals())[1]?.line.ts ?? 0
    await desk.run(at + 58_000 - desk.now)
    const quote = {
      ticker: TICKER,
      ts: desk.now - 60_000,
      provenTs: desk.now,
      bid: 5_100,
      bidQty: CONTRACT,
      ask: 5_300,
      askQty: CONTRACT,
      last: null,
    }
    trader.hear({ type: "quotes", quotes: [quote] }, desk.now)
    await desk.run(at + 61_000 - desk.now)
    const quotes = (await desk.signals()).flatMap(({ line }) =>
      line.kind === "quote" ? [line] : []
    )
    expect(quotes).toMatchObject([
      { afterMs: 60_000, quote: { bid: 5_100 }, why: null },
    ])
  })

  it("sells what it holds at a stop when the owner asked for that", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE, { flattenOnStop: true })
    await desk.run(8_000)
    expect((await desk.status())?.positions).toHaveLength(1)
    desk.quote(TICKER, 47, 49)
    await desk.control({ enabled: false })
    await desk.run(8_000)
    const status = await desk.status()
    expect(status).toMatchObject({
      state: "off",
      positions: [],
      openOrders: [],
    })
    // Bought at 50, sold at the bid of 47, and a fee each way.
    expect(status?.pnlTotal).toBe(-30_000 - 17_500 - 17_500)
    const orders = Object.values(trader.state?.ledger ?? {}).map(
      ({ order }) => order
    )
    expect(orders).toMatchObject([
      { reduceOnly: false, status: "filled" },
      {
        reduceOnly: true,
        tif: "ioc",
        book: "ask",
        status: "filled",
        price: 4_200,
      },
    ])
  })
})

describe("what is held and cannot be sold", () => {
  const UNSOLD =
    "What is held on TEST-1 cannot be sold. Nobody bids for it right now."
  /** From now on somebody offers YES at 50 cents, and nobody bids for it. */
  const noBids = (desk: ReturnType<typeof bench>): void => {
    const ts = desk.now
    const ask = { price: 5_000, qty: CONTRACT }
    desk.feed({
      type: "quotes",
      quotes: [
        {
          ticker: TICKER,
          ts,
          bid: null,
          bidQty: 0,
          ask: ask.price,
          askQty: ask.qty,
          last: null,
        },
      ],
    })
    desk.feed({
      type: "book",
      book: { ticker: TICKER, ts, bids: [], asks: [ask] },
    })
  }

  it("is said once and stays in the status until the sale goes out", async () => {
    const desk = bench()
    const lines: string[] = []
    const trader = desk.trader("a", {
      trace: ({ level, text }) => {
        if (level === "warn") lines.push(text)
      },
    })
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE, { flattenOnStop: true })
    await desk.run(8_000)
    noBids(desk)
    await desk.control({ enabled: false })
    await desk.run(12_000)
    expect(trader.state?.run?.stopReason).toBe("stopped_by_owner")
    expect(trader.state?.account.positions[TICKER]?.qty).toBe(CONTRACT)
    expect(lines).toEqual(["Not sold. Nobody bids for it right now."])
    // It is no `problem`: that word means that nothing new is opened.
    expect(await desk.status()).toMatchObject({ problem: null, unsold: UNSOLD })

    desk.quote(TICKER, 47, 49)
    await desk.run(4_000)
    expect(await desk.status()).toMatchObject({ positions: [], unsold: null })
    expect(lines).toHaveLength(1)
  })

  it("is said as well when the rule itself wants to get out", async () => {
    const desk = bench()
    const lines: string[] = []
    const trader = desk.trader("a", {
      trace: ({ level, text }) => {
        if (level === "warn") lines.push(text)
      },
    })
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    // Sells ten seconds after it has bought.
    await desk.arm(ruleWith({ exit: { after: 10 } }))
    await desk.run(8_000)
    expect(trader.state?.account.positions[TICKER]?.qty).toBe(CONTRACT)
    noBids(desk)
    await desk.run(12_000)
    expect(trader.state?.account.positions[TICKER]?.qty).toBe(CONTRACT)
    expect(lines).toEqual(["Not sold. Nobody bids for it right now."])
    expect(await desk.status()).toMatchObject({
      state: "running",
      problem: null,
      unsold: UNSOLD,
    })

    desk.quote(TICKER, 47, 49)
    await desk.run(4_000)
    expect(await desk.status()).toMatchObject({ positions: [], unsold: null })
    expect(lines).toHaveLength(1)
  })

  it("tells of a cancel that is not confirmed", async () => {
    const desk = bench()
    const events: string[] = []
    desk.trader("a", {
      log: (_level, _message, { event }) => {
        events.push(event)
      },
    })
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(WAIT)
    await desk.run(8_000)
    const [gateway] = desk.gateways
    if (!gateway) throw new Error("No gateway was opened.")
    gateway.cancel = () => Promise.reject(new Error("No answer."))
    await desk.control({ enabled: false })
    await desk.run(8_000)
    expect(events.filter((one) => one === "cancel_unconfirmed")).toHaveLength(1)
  })
})

describe("the bot's memory", () => {
  it("lets go of a market it never ordered on", async () => {
    const desk = bench(OPEN + 30_000)
    const trader = desk.trader("a", { timing: { retireMs: 1_000 } })
    const dear = ruleWith({
      every: 60,
      maxEntries: 13,
      filters: {
        secondsLeft: { min: 120, max: 840 },
        price: { min: 1, max: 2 },
      },
    })
    desk.list(market())
    await desk.arm(dear)
    for (let n = 0; n < 10; n++) {
      desk.quote(TICKER, 48, 50)
      await desk.run(5_000)
    }
    expect(Object.keys(trader.state?.rules ?? {})).toEqual([TICKER])
    desk.list(market({ ticker: "TEST-2" }))
    await desk.run(180_000)
    expect(Object.keys(trader.state?.rules ?? {})).not.toContain(TICKER)
  })
})

describe("a run that counts", () => {
  it("starts with the checksum of the rule as this bot would trade it", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE, { plan: frozen(TAKE) })
    await desk.run(8_000)
    expect(await desk.status()).toMatchObject({
      state: "running",
      rule: { checksum: ruleChecksum(TAKE), counted: true },
    })
    expect(trader.state?.run).toMatchObject({ counted: true })
    const [first] = await desk.signals()
    expect(first?.line).toMatchObject({
      kind: "run",
      rule: { checksum: ruleChecksum(TAKE), counted: true },
    })
  })

  it("is refused when the plan froze another rule", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    const other = ruleWith({ cooldown: 5 })
    for (const checksum of [ruleChecksum(other), null]) {
      await desk.arm(TAKE, {
        plan: { kind: "rule", rule: TAKE, counted: true, checksum },
      })
      await desk.run(8_000)
      const status = await desk.status()
      expect(status).toMatchObject({ state: "off", runId: null, rule: null })
      expect(status?.note).toContain("A run that counts needs the same rule.")
    }
    expect(trader.state?.run).toBe(null)
    expect(desk.trail.filter((step) => step.startsWith("place"))).toEqual([])
    expect(await desk.signals()).toEqual([])
  })

  it("ends when the plan is changed under it", async () => {
    const desk = bench()
    desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 52)
    await desk.arm(WAIT, { plan: frozen(WAIT) })
    await desk.run(8_000)
    expect((await desk.status())?.state).toBe("running")
    const runId = (await desk.status())?.runId
    await desk.control({
      plan: frozen(ruleWith({ order: WAIT.order, cooldown: 9 })),
    })
    await desk.run(6_000)
    desk.quote(TICKER, 48, 52)
    await desk.run(8_000)
    // The new one trades in a run of its own, without a new arm.
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
      openOrders: [{ ticker: TICKER }],
    })
    expect((await desk.status())?.runId).not.toBe(runId)
    const stops = (await desk.signals()).flatMap(({ line }) =>
      line.kind === "stop" ? [line] : []
    )
    expect(stops).toMatchObject([
      {
        runId,
        reason: "stopped_by_owner",
        note: "Another strategy was chosen. The bot goes on with that one.",
      },
    ])
  })
})

describe("the paper run", () => {
  const DAY = 24 * 3_600_000
  const HOUR = 3_600_000
  /** A bot on paper that was told to begin the run, some days ago if asked, and then armed. */
  const begin = async (tickers = [TICKER], daysAgo = 0) => {
    const desk = bench(OPEN + 30_000)
    const trader = desk.trader("a")
    const specs = tickers.map((ticker) => market({ ticker }))
    desk.list(...specs)
    // Our odds beat any price below 98 cents.
    for (const ticker of tickers) desk.setOdds(ticker, 0.999)
    await startPaperRun(desk.store, OWNER, desk.now - daysAgo * DAY, true)
    await arm(desk, HOUR)
    /** Lets time pass with new prices every five seconds. */
    const trade = async (seconds: number, bid: number, ask: number) => {
      for (let passed = 0; passed < seconds; passed += 5) {
        for (const ticker of tickers) desk.quote(ticker, bid, ask, 100_000)
        await desk.run(5_000)
      }
    }
    const settle = async (result: "yes" | "no") => {
      desk.list(
        ...specs.map(
          (spec) => ({ ...spec, status: "settled", result }) as const
        )
      )
      await desk.run(5_000)
    }
    return { desk, trader, trade, settle }
  }
  const arm = (desk: ReturnType<typeof bench>, forMs: number) =>
    startPaperRun(desk.store, OWNER, desk.now, false, forMs)

  it("opens its own account and buys 100 contracts in every minute", async () => {
    const { desk, trade } = await begin()
    await trade(160, 48, 50)
    const { openedTs } = (await readBotControl(desk.store, OWNER)).control
      .money ?? { openedTs: null }
    expect(await desk.status()).toMatchObject({
      state: "running",
      rule: { checksum: PAPER_RUN_PLAN.checksum, counted: true },
      paperOpenedTs: openedTs,
      // The settings do not size its trades, the frozen rule does.
      money: null,
      positions: [{ qty: 300 * CONTRACT, cost: 150 * DOLLAR }],
    })
    const { cash, feesTotal } = (await desk.status())!
    expect(cash).toBe(9_850 * DOLLAR - feesTotal)
    expect(desk.sends).toHaveLength(3)
  })

  it("goes on in the same run when the arm is renewed before it runs out", async () => {
    const { desk, trade } = await begin()
    await arm(desk, 60_000)
    await trade(40, 48, 50)
    const before = (await desk.status())!
    expect(before).toMatchObject({ state: "running" })
    await arm(desk, 31 * DAY)
    // The first arm is over by now.
    await trade(120, 48, 50)
    expect(await desk.status()).toMatchObject({
      state: "running",
      runId: before.runId,
      stopReason: null,
      positions: [{ qty: 300 * CONTRACT }],
    })
  })

  it("keeps its profit, its fees and its best point when it was not armed for a while", async () => {
    const { desk, trader, trade, settle } = await begin()
    await arm(desk, 60_000)
    await trade(120, 60, 62)
    const lapsed = (await desk.status())!
    expect(lapsed).toMatchObject({ state: "off", stopReason: "expired" })
    await settle("no")
    const lost = (await desk.status())!
    expect(lost.pnlTotal).toBeLessThan(-62 * DOLLAR)
    expect(lost.drawdown).toBe(-lost.pnlTotal)
    expect(lost.feesTotal).toBeGreaterThan(0)
    expect(lost).toMatchObject({
      pnlRun: lost.pnlTotal,
      feesRun: lost.feesTotal,
    })

    await arm(desk, HOUR)
    await desk.run(8_000)
    const again = (await desk.status())!
    expect(again).toMatchObject({
      state: "running",
      pnlTotal: lost.pnlTotal,
      drawdown: lost.drawdown,
      feesTotal: lost.feesTotal,
      cash: lost.cash,
      // Nothing of it is this run's own.
      pnlRun: 0,
      feesRun: 0,
    })
    expect(again.runId).not.toBe(lost.runId)
    expect(gainOfRun(trader.state!, trader.state!.run!)).toEqual({
      pnl: 0,
      fees: 0,
    })
  })

  it("writes a deep fall down and goes on", async () => {
    const tickers = ["TEST-1", "TEST-2", "TEST-3"]
    const { desk, trade, settle } = await begin(tickers)
    // 97 cents and a fee, three times a minute.
    await trade(780, 95, 97)
    const full = (await desk.status())!
    expect(full.positions).toHaveLength(3)
    expect(full.paperRecord?.totals.orders).toBe(0)
    await settle("no")
    const lost = (await desk.status())!
    expect(lost).toMatchObject({ state: "running", stopReason: null })
    expect(lost.drawdown).toBeGreaterThan(3_609 * DOLLAR)
    expect(lost.paperRecord).toMatchObject({
      nextLook: 1_000,
      totals: {
        pnl: lost.pnlTotal,
        qty: lost.paperRecord!.totals.orders * 100 * CONTRACT,
      },
      verdicts: [{ result: "fell" }],
    })

    const next = market({
      ticker: "TEST-4",
      openTs: desk.now,
      closeTs: desk.now + 130_000,
    })
    desk.list(next)
    desk.setOdds(next.ticker, 0.999)
    for (let passed = 0; passed < 20; passed += 5) {
      desk.quote(next.ticker, 48, 50, 100_000)
      await desk.run(5_000)
    }
    expect((await desk.status())?.positions).toHaveLength(1)
  })

  it("buys fewer contracts once its account cannot pay for 100", async () => {
    const { desk, trader, trade } = await begin()
    await trade(5, 48, 50)
    const { account } = trader.state!
    const lost = account.cash - 45 * DOLLAR
    Object.assign(trader.state!, {
      account: {
        ...account,
        cash: 45 * DOLLAR,
        days: { "2026-01-02": -lost },
      },
    })
    await trade(35, 48, 50)
    // One costs 51.75 cents with its fee, and a cent is kept for rounding.
    expect(await desk.status()).toMatchObject({
      state: "running",
      problem: null,
      positions: [{ qty: 86.93 * CONTRACT }],
    })
  })

  it("is judged when it reaches the number of orders, and keeps the verdict over a stop", async () => {
    const { desk, trader, trade, settle } = await begin()
    await trade(100, 48, 50)
    const { paperRecord } = trader.state!
    expect(paperRecord).toMatchObject({ tallies: [], verdicts: [] })
    // As if it had bought 999 times before.
    Object.assign(trader.state!, {
      paperRecord: {
        ...paperRecord,
        tallies: [
          {
            day: "2026-01-02",
            look: 0,
            orders: 999,
            qty: 99_900 * CONTRACT,
            pnl: 1_998 * DOLLAR,
          },
        ],
      },
    })
    await settle("yes")
    const judged = (await desk.status())!
    const bought = judged.paperRecord!.totals.orders - 999
    expect(bought).toBeGreaterThan(0)
    expect(judged).toMatchObject({
      state: "running",
      paperRecord: {
        nextLook: 2_500,
        totals: { pnl: 1_998 * DOLLAR + judged.pnlTotal, days: 2 },
        verdicts: [{ result: "passed", orders: 999 + bought }],
      },
    })
    await arm(desk, 1_000)
    await desk.run(8_000)
    expect(await desk.status()).toMatchObject({ state: "off" })
    await arm(desk, HOUR)
    await desk.run(8_000)
    expect(await desk.status()).toMatchObject({
      state: "running",
      paperRecord: judged.paperRecord,
    })
  })

  it("leaves what it has shown behind when a start on a strategy ends it", async () => {
    const { desk, trader, trade, settle } = await begin()
    await trade(100, 48, 50)
    await settle("yes")
    const last = (await desk.status())!
    expect(last.endedPaperRuns).toEqual([])
    const { openedTs, totals, fall, verdicts } = last.paperRecord!
    expect(totals.orders).toBeGreaterThan(0)

    const endedTs = desk.now
    await armBot(desk.store, OWNER, endedTs, null)
    await desk.run(8_000)
    const next = (await desk.status())!
    expect(next).toMatchObject({
      state: "running",
      paperOpenedTs: endedTs,
      paperRecord: null,
      endedPaperRuns: [{ openedTs, totals, fall, verdicts }],
    })
    expect(next.endedPaperRuns![0]!.endedTs).toBeGreaterThanOrEqual(endedTs)

    // A later run without a result leaves nothing, and the first one stays, over a new process too.
    await startPaperRun(desk.store, OWNER, desk.now, true)
    await desk.run(8_000)
    expect((await desk.status())?.paperRecord).toMatchObject({ verdicts: [] })
    await armBot(desk.store, OWNER, desk.now, null)
    await desk.run(8_000)
    trader.leave()
    await desk.run(2_000)
    desk.trader("b")
    await desk.run(8_000)
    expect(await desk.status()).toMatchObject({
      shift: { holder: "b" },
      paperRecord: null,
      endedPaperRuns: next.endedPaperRuns,
    })
  })

  it("has no end of its own", async () => {
    const { desk, trade } = await begin([TICKER], 200)
    await trade(40, 48, 50)
    expect(await desk.status()).toMatchObject({
      state: "running",
      positions: [{ qty: 100 * CONTRACT }],
    })
  })
})
