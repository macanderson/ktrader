/** What the bot does when something goes wrong for a moment: it must not end its run over it, and it must come back by itself. */
import type { OrderRequest, Position } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { openAccount, recordFill } from "@ktrader/core/risk/account"
import type { BotHistory } from "@ktrader/db"
import { readBotControl, stopBot } from "@ktrader/db"
import { afterEach, describe, expect, it } from "vitest"

import { withPosition } from "./books"
import { booksOf } from "./saved"
import {
  bench,
  market,
  NO_TRADE_KEY,
  OWNER,
  ruleWith,
  TICK_MS,
} from "./testing/bench"
import type { Bench } from "./testing/bench"
import {
  A,
  positionOf,
  setUp,
  stopAll,
  TAKE,
  WAIT,
} from "./testing/exchange-desk"
import type { Trader, TraderOptions, Venue } from "./trader"
import { venueOpener } from "./venues"

afterEach(stopAll)
const TICKER = "TEST-1"
/** What `desk.show` puts on offer on the exchange desk. A rule that takes buys all of it. */
const OFFERED = 5 * CONTRACT

/** A paper bot that holds one contract, and whose exchange then shows a list without it for as long as that place to trade is open. */
async function withWrongList(options: Partial<TraderOptions> = {}) {
  const desk = bench()
  const trader = desk.trader("a", options)
  desk.list(market())
  desk.quote(TICKER, 48, 50)
  await desk.arm(ruleWith())
  await desk.run(40_000)
  expect(desk.sends).toHaveLength(1)
  const [gateway] = desk.gateways
  if (!gateway) throw new Error("No gateway was opened.")
  gateway.positions = () => Promise.resolve<Position[]>([])
  return { desk, trader, first: trader.state?.run?.id }
}

/** Lets time pass until the run has ended, and answers when that was. */
async function untilEnded(desk: Bench, trader: Trader): Promise<number> {
  for (let passed = 0; passed < 120_000; passed += TICK_MS) {
    const ended = trader.state?.run?.endedTs
    if (ended != null) return ended
    await desk.run(TICK_MS)
  }
  throw new Error("The run did not end.")
}

const enabled = async (desk: Bench): Promise<boolean> =>
  (await readBotControl(desk.store, OWNER)).control.enabled

/** Opens a place to trade on paper as the bot's own program does, for a test that puts something in between. */
const paperOpener = (): TraderOptions["open"] =>
  venueOpener({
    switches: { allowDemo: false },
    holder: "a",
    demoKey: null,
    tradeKey: NO_TRADE_KEY,
  })

describe("the comparison of the positions with the exchange", () => {
  it("does not count one list twice when the save of its look fails", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(ruleWith())
    // From here on the heartbeat saves the books in the same look that takes in the exchange's positions.
    await desk.run(40_000)
    expect(desk.sends).toHaveLength(1)
    const [gateway] = desk.gateways
    if (!gateway) throw new Error("No gateway was opened.")

    // One list that trails: it does not have the trade yet. The save of the look that takes it fails once.
    const answer = gateway.positions.bind(gateway)
    const swap = desk.store.compareAndSwap.bind(desk.store)
    let asked = 0
    let failed = 0
    gateway.positions = () => {
      gateway.positions = answer
      asked += 1
      return Promise.resolve<Position[]>([])
    }
    let failing = false
    desk.store.compareAndSwap = (name, body, expected) => {
      if (!failing || !name.endsWith("/state.json"))
        return swap(name, body, expected)
      failing = false
      failed += 1
      return Promise.reject(new Error("The store did not answer."))
    }
    while (asked === 0) await desk.run(TICK_MS)
    failing = true
    await desk.run(TICK_MS)
    expect(failed).toBe(1)
    await desk.run(20_000)
    expect(trader.state?.run).toMatchObject({ endedTs: null, stopReason: null })
  })
})

describe("the start of a run", () => {
  it("goes on when one request for the order group gets lost", async () => {
    const desk = await setUp("real")
    desk.show(A, 45, 47)
    const trader = desk.trader("a")
    await desk.arm(WAIT)
    await desk.until(() => {
      expect(desk.exchange.floor.resting()).toHaveLength(1)
    })
    await stopBot(desk.store, desk.owner, desk.clock.now())
    await desk.until(async () => {
      expect((await desk.status())?.state).toBe("off")
    })
    const before = trader.state?.run?.id
    desk.exchange.trouble("POST /portfolio/order_groups/create", {
      kind: "answer lost",
    })
    await desk.arm(WAIT)
    await desk.until(() => {
      expect(trader.state?.run?.id).not.toBe(before)
    })
    await desk.pass(1_000)
    expect(trader.state?.run).toMatchObject({ endedTs: null, stopReason: null })
    expect(desk.exchange.floor.resting()).toHaveLength(1)
  })
})

describe("a run that ends over something the bot could not know", () => {
  it("stays switched on and starts the next run by itself, and says both", async () => {
    const histories: BotHistory[] = []
    const { desk, trader, first } = await withWrongList({
      saveHistory: (history) => {
        histories.push(history)
        return Promise.resolve()
      },
    })
    await untilEnded(desk, trader)
    expect(trader.state?.run).toMatchObject({
      id: first,
      stopReason: "position_mismatch",
    })
    // The owner did not stop it, so it is not switched off.
    await desk.run(1_000)
    expect(await enabled(desk)).toBe(true)
    const waiting = await desk.status()
    expect(waiting).toMatchObject({
      state: "starting",
      stopReason: "position_mismatch",
    })
    expect(waiting?.note).toContain("goes on by itself")

    // A new place to trade shows the contract. The books were right, so they stay as they are.
    await desk.run(20_000)
    const run = trader.state?.run
    expect(run).toMatchObject({ endedTs: null, stopReason: null })
    expect(run?.id).not.toBe(first)
    expect(desk.gateways).toHaveLength(2)
    expect(trader.state?.account.positions[TICKER]?.qty).toBe(CONTRACT)
    desk.quote(TICKER, 48, 50)
    await desk.run(1_000)
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
      problem: null,
    })
    expect(await enabled(desk)).toBe(true)

    // The end and the new start are in the signal log and in the history.
    const lines = (await desk.signals()).map(({ line }) => line)
    expect(lines.filter(({ kind }) => kind === "stop")).toMatchObject([
      { runId: first, reason: "position_mismatch" },
    ])
    expect(lines.filter(({ kind }) => kind === "run")).toMatchObject([
      { runId: first },
      { runId: run?.id },
    ])
    const rows = histories.map((history) => history.run)
    expect(rows).toContainEqual(
      expect.objectContaining({ id: first, stopReason: "position_mismatch" })
    )
    expect(rows).toContainEqual(
      expect.objectContaining({ id: run?.id, endedTs: null })
    )
  })

  it("obeys the owner's stop while it waits, and puts the books right at the next start", async () => {
    const { desk, trader, first } = await withWrongList({
      timing: { comebackMs: 20_000 },
    })
    await untilEnded(desk, trader)
    await stopBot(desk.store, OWNER, desk.now)
    await desk.run(90_000)
    expect(trader.state?.run).toMatchObject({
      id: first,
      stopReason: "position_mismatch",
    })
    expect(desk.gateways).toHaveLength(1)
    const stopped = await desk.status()
    expect(stopped).toMatchObject({
      state: "halted",
      stopReason: "position_mismatch",
    })
    expect(stopped?.note).toContain("The bot is switched off.")

    await desk.arm(ruleWith())
    await desk.run(10_000)
    expect(trader.state?.run?.id).not.toBe(first)
    expect(trader.state?.run).toMatchObject({ endedTs: null })
    expect(desk.gateways).toHaveLength(2)
  })

  it("does not go on once the permission to trade has run out, and says so", async () => {
    const { desk, trader, first } = await withWrongList({
      timing: { comebackMs: 20_000 },
    })
    await untilEnded(desk, trader)
    await desk.control({ armedUntil: desk.now + 5_000 })
    await desk.run(90_000)
    expect(trader.state?.run).toMatchObject({
      id: first,
      stopReason: "position_mismatch",
    })
    expect(desk.gateways).toHaveLength(1)
    const status = await desk.status()
    expect(status).toMatchObject({
      state: "halted",
      stopReason: "position_mismatch",
    })
    expect(status?.note).toContain(
      "The permission to trade has run out. Start the bot again."
    )
    // The owner's own setting ended it, so nothing was switched off.
    expect(await enabled(desk)).toBe(true)
  })

  it("waits longer after each try that fails, and never gives up", async () => {
    const line = { isDown: false }
    let tries = 0
    const desk = bench()
    const venues: Venue[] = []
    const open = paperOpener()
    const trader = desk.trader("a", {
      timing: { comebackMs: 5_000, comebackMaxMs: 20_000 },
      open(...args) {
        if (line.isDown) {
          tries += 1
          throw new Error("The exchange does not answer.")
        }
        const venue = open(...args)
        venues.push(venue)
        return venue
      },
    })
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(ruleWith())
    await desk.run(40_000)
    const gateway = venues[0]?.gateway
    if (!gateway) throw new Error("No gateway was opened.")
    gateway.positions = () => Promise.resolve<Position[]>([])
    const first = trader.state?.run?.id
    await untilEnded(desk, trader)
    line.isDown = true

    // After 5 seconds, then 10 more, then 20 more, and from there every 20.
    await desk.run(4_000)
    expect(tries).toBe(0)
    await desk.run(2_000)
    expect(tries).toBe(1)
    await desk.run(10_000)
    expect(tries).toBe(2)
    await desk.run(20_000)
    expect(tries).toBe(3)
    await desk.run(20_000)
    expect(tries).toBe(4)
    await desk.run(200_000)
    expect(tries).toBe(14)
    const status = await desk.status()
    expect(status?.state).toBe("starting")
    expect(status?.note).toContain("The exchange does not answer.")
    expect(await enabled(desk)).toBe(true)

    line.isDown = false
    await desk.run(25_000)
    expect(trader.state?.run?.id).not.toBe(first)
    expect(trader.state?.run).toMatchObject({ endedTs: null })
  })

  it("counts on when the next run ends again at once, so that a fault that stays costs few tries", async () => {
    const desk = bench()
    let opened = 0
    const open = paperOpener()
    const trader = desk.trader("a", {
      timing: { comebackMs: 5_000, comebackMaxMs: 40_000 },
      open(...args) {
        const venue = open(...args)
        opened += 1
        // On every place to trade, trading cannot be taken up again once a run starts there.
        const resume = venue.gateway.resume.bind(venue.gateway)
        venue.gateway.resume = async () => {
          await resume()
          throw new Error("Kalshi stopped the order group.")
        }
        return venue
      },
    })
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(ruleWith())
    await desk.run(300_000)
    // Waits of 5, 10, 20 and 40 seconds, and 40 from there: not one start every 5 seconds.
    expect(opened).toBeGreaterThan(6)
    expect(opened).toBeLessThan(14)
    expect(trader.state?.run?.stopReason).toBe("too_many_errors")
    expect(await enabled(desk)).toBe(true)
  })
})

describe("a bot on its way back", () => {
  it("goes on in the next process when this one ends", async () => {
    // The first process would wait a minute before it reads the exchange again. It ends before that.
    const { desk, trader, first } = await withWrongList({
      timing: { comebackMs: 60_000 },
    })
    await untilEnded(desk, trader)
    await desk.run(1_000)
    desk.kill(trader)
    const next = desk.trader("b")
    desk.list(market())
    await desk.run(120_000)
    expect(next.isHolding).toBe(true)
    // A process that starts has read everything again, so it does not wait.
    expect(next.state?.run).toMatchObject({ endedTs: null })
    expect(next.state?.run?.id).not.toBe(first)
    expect(next.state?.account.positions[TICKER]?.qty).toBe(CONTRACT)
    expect(await enabled(desk)).toBe(true)
  })

  it("reads a mark that is damaged as a new one", async () => {
    const { desk, trader } = await withWrongList()
    await untilEnded(desk, trader)
    const saved = trader.state
    if (!saved?.run) throw new Error("There is no run.")
    const damaged = { ...saved.run, comeback: { tries: "many" } }
    const { books } = booksOf({ ...saved, run: damaged })
    expect(books.run?.comeback).toEqual({ tries: 0, nextTs: 0 })
    expect(booksOf(saved).books.run?.comeback).toEqual(saved.run.comeback)
  })

  it("sells what it holds when its owner stops it and asked for that, although no try got through", async () => {
    const desk = bench()
    const line = { isDown: false }
    const halts: ((why: string) => void)[] = []
    const sent: OrderRequest[] = []
    const open = paperOpener()
    const trader = desk.trader("a", {
      open(...args) {
        if (line.isDown) throw new Error("The exchange does not answer.")
        const venue = open(...args)
        const { gateway } = venue
        const onHalt = gateway.onHalt.bind(gateway)
        gateway.onHalt = (listener) => {
          halts.push(listener)
          return onHalt(listener)
        }
        const place = gateway.place.bind(gateway)
        gateway.place = (request) => {
          sent.push(request)
          return place(request)
        }
        return venue
      },
    })
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(ruleWith())
    await desk.control({ flattenOnStop: true })
    await desk.run(8_000)
    expect(trader.state?.account.positions[TICKER]?.qty).toBe(CONTRACT)
    // The exchange stops the bot's orders, and cannot be reached from then on.
    line.isDown = true
    for (const halt of halts) halt("Kalshi stopped the order group.")
    await untilEnded(desk, trader)
    expect(trader.state?.run?.stopReason).toBe("too_many_errors")
    await desk.run(20_000)
    expect((await desk.status())?.state).toBe("starting")
    // The owner stops the bot. From here on it is no longer on its way back: it gets out, as the owner asked.
    await stopBot(desk.store, OWNER, desk.now)
    line.isDown = false
    for (let passed = 0; passed < 60_000; passed += 1_000) {
      desk.quote(TICKER, 48, 50)
      await desk.run(1_000)
    }
    expect(sent).toHaveLength(2)
    expect(sent.at(-1)).toMatchObject({ ticker: TICKER, reduceOnly: true })
    expect((await desk.status())?.positions).toEqual([])
    expect(trader.state?.run?.stopReason).toBe("too_many_errors")
  })
})

describe("what the exchange holds", () => {
  it("is taken as the truth where the books differ, and the bot goes on", async () => {
    const desk = await setUp("real")
    desk.show(A, 45, 47)
    const trader = desk.trader("a")
    await desk.arm(TAKE)
    // It buys what is on offer.
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(OFFERED)
    })
    const first = trader.state?.run?.id
    // One more contract is bought by hand on the same account, from an offer that the bot has not seen. The bot has no order for it.
    desk.exchange.floor.setBook(A, {
      bid: [[4_500, OFFERED]],
      ask: [[4_800, CONTRACT]],
    })
    desk.exchange.floor.place({
      clientId: "",
      ticker: A,
      book: "bid",
      price: 4_800,
      qty: CONTRACT,
      tif: "ioc",
      postOnly: false,
      reduceOnly: false,
      expiresTs: null,
      groupId: null,
    })
    expect(desk.held(A)).toBe(OFFERED + CONTRACT)
    // The rest of the bot's own order runs out. From then on the market can be compared.
    desk.clock.jump(5_000)
    await desk.until(() => {
      expect(trader.state?.run?.id).not.toBe(first)
      expect(trader.state?.run).toMatchObject({ endedTs: null })
      expect(positionOf(trader, A)).toBe(OFFERED + CONTRACT)
    })
    expect(desk.held(A)).toBe(OFFERED + CONTRACT)
    const { control } = await readBotControl(desk.store, desk.owner)
    expect(control.enabled).toBe(true)
    const stops = (await desk.signals()).filter(({ kind }) => kind === "stop")
    expect(stops).toMatchObject([{ runId: first, reason: "position_mismatch" }])
    // The contract costs the books what it cost at the exchange, and no profit was booked for it.
    const { cost } = desk.exchange.floor
      .account(0)
      .positions.find(({ ticker }) => ticker === A) ?? { cost: -1 }
    expect(trader.state?.account.positions[A]).toMatchObject({
      cost,
      realized: 0,
    })
    // It holds: the next comparisons find nothing.
    desk.clock.jump(5_000)
    await desk.pass(1_000)
    expect(trader.state?.run).toMatchObject({ endedTs: null })
    expect(positionOf(trader, A)).toBe(desk.held(A))
  })

  it("is read again after Kalshi stopped the order group, and the bot goes on", async () => {
    const desk = await setUp("real")
    desk.show(A, 45, 47)
    const trader = desk.trader("a")
    await desk.arm(WAIT)
    await desk.until(() => {
      expect(desk.exchange.floor.resting()).toHaveLength(1)
    })
    const first = trader.state?.run?.id
    const group = [...desk.exchange.floor.groups.values()].find(
      ({ tripped }) => !tripped
    )
    if (!group) throw new Error("The bot has no order group.")
    desk.exchange.floor.trip(group.id)
    await desk.until(() => {
      expect(trader.state?.run?.id).not.toBe(first)
      expect(trader.state?.run).toMatchObject({ endedTs: null })
      expect(desk.exchange.floor.resting()).toHaveLength(1)
    })
    const stops = (await desk.signals()).filter(({ kind }) => kind === "stop")
    expect(stops).toMatchObject([{ runId: first, reason: "too_many_errors" }])
    const { control } = await readBotControl(desk.store, desk.owner)
    expect(control.enabled).toBe(true)
  })
})

describe("the books with the exchange's position", () => {
  const fill = (id: string, qty: number, price: number) => ({
    id,
    orderId: id,
    clientId: id,
    ticker: TICKER,
    book: "bid" as const,
    price,
    qty,
    maker: false,
    fee: 1_000,
    ts: 1,
  })

  it("hold its contracts at its cost, and book no profit for the difference", () => {
    const before = recordFill(openAccount(100_000_000), fill("a", 200, 4_000))
    const after = withPosition(before, {
      ticker: TICKER,
      qty: 300,
      cost: 1_270_000,
    })
    expect(after.positions[TICKER]).toMatchObject({
      qty: 300,
      cost: 1_270_000,
      realized: 0,
      fees: 1_000,
    })
    // What the contracts cost more went out of the cash. The profit of the day is what it was.
    expect(after.cash).toBe(before.cash - 470_000)
    expect(after.days).toEqual(before.days)
    expect(after.start).toBe(before.start)
    // A fill that comes later starts from there.
    const more = recordFill(after, fill("b", 100, 5_000))
    expect(more.positions[TICKER]).toMatchObject({ qty: 400, cost: 1_770_000 })
  })

  it("hold nothing where the exchange holds nothing, and the cost comes back", () => {
    const before = recordFill(openAccount(100_000_000), fill("a", 200, 4_000))
    const after = withPosition(before, { ticker: TICKER, qty: 0, cost: 0 })
    expect(after.positions[TICKER]).toMatchObject({ qty: 0, cost: 0 })
    expect(after.cash).toBe(before.cash + 800_000)
    expect(after.days).toEqual(before.days)
  })
})
