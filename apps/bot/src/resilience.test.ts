/** What the bot does when something goes wrong for a moment: it must not end its run over it, and it must come back by itself. */
import type { OrderRequest, Position, Rule, SignalLine } from "@ktrader/core"
import { CONTRACT, DEFAULT_MONEY, DOLLAR } from "@ktrader/core"
import {
  openAccount,
  openPositions,
  recordFill,
} from "@ktrader/core/risk/account"
import { openOrders } from "@ktrader/core/risk/order-machine"
import type { BotHistory } from "@ktrader/db"
import {
  appendSignals,
  armBot,
  assignRule,
  botFolder,
  chainSignal,
  memoryStore,
  NO_SIGNALS,
  readBotControl,
  readBotState,
  stopBot,
} from "@ktrader/db"
import { NOON, windowSpec } from "@ktrader/kalshi/testing/markets"
import { readLogs } from "@ktrader/live/jobs/bot-records-logs"
import { afterEach, describe, expect, it } from "vitest"

import { withPosition } from "./books"
import { booksOf } from "./saved"
import { oldSignalsFolder, putSignalsAside } from "./signal-chain"
import {
  bench,
  LIMITS,
  market,
  NO_TRADE_KEY,
  OPEN,
  OWNER,
  ruleWith,
  TICK_MS,
} from "./testing/bench"
import type { Bench } from "./testing/bench"
import {
  A,
  B,
  first,
  positionOf,
  setUp,
  stopAll,
  TAKE,
  TIMING,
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

  /** A bot with real money that holds contracts on two markets, and whose next lists each leave out the market that `without` names at their place. */
  async function withTrailingLists() {
    const desk = await setUp("real")
    desk.show(A, 45, 47, 100)
    desk.show(B, 45, 47, 100)
    const without: string[] = []
    const events: string[] = []
    const open = desk.openFor("a")
    const trader = desk.trader("a", {
      log: (_level, _message, about) => events.push(about.event),
      open(...args) {
        const venue = open(...args)
        const positions = venue.gateway.positions.bind(venue.gateway)
        venue.gateway.positions = async () => {
          const missing = without.shift()
          const list = await positions()
          return list.filter(({ ticker }) => ticker !== missing)
        }
        return venue
      },
    })
    await desk.arm(TAKE)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(desk.held(A))
      expect(positionOf(trader, B)).toBe(desk.held(B))
      expect(desk.held(A)).toBeGreaterThan(0)
      expect(desk.held(B)).toBeGreaterThan(0)
    })
    await desk.pass(500)
    const held = [desk.held(A), desk.held(B)]
    const books = () => [positionOf(trader, A), positionOf(trader, B)]
    return { desk, trader, without, events, held, books }
  }

  it("judges each market by itself: one list that trails on one and the next on another are no second sighting", async () => {
    const { desk, trader, without, events, held, books } =
      await withTrailingLists()
    without.push(A, B)
    await desk.until(() => {
      expect(without).toEqual([])
    })
    await desk.pass(1_000)
    expect(events).not.toContain("hand_trade")
    expect(trader.state?.byHand).toEqual({})
    expect(books()).toEqual(held)
  })

  it("takes a market that two lists in a row left out", async () => {
    const { desk, trader, without, events, held, books } =
      await withTrailingLists()
    without.push(A, A)
    await desk.until(() => {
      expect(events).toContain("hand_trade")
    })
    expect(events.filter((event) => event === "hand_trade")).toHaveLength(1)
    expect(books()).toEqual([0, held[1]])
    expect(trader.state?.run).toMatchObject({ endedTs: null })
  })

  /** A bot with real money that holds contracts on `A`, and whose lists show what `told` makes of the true ones. */
  async function withChangedLists(
    rule: Rule,
    recheckMs: number,
    told: (list: Position[]) => Position[]
  ) {
    const desk = await setUp("real")
    desk.show(A, 45, 47, 100)
    const events: string[] = []
    const lists = { asked: 0 }
    const open = desk.openFor("a")
    const trader = desk.trader("a", {
      timing: { ...TIMING, recheckMs },
      log: (_level, _message, about) => events.push(about.event),
      open(...args) {
        const venue = open(...args)
        const positions = venue.gateway.positions.bind(venue.gateway)
        venue.gateway.positions = async () => {
          const list = await positions()
          lists.asked += 1
          return told(list)
        }
        return venue
      },
    })
    await desk.arm(rule)
    await desk.until(() => {
      expect(desk.held(A)).toBeGreaterThan(0)
      expect(positionOf(trader, A)).toBe(desk.held(A))
    })
    await desk.pass(500)
    /** Every trader looks until the list has been asked for once more, and takes it in. */
    const nextList = async () => {
      const { asked } = lists
      await desk.until(() => {
        expect(lists.asked).toBeGreaterThan(asked)
      })
      await desk.pass(200)
    }
    return { desk, trader, events, nextList }
  }

  const withoutA = (list: Position[]) => list.filter((one) => one.ticker !== A)

  it("takes no market on two lists that hold different counts there", async () => {
    const counts: number[] = []
    const { desk, trader, events } = await withChangedLists(
      TAKE,
      TIMING?.recheckMs ?? 0,
      (list) => {
        const qty = counts.shift()
        return qty === undefined
          ? list
          : list.map((one) => (one.ticker === A ? { ...one, qty } : one))
      }
    )
    counts.push(0, CONTRACT)
    await desk.until(() => {
      expect(counts).toEqual([])
    })
    await desk.pass(1_000)
    expect(events).not.toContain("hand_trade")
    expect(positionOf(trader, A)).toBe(desk.held(A))
  })

  it("counts a second list only when it was asked for recheckMs after the first", async () => {
    let isMissing = false
    const { desk, trader, events, nextList } = await withChangedLists(
      TAKE,
      60_000,
      (list) => (isMissing ? withoutA(list) : list)
    )
    isMissing = true
    await nextList()
    // A trade on another market brings the next list about a second later.
    desk.show(B, 45, 47, 100)
    await nextList()
    expect(events).not.toContain("hand_trade")
    desk.clock.jump(60_000)
    await nextList()
    expect(events).toContain("hand_trade")
    expect(positionOf(trader, A)).toBe(0)
  })

  it("starts the count again after a trade on the market", async () => {
    let isMissing = false
    const { desk, events, nextList } = await withChangedLists(
      ruleWith({ every: 60, maxEntries: 2 }),
      90_000,
      (list) => (isMissing ? withoutA(list) : list)
    )
    const bought = desk.held(A)
    /** Goes to `ts`, where the prices are still the same. */
    const goTo = (ts: number) => {
      desk.clock.jump(ts - desk.clock.now())
      desk.show(A, 45, 47, 100)
    }
    isMissing = true
    await nextList()
    // The rule buys again at its next turn: the list after that trade is a first one.
    goTo(NOON + 2 * 60_000)
    await desk.until(() => {
      expect(desk.held(A)).toBeGreaterThan(bought)
    })
    await nextList()
    // Before the turn after, the cash is asked for: more than recheckMs after the first list, and less after the second.
    goTo(NOON + 3 * 60_000 - 1_500)
    await nextList()
    expect(events).not.toContain("hand_trade")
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

  const OTHER = ruleWith({ cooldown: 77 })
  it.each<[string, (desk: Bench) => Promise<void>]>([
    ["nothing else", () => Promise.resolve()],
    ["a stop", ({ store, now }) => stopBot(store, OWNER, now)],
    [
      "another strategy",
      ({ store, now }) => assignRule(store, OWNER, now, OTHER),
    ],
    [
      "a stop and another strategy",
      async ({ store, now }) => {
        await stopBot(store, OWNER, now)
        await assignRule(store, OWNER, now, OTHER)
      },
    ],
  ])(
    "is not lost when the bot was down and reads it together with %s",
    async (name, change) => {
      const desk = bench()
      const trader = desk.trader("a")
      desk.list(market())
      desk.quote(TICKER, 48, 50)
      await desk.arm(TAKE)
      await desk.run(8_000)
      const first = trader.state?.run
      expect(first).toMatchObject({ endedTs: null })
      desk.kill(trader)
      await desk.run(10_000)
      await change(desk)
      await desk.run(10_000)
      const armedTs = desk.now
      await armBot(desk.store, OWNER, armedTs, null)
      const next = desk.trader("b")
      // The lease of the process that is gone has to run out first.
      await desk.run(120_000)
      const isOther = name.includes("strategy")
      expect(next.state?.run).toMatchObject({
        rule: isOther ? OTHER : TAKE,
        endedTs: null,
        armedTs,
      })
      expect(next.state?.run?.id === first?.id).toBe(!isOther)
      expect((await desk.status())?.state).toBe("running")
    }
  )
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

describe("the stop of the place to trade that a run ended on", () => {
  /** A bot whose run is about to end, and whose place to trade then stops as `halt` says. */
  const withStop = async (halt: () => Promise<void>) => {
    const made = await withWrongList()
    const [gateway] = made.desk.gateways
    if (!gateway) throw new Error("No gateway was opened.")
    gateway.halt = halt
    await untilEnded(made.desk, made.trader)
    return made
  }

  it("is waited for before the next place to trade is opened", async () => {
    let confirm = (): void => undefined
    const { desk, trader, first } = await withStop(
      () =>
        new Promise<void>((done) => {
          confirm = done
        })
    )
    // The first try is due 5 seconds after the end. A stop that is still under way would stop the next place to trade too.
    await desk.run(60_000)
    expect(desk.gateways).toHaveLength(1)
    expect((await desk.status())?.state).toBe("starting")
    confirm()
    await desk.run(10_000)
    expect(desk.gateways).toHaveLength(2)
    expect(trader.state?.run?.id).not.toBe(first)
    expect(trader.state?.run).toMatchObject({ endedTs: null })
  })

  it("does not hold the bot when it never answers", async () => {
    const { desk, trader, first } = await withStop(
      () => new Promise<void>(() => undefined)
    )
    await desk.run(240_000)
    expect(desk.gateways).toHaveLength(1)
    // Five minutes after the end, which is the longest wait between two tries, the bot goes on without the answer.
    await desk.run(90_000)
    expect(desk.gateways).toHaveLength(2)
    expect(trader.state?.run?.id).not.toBe(first)
    expect(trader.state?.run).toMatchObject({ endedTs: null })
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
  /**
   * A bot on real money that bought what was on offer. Then one more contract was
   * bought by hand on the same account, and the books took what the exchange holds.
   * The run goes on. `odds` are those of YES that the rule sees: with them, the bot's
   * own order has an edge to measure.
   */
  async function withHandTrade(odds: number | null = null) {
    const desk = await setUp("real")
    if (odds !== null) desk.setOdds(A, odds)
    desk.show(A, 45, 47)
    const trader = desk.trader("a")
    await desk.arm(TAKE)
    // It buys what is on offer.
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(OFFERED)
    })
    const first = trader.state?.run?.id ?? ""
    /** What the edge books held of the bot's own order. */
    const measured = trader.state?.edge.open[A]?.[first]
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
    // The rest of the bot's own order runs out. From then on the market can be compared, and the books take what the account holds. The run goes on.
    desk.clock.jump(5_000)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(OFFERED + CONTRACT)
    })
    expect(trader.state?.run).toMatchObject({ id: first, endedTs: null })
    return { desk, trader, first, measured }
  }

  it("is taken as the truth where the books differ, and the bot goes on", async () => {
    const { desk, trader, first } = await withHandTrade()
    expect(desk.held(A)).toBe(OFFERED + CONTRACT)
    const { control } = await readBotControl(desk.store, desk.owner)
    expect(control.enabled).toBe(true)
    // A person who trades on the same account ends no run.
    const stops = (await desk.signals()).filter(({ kind }) => kind === "stop")
    expect(stops).toEqual([])
    expect(trader.state?.run?.id).toBe(first)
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

  it("is measured by the bot's own contracts, and not by the one that was bought by hand", async () => {
    // The rule puts YES at 60%, so the order that bought at 47 cents had an edge to measure.
    const { desk, trader, first, measured } = await withHandTrade(0.6)
    expect(measured).toMatchObject({ qty: OFFERED, mixed: false })
    expect(measured?.expected).toBeGreaterThan(0)
    // The account now holds a contract that no order of the bot bought. The run's own contracts are still its own, at the prices its order paid, so the measure has them and nothing else.
    expect(trader.state?.edge.open[A]?.[first]).toEqual(measured)
    desk.settle(A, "yes")
    await desk.until(() => {
      expect(openPositions(trader.state!.account)).toEqual([])
    })
    expect(Object.keys(trader.state?.edge.tallies ?? {})).toHaveLength(1)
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

describe("a run that the bot starts by itself inside a window", () => {
  it("knows what the last one bought there: a rule that buys once in a window buys no more", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    /** Lets time pass with prices that stay fresh, so that every turn can be decided. */
    const pass = async (ms: number) => {
      for (let passed = 0; passed < ms; passed += 2_000) {
        desk.quote(TICKER, 48, 50)
        await desk.run(2_000)
      }
    }
    desk.quote(TICKER, 48, 50)
    await desk.arm(ruleWith({ every: 60, maxEntries: 1 }))
    await pass(20_000)
    expect(desk.sends).toHaveLength(1)
    const first = trader.state?.run?.id
    const [gateway] = desk.gateways
    if (!gateway) throw new Error("No gateway was opened.")
    gateway.positions = () => Promise.resolve<Position[]>([])

    // The run ends over the list, the next one starts in the same window, and turns go by.
    await pass(240_000)
    expect(trader.state?.run?.id).not.toBe(first)
    expect(trader.state?.run).toMatchObject({ endedTs: null })
    expect(desk.sends).toHaveLength(1)
  })
})

describe("a stop at the exchange that the books know nothing of", () => {
  it("ends the run that was under way, and the next run lifts it", async () => {
    const desk = await setUp("real")
    desk.show(A, 45, 47)
    const old = desk.trader("a")
    await desk.arm(WAIT)
    await desk.until(() => {
      expect(desk.exchange.floor.resting()).toHaveLength(1)
    })
    const first = old.state?.run?.id
    // The process dies, and the exchange shows a stop. That is what is left when a process ends between the start of a run and the lifting of the stop before it.
    desk.kill(old)
    for (const { id } of desk.exchange.floor.groups.values())
      desk.exchange.floor.trip(id)
    expect(desk.exchange.floor.resting()).toEqual([])

    const next = desk.trader("b")
    await desk.until(() => {
      expect(next.state?.run?.id).not.toBe(first)
      expect(next.state?.run).toMatchObject({ endedTs: null })
      expect(desk.exchange.floor.resting()).toHaveLength(1)
    })
    const stops = (await desk.signals()).filter(({ kind }) => kind === "stop")
    expect(stops).toMatchObject([{ runId: first, reason: "too_many_errors" }])
    const { control } = await readBotControl(desk.store, desk.owner)
    expect(control.enabled).toBe(true)
  })
})

describe("an order whose answer never came", () => {
  /** The fee of one contract at 50 cents. */
  const FEE = 17_500
  /**
   * A paper bot whose first order gets no answer, so that its run ends over it. Each place to
   * trade that it opens afterwards starts as `starts` says, by its number: 2 is the first one
   * after the end. The others start as they are.
   */
  async function withLostOrder(
    starts: Record<number, Venue["gateway"]["start"]>
  ) {
    const desk = bench()
    const open = paperOpener()
    const asked: OrderRequest[] = []
    let opened = 0
    const trader = desk.trader("a", {
      open(...args) {
        const venue = open(...args)
        opened += 1
        const { gateway } = venue
        const place = gateway.place.bind(gateway)
        gateway.place = (request) => {
          asked.push(request)
          return opened === 1 ? new Promise(() => undefined) : place(request)
        }
        const begin = gateway.start.bind(gateway)
        const start = starts[opened]
        if (start)
          gateway.start = async (unsettled) => {
            const answers = await start(unsettled)
            await begin([])
            return answers
          }
        return venue
      },
    })
    const spec = market()
    desk.list(spec)
    desk.quote(TICKER, 48, 50)
    await desk.arm(ruleWith())
    await desk.run(8_000)
    expect(asked).toHaveLength(1)
    const first = trader.state?.run?.id
    await untilEnded(desk, trader)
    expect(trader.state?.run).toMatchObject({ stopReason: "unknown_order" })
    return { desk, trader, spec, asked, first }
  }
  const orderLines = async (desk: Bench) =>
    (await desk.signals()).flatMap(({ line }) =>
      line.kind === "order" ? [line] : []
    )

  it("is said in the live log with its reason when the order could not even be sent", async () => {
    const desk = bench()
    const open = paperOpener()
    const said: string[] = []
    const trader = desk.trader("a", {
      open(...args) {
        const venue = open(...args)
        venue.gateway.place = () =>
          Promise.reject(new Error("The key could not sign"))
        return venue
      },
      log: (_level, text, fields) => {
        if (fields.event === "order_not_sent") said.push(text)
      },
    })
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(ruleWith())
    await desk.run(8_000)
    expect(said).toEqual([
      "An order on TEST-1 could not be sent. The key could not sign. The exchange is asked whether it arrived.",
    ])
    // Whether it left is not known, so the order stays in the books until the exchange has answered.
    expect(openOrders(trader.state?.ledger ?? {})).toMatchObject([
      { ticker: TICKER, status: "unknown" },
    ])
  })

  it("is not given up before the exchange has been read, so a fill of the meantime still reaches the books", async () => {
    const { desk, trader, spec, asked, first } = await withLostOrder({
      // The first try cannot reach the exchange at all.
      2: () => Promise.reject(new Error("The exchange does not answer.")),
      // The second one can, and the exchange says that the order filled in the meantime.
      3: (unsettled = []) =>
        Promise.resolve(
          unsettled.map((order) => ({
            ...order,
            status: "filled" as const,
            filledQty: order.qty,
            avgPrice: order.price,
            fees: FEE,
          }))
        ),
    })
    const { cash } = trader.state!.account
    // The market has paid out by then, so the exchange holds nothing there that could show the trade.
    desk.list({ ...spec, status: "determined", result: "yes" })
    await desk.run(30_000)

    expect(await orderLines(desk)).toMatchObject([
      { clientId: asked[0]?.clientId, status: "filled", filledQty: CONTRACT },
    ])
    // A dollar for the contract that cost 50 cents and a fee.
    expect(trader.state?.account.cash).toBe(cash + 500_000 - FEE)
    expect(await desk.status()).toMatchObject({
      openOrders: [],
      positions: [],
      pnlTotal: 500_000 - FEE,
    })
    expect(trader.state?.run?.id).not.toBe(first)
    expect(trader.state?.run).toMatchObject({ endedTs: null })
  })

  it("stays open for as long as no start gets through, and the status says why", async () => {
    const down = () =>
      Promise.reject(new Error("The exchange does not answer."))
    const { desk, trader, asked, first } = await withLostOrder(
      Object.fromEntries([2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => [n, down]))
    )
    await desk.run(600_000)
    expect(await orderLines(desk)).toEqual([])
    expect(openOrders(trader.state?.ledger ?? {})).toMatchObject([
      { clientId: asked[0]?.clientId, status: "unknown" },
    ])
    expect(trader.state?.run).toMatchObject({
      id: first,
      stopReason: "unknown_order",
    })
    const status = await desk.status()
    expect(status?.state).toBe("starting")
    expect(status?.note).toContain("goes on by itself")
    expect(status?.note).toContain("The exchange does not answer.")
    expect(await enabled(desk)).toBe(true)
  })

  it("stays open when a start that got through says nothing about it, and ends with the exchange's answer", async () => {
    const { desk, trader, asked, first } = await withLostOrder({
      // The exchange can be read, and the start says nothing about the order.
      2: () => Promise.resolve([]),
      // The next one says that the order ran out with nothing traded.
      3: (unsettled = []) =>
        Promise.resolve(
          unsettled.map((order) => ({
            ...order,
            status: "canceled" as const,
            error: "It ran out.",
          }))
        ),
    })
    // The first try comes 5 seconds after the end. Silence is no answer, so the bot ends nothing by itself.
    await desk.run(8_000)
    expect(await orderLines(desk)).toEqual([])
    expect(openOrders(trader.state?.ledger ?? {})).toMatchObject([
      { clientId: asked[0]?.clientId, status: "unknown" },
    ])
    expect(trader.state?.run).toMatchObject({
      id: first,
      stopReason: "unknown_order",
    })
    const waiting = await desk.status()
    expect(waiting?.state).toBe("starting")
    expect(waiting?.note).toContain(
      "The exchange has not said yet what became of an order on TEST-1."
    )
    // The second try gets the answer, and the next run starts.
    await desk.run(30_000)
    expect(await orderLines(desk)).toMatchObject([
      { clientId: asked[0]?.clientId, status: "canceled", filledQty: 0 },
    ])
    expect(trader.state?.run?.id).not.toBe(first)
    expect(trader.state?.run).toMatchObject({ endedTs: null })
  })

  it("gets its answer from the exchange when the owner asks for a new paper account meanwhile", async () => {
    // Every place to trade starts as it is: on paper a start says that the order ended with the place that had it.
    const { desk, trader, asked, first } = await withLostOrder({})
    const money = {
      ...DEFAULT_MONEY,
      bankroll: 5_000 * DOLLAR,
      openedTs: desk.now,
    }
    await desk.control({ money })
    await desk.run(30_000)
    // Nobody cleared the order. The bot read the exchange again, and the new account opened after that.
    const lost = (await orderLines(desk)).filter(
      ({ clientId }) => clientId === asked[0]?.clientId
    )
    expect(lost).toMatchObject([{ status: "canceled", filledQty: 0 }])
    expect(trader.state?.paperOpenedTs).toBe(money.openedTs)
    expect(trader.state?.account.cash).toBe(5_000 * DOLLAR)
    expect(trader.state?.run?.id).not.toBe(first)
    expect(trader.state?.run).toMatchObject({ endedTs: null })
  })
})

describe("commands that this version of the bot cannot read", () => {
  const FILE = `${botFolder(OWNER)}control.json`
  /** A paper bot that has bought once and whose run is under way. */
  const withRun = async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(ruleWith())
    await desk.run(40_000)
    expect(desk.sends).toHaveLength(1)
    return { desk, trader, first: trader.state?.run?.id }
  }
  /** Saves the commands with a field that this code does not know, as a web app that is newer than the bot does. */
  const saveNewer = async (
    desk: Bench,
    enabled = true,
    flattenOnStop = false
  ): Promise<string> => {
    const { control, problem } = await readBotControl(desk.store, OWNER)
    expect(problem).toBeNull()
    const known = { ...control, enabled, flattenOnStop }
    await desk.store.write(
      FILE,
      JSON.stringify({ ...known, somethingNew: true })
    )
    expect((await readBotControl(desk.store, OWNER)).problem).toBe("damaged")
    return JSON.stringify(known)
  }

  it("are left aside for the last ones it could read, and the status says so", async () => {
    const { desk, trader, first } = await withRun()
    await saveNewer(desk)
    await desk.run(60_000)
    expect(trader.state?.run).toMatchObject({ id: first, endedTs: null })
    const status = await desk.status()
    expect(status).toMatchObject({ state: "running", stopReason: null })
    expect(status?.problem).toBe(
      "The commands were saved in a form that this version of the bot cannot read. Update the bot's program. Until then it goes by the last commands it could read, and it still obeys a stop."
    )
  })

  it("still stop the bot when they say so", async () => {
    const { desk, trader, first } = await withRun()
    await saveNewer(desk, false)
    await desk.run(60_000)
    expect(trader.state?.run).toMatchObject({
      id: first,
      stopReason: "stopped_by_owner",
    })
    expect((await desk.status())?.state).toBe("off")
  })

  it.each([
    ["have a field that it does not know", (known: string) => known],
    ["are cut off", (known: string) => known.slice(0, -1)],
  ])("end the run at a stop when they %s", async (_what, damage) => {
    const { desk, trader, first } = await withRun()
    await saveNewer(desk)
    const newer = await desk.store.read(FILE)
    await desk.store.write(FILE, damage(new TextDecoder().decode(newer?.body)))
    await desk.run(20_000)
    expect(trader.state?.run).toMatchObject({ id: first, endedTs: null })
    await stopBot(desk.store, OWNER, desk.now)
    await desk.run(60_000)
    expect(trader.state?.run).toMatchObject({
      id: first,
      stopReason: "stopped_by_owner",
    })
    expect(openPositions(trader.state?.account ?? openAccount(0))).toHaveLength(
      1
    )
    expect((await desk.status())?.state).toBe("off")
  })

  it.each([
    ["sell what is held", "in the process that runs", true, false],
    ["sell what is held", "in a process that starts", true, true],
    ["keep what is held", "in the process that runs", false, false],
    ["keep what is held", "in a process that starts", false, true],
  ])(
    "%s when they stop the bot and say so, %s",
    async (_what, _where, sells, isNext) => {
      const { desk, trader, first } = await withRun()
      await saveNewer(desk, false, sells)
      if (isNext) desk.kill(trader)
      const last = isNext ? desk.trader("b") : trader
      desk.list(market())
      for (let i = 0; i < 10; i++) {
        desk.quote(TICKER, 48, 50)
        await desk.run(10_000)
      }
      expect(last.state?.run).toMatchObject({
        id: first,
        stopReason: "stopped_by_owner",
      })
      expect(desk.sends.map(({ reduceOnly }) => reduceOnly)).toEqual(
        sells ? [false, true] : [false]
      )
      const held = openPositions(last.state?.account ?? openAccount(0))
      expect(held).toHaveLength(sells ? 0 : 1)
    }
  )

  it("decide nothing in a process that starts, until they can be read", async () => {
    const { desk, trader, first } = await withRun()
    const known = await saveNewer(desk)
    desk.kill(trader)
    const next = desk.trader("b")
    await desk.run(120_000)
    // Whether the owner still wants the run is not known, so it is neither ended nor traded.
    const waiting = await readBotState(desk.store, OWNER)
    expect(waiting.saved?.run).toMatchObject({ id: first, endedTs: null })
    // The commands can be read again, as after an update of the bot.
    await desk.store.write(FILE, known)
    await desk.run(120_000)
    expect(next.isHolding).toBe(true)
    expect(next.state?.run).toMatchObject({ id: first, endedTs: null })
    expect((await desk.status())?.state).toBe("running")
  })
})

describe("a clock that is set back", () => {
  const HOUR = 3_600_000
  /** A paper bot that has bought once and whose run is under way. Its clock runs an hour ahead, so the owner's start is two hours old for it. */
  const withRun = async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(ruleWith(), {
      armedTs: desk.now - 2 * HOUR,
      armedUntil: desk.now + 2 * HOUR,
    })
    await desk.run(40_000)
    expect(desk.sends).toHaveLength(1)
    return { desk, trader, first: trader.state?.run?.id }
  }

  it("keeps the bot's sign of life and its ear for commands", async () => {
    const { desk, trader, first } = await withRun()
    desk.setBack(HOUR)
    await desk.run(120_000)
    // The status and the lease in the store carry the time of the clock as it is now.
    const status = await desk.status()
    expect(status?.state).toBe("running")
    expect(status?.heartbeatTs).toBeLessThanOrEqual(desk.now)
    expect(status?.heartbeatTs).toBeGreaterThan(desk.now - 35_000)
    const { saved } = await readBotState(desk.store, OWNER)
    expect(saved?.lease.leaseUntil).toBeLessThanOrEqual(desk.now + 90_000)
    expect(saved?.lease.leaseUntil).toBeGreaterThan(desk.now)
    // A stop is heard within seconds, not when the old time comes round again.
    await stopBot(desk.store, OWNER, desk.now)
    await desk.run(20_000)
    expect(trader.state?.run).toMatchObject({
      id: first,
      stopReason: "stopped_by_owner",
    })
    expect((await desk.status())?.state).toBe("off")
  })

  it("does not make the next process wait for a lease that nobody renews", async () => {
    const { desk, trader, first } = await withRun()
    // The process ends. Its lease was written by a clock that ran an hour ahead.
    desk.kill(trader)
    desk.setBack(HOUR)
    const next = desk.trader("b")
    await desk.run(60_000)
    // For one lease time the lease could still be renewed, so it is left alone.
    expect(next.isHolding).toBe(false)
    await desk.run(60_000)
    expect(next.isHolding).toBe(true)
    expect(next.state?.run).toMatchObject({ id: first, endedTs: null })
    expect((await desk.status())?.state).toBe("running")
  })

  it("still waits for a lease that another process keeps renewing", async () => {
    const { desk, trader } = await withRun()
    const next = desk.trader("b")
    await desk.run(600_000)
    expect(trader.isHolding).toBe(true)
    expect(next.isHolding).toBe(false)
  })

  it("does not keep the bot from buying in every minute, on markets that open later too", async () => {
    const desk = bench(OPEN + 60_000)
    const trader = desk.trader("a")
    const turns = ruleWith({
      every: 60,
      maxEntries: 13,
      filters: { secondsLeft: { min: 120, max: 840 } },
    })
    /** Five minutes with a new price every 15 seconds. Returns how many orders left in them. */
    const trade = async (ticker: string): Promise<number> => {
      const before = desk.sends.length
      for (let passed = 0; passed < 300; passed += 15) {
        desk.quote(ticker, 48, 50)
        await desk.run(15_000)
      }
      return desk.sends.length - before
    }
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    // The page and the bot run on one computer, so the start is dated in the future once the clock was set back.
    await desk.arm(turns, { limits: { ...LIMITS, maxOrdersPerMinute: 3 } })
    await desk.run(500)
    expect(await trade(TICKER)).toBe(5)
    const first = trader.state?.run?.id
    desk.setBack(8 * 60_000)
    const closeTs = desk.now + 14 * 60_000
    const next = { ticker: "TEST-2", openTs: closeTs - 900_000, closeTs }
    desk.list(market(next))
    expect(await trade(next.ticker)).toBe(5)
    // Every order was filled, and it is still the same run.
    const orders = Object.values(trader.state?.ledger ?? {}).map(
      ({ order }) => order.status
    )
    expect(orders).toEqual(Array<string>(10).fill("filled"))
    expect(trader.state?.run).toMatchObject({ id: first, endedTs: null })
  })

  it("leaves no pause from the old time behind on the market that the bot trades", async () => {
    const desk = bench(OPEN + 5 * 60_000)
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(
      ruleWith({
        every: 60,
        maxEntries: 13,
        filters: { secondsLeft: { min: 120, max: 840 } },
      })
    )
    await desk.run(4_000)
    desk.setBack(3 * 60_000)
    for (let second = 0; second < 180; second++) {
      desk.quote(TICKER, 48, 50)
      await desk.run(1_000)
    }
    const minutes = Object.values(trader.state?.ledger ?? {}).map(({ order }) =>
      Math.floor((order.createdTs - OPEN) / 60_000)
    )
    // The minute that was under way, the second, is the one that it had bought in.
    expect(minutes).toEqual([5, 3, 4, 5])
    expect(openPositions(trader.state!.account)[0]?.qty).toBe(4 * CONTRACT)
  })

  it.each([3_000, 5_000])(
    "does not buy a minute twice when it goes back by %i ms, over the start of the minute that was just bought",
    async (backMs) => {
      const desk = bench(OPEN + 5 * 60_000 - 10_000)
      const trader = desk.trader("a")
      desk.list(market())
      desk.quote(TICKER, 48, 50)
      await desk.arm(
        ruleWith({
          every: 60,
          maxEntries: 13,
          filters: { secondsLeft: { min: 120, max: 840 } },
        })
      )
      const run = async (seconds: number): Promise<void> => {
        for (let second = 0; second < seconds; second++) {
          desk.quote(TICKER, 48, 50)
          await desk.run(1_000)
        }
      }
      await run(12)
      expect(desk.sends).toHaveLength(1)
      desk.setBack(backMs)
      await run(130)
      const minutes = Object.values(trader.state?.ledger ?? {}).map(
        ({ order }) => Math.floor((order.createdTs - OPEN) / 60_000)
      )
      expect(minutes).toEqual([5, 6, 7])
      expect(openPositions(trader.state!.account)[0]?.qty).toBe(3 * CONTRACT)
    }
  )

  it.each([
    ["in the process that saw it", false],
    ["in the next process", true],
  ])("takes a start that comes after it, %s", async (_where, isNext) => {
    const { desk, trader, first } = await withRun()
    await stopBot(desk.store, OWNER, desk.now)
    await desk.run(20_000)
    expect(trader.state?.run?.stopReason).toBe("stopped_by_owner")
    if (isNext) desk.kill(trader)
    desk.setBack(HOUR)
    const last = isNext ? desk.trader("b") : trader
    if (isNext) await desk.run(120_000)
    await armBot(desk.store, OWNER, desk.now, null)
    await desk.run(20_000)
    expect(last.state?.run).toMatchObject({ endedTs: null })
    expect(last.state?.run?.id).not.toBe(first)
  })

  it("does not make an old start look like a new one after the bot ended its run", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    const first = trader.state?.run?.id
    // Set back between the start and the end, so the end is dated before the start.
    desk.setBack(40_000)
    desk.quote(TICKER, 20, 22)
    await desk.control({ limits: { ...LIMITS, maxTotalLoss: 10_000 } })
    await desk.run(10_000)
    expect(trader.state?.run).toMatchObject({
      id: first,
      stopReason: "total_loss",
    })
    // As if the bot could not have written down that it is off.
    await desk.control({ enabled: true, limits: LIMITS })
    await desk.run(120_000)
    expect(trader.state?.run?.id).toBe(first)
    expect((await desk.status())?.state).toBe("halted")
  })
})

describe("a signal log that is put aside", () => {
  const LOG = `${botFolder(OWNER)}signals/`
  const text = (body: Uint8Array | undefined): string =>
    new TextDecoder().decode(body)

  /**
   * A bot whose signal log lost its last line behind its back, so that the next
   * line does not follow. The store holds every write into a folder of old logs
   * back until `release` is called.
   */
  const withChangedLog = async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(ruleWith())
    await desk.run(40_000)
    expect(desk.sends).toHaveLength(1)
    const { documents } = await desk.store.list(LOG, null)
    const name = documents[0]?.name ?? ""
    const found = await desk.store.read(name)
    if (!found) throw new Error("There is no signal log.")
    const lines = text(found.body).trimEnd().split("\n")
    await desk.store.write(name, `${lines.slice(0, -1).join("\n")}\n`)

    let release = (): void => undefined
    const gate = new Promise<void>((done) => {
      release = done
    })
    const isOld = (name: string): boolean => /\/signals-\d+\//.test(name)
    const write = desk.store.write.bind(desk.store)
    const swap = desk.store.compareAndSwap.bind(desk.store)
    desk.store.write = async (name, body) => {
      if (isOld(name)) await gate
      return write(name, body)
    }
    desk.store.compareAndSwap = async (name, body, expected) => {
      if (isOld(name)) await gate
      return swap(name, body, expected)
    }
    /** Lets `ms` pass. False when the looks did not come to an end, because one of them waits for the store. */
    const passes = async (ms: number): Promise<boolean> => {
      const looks = { areDone: false }
      const running = desk.run(ms).then(() => {
        looks.areDone = true
      })
      // Turns of the event loop, not time, and far more of them than the looks need.
      const most = 1_000 + 2_000 * (ms / 500)
      for (let turn = 0; turn < most && !looks.areDone; turn += 1)
        await new Promise((done) => setImmediate(done))
      if (looks.areDone) return true
      release()
      await running
      return false
    }
    return { desk, trader, release, passes, first: trader.state?.run?.id }
  }

  it("does not hold up the looks while its files are copied", async () => {
    const { desk, trader, release, passes, first } = await withChangedLog()
    // A minute after the signal the bot adds the price of that moment, and the line does not follow what is there.
    desk.quote(TICKER, 49, 51)
    expect(await passes(120_000)).toBe(true)
    // The copy still waits for the store. The bot has looked all the while.
    expect(trader.state?.signalBreak).not.toBeNull()
    expect(trader.state?.run).toMatchObject({
      id: first,
      stopReason: "too_many_errors",
    })
    const status = await desk.status()
    expect(status?.state).toBe("starting")
    expect(desk.now - (status?.heartbeatTs ?? 0)).toBeLessThan(35_000)
    expect(status?.note).toContain(
      "Before that it puts the old signal log aside, which can take some minutes."
    )
    const { saved } = await readBotState(desk.store, OWNER)
    expect(saved?.lease.leaseUntil).toBeGreaterThan(desk.now)

    // The store lets the copy through. The new log begins, and the next run starts by itself.
    release()
    desk.list(market(), market({ ticker: "TEST-2" }))
    await desk.run(30_000)
    expect(trader.state?.signalBreak).toBeNull()
    expect(trader.state?.run).toMatchObject({ endedTs: null })
    expect(trader.state?.run?.id).not.toBe(first)
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })
  })

  it("hears a stop of the owner while its files are copied", async () => {
    const { desk, trader, passes } = await withChangedLog()
    desk.quote(TICKER, 49, 51)
    expect(await passes(60_000)).toBe(true)
    expect(trader.state?.signalBreak).not.toBeNull()
    await stopBot(desk.store, OWNER, desk.now)
    expect(await passes(20_000)).toBe(true)
    // The bot had ended the run itself, so the status keeps that reason and says why nothing follows.
    const stopped = await desk.status()
    expect(stopped).toMatchObject({
      state: "halted",
      stopReason: "too_many_errors",
    })
    expect(stopped?.note).toContain("The bot is switched off.")
  })

  /** A store with three files of a log, and the name of each. */
  const withFiles = async () => {
    const store = memoryStore()
    const names = ["a.jsonl", "b.jsonl", "c.jsonl"]
    for (const name of names) await store.write(LOG + name, `old ${name}`)
    const namesIn = async (folder: string): Promise<string[]> =>
      (await store.list(folder, null)).documents.map(({ name }) =>
        name.slice(folder.length)
      )
    return { store, names, namesIn, old: oldSignalsFolder(OWNER, 7) }
  }

  it("moves one file after the other, and stops at the next one when the lease is gone", async () => {
    const { store, names, namesIn, old } = await withFiles()
    let asked = 0
    // The lease is lost once the first file has gone.
    const isDone = await putSignalsAside(store, OWNER, 7, () => {
      asked += 1
      return asked <= 2
    })
    expect(isDone).toBe(false)
    expect(await namesIn(old)).toEqual(["a.jsonl"])
    expect(await namesIn(LOG)).toEqual(["b.jsonl", "c.jsonl"])
    // The next try goes on where this one stopped.
    expect(await putSignalsAside(store, OWNER, 7)).toBe(true)
    expect(await namesIn(old)).toEqual(names)
    expect(await namesIn(LOG)).toEqual([])
    for (const name of names)
      expect(text((await store.read(old + name))?.body)).toBe(`old ${name}`)
  })

  it("never writes over a copy: a file with other bytes goes beside it", async () => {
    const { store, namesIn, old } = await withFiles()
    expect(await putSignalsAside(store, OWNER, 7)).toBe(true)
    // A file of the same name turns up, as the first file of a new log would.
    await store.write(`${LOG}a.jsonl`, "new a.jsonl")
    expect(await putSignalsAside(store, OWNER, 7)).toBe(true)
    expect(await namesIn(LOG)).toEqual([])
    expect(await namesIn(old)).toEqual([
      "a.jsonl",
      "a.jsonl.2",
      "b.jsonl",
      "c.jsonl",
    ])
    expect(text((await store.read(`${old}a.jsonl`))?.body)).toBe("old a.jsonl")
    expect(text((await store.read(`${old}a.jsonl.2`))?.body)).toBe(
      "new a.jsonl"
    )
    // The same file once more, after a try that copied it and did not get to remove it.
    await store.write(`${LOG}a.jsonl`, "new a.jsonl")
    expect(await putSignalsAside(store, OWNER, 7)).toBe(true)
    expect(await namesIn(old)).toHaveLength(4)
    expect(await namesIn(LOG)).toEqual([])
  })

  it("is where the copy for the lake looks for it", async () => {
    const store = memoryStore()
    const line: SignalLine = {
      ...{ kind: "stop", ts: NOON, runId: "r-1", reason: "drawdown", note: "" },
    }
    await appendSignals(store, OWNER, [chainSignal(NO_SIGNALS, line)])
    await putSignalsAside(store, OWNER, 7)
    const start = { next: 1, place: undefined, from: 0 }
    const { lines, newLogs } = await readLogs(store, OWNER, start, [])
    expect(lines.map(({ kept }) => kept.ts)).toEqual([NOON])
    expect(newLogs.map(({ old }) => old)).toEqual([oldSignalsFolder(OWNER, 7)])
  })
})

describe("a permission to trade that has run out", () => {
  // With a run on, the run ends as "expired" with the same words: trader.test.ts has that. On the way back after an end, see above.
  it("is said in the status of a bot that was still waiting for its place to trade", async () => {
    const desk = bench()
    desk.trader("a", {
      open() {
        throw new Error("The exchange does not answer.")
      },
    })
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(ruleWith(), { armedUntil: desk.now + 20_000 })
    await desk.run(10_000)
    expect(await desk.status()).toMatchObject({
      state: "starting",
      runId: null,
    })

    await desk.run(20_000)
    expect(await desk.status()).toMatchObject({
      state: "off",
      runId: null,
      stopReason: null,
      note: "The permission to trade has run out. Start the bot again.",
    })
    // It is the owner's own setting, so the bot switched nothing off.
    expect(await enabled(desk)).toBe(true)
  })
})

describe("a pause of the exchange", () => {
  type Desk = Awaited<ReturnType<typeof setUp>>
  type Prices = [bid: number, ask: number]
  const QUARTER = 15 * 60_000
  const STEP = 5 * 60_000
  const TWO_HOURS = 2 * 3_600_000

  /** Rejected orders in the bot's own log so far. */
  const refusals = async (desk: Desk): Promise<number> =>
    (await desk.signals()).filter(
      (line) => line.kind === "order" && line.status === "rejected"
    ).length
  const nothingOpen = (desk: Desk, trader: Trader): Promise<void> =>
    desk.until(() => {
      expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
    })
  /**
   * Moves the clock to `ts`. An answer that is on its way during a long jump looks as old as the
   * jump, and the gateway trusts nothing older than five seconds. So the long jump ends three
   * seconds earlier, and the short one waits until the gateway has read the exchange's records again.
   */
  const jumpTo = async (desk: Desk, ts: number): Promise<void> => {
    const { clock, exchange } = desk
    const readings = () =>
      exchange.requests.filter(
        ({ call }) => call === "GET /exchange/user_data_timestamp"
      ).length
    clock.jump(ts - 3_000 - clock.now())
    const before = readings()
    await desk.until(() => {
      expect(readings()).toBeGreaterThanOrEqual(before + 2)
    })
    clock.jump(ts - clock.now())
  }
  /** Lists the 15-minute contract that trades right now, shows its prices, and answers its ticker. */
  const showWindow = (desk: Desk, trader: Trader, prices: Prices): string => {
    const now = desk.clock.now()
    const spec = windowSpec(NOON + Math.floor((now - NOON) / QUARTER) * QUARTER)
    const { floor } = desk.exchange
    if (!floor.markets.has(spec.ticker)) floor.addMarket(spec)
    trader.hear({ type: "markets", markets: [spec] }, now)
    desk.show(spec.ticker, ...prices)
    return spec.ticker
  }

  // Kalshi pauses trading every Thursday from 3 to 5 in the morning, New York time. Orders can be canceled then, and none can be placed.
  it.each<[string, "trading" | "exchange", typeof TAKE, Prices]>([
    ["Kalshi pauses trading", "trading", TAKE, [45, 47]],
    ["Kalshi pauses the whole exchange", "exchange", TAKE, [45, 47]],
    [
      "Kalshi pauses trading while an order of the bot waits",
      "trading",
      WAIT,
      [45, 55],
    ],
  ])(
    "goes on with its run when %s for two hours, and trades again by itself",
    async (_name, kind, rule, prices) => {
      const desk = await setUp("real")
      const trader = desk.trader("a")
      // Without an end: a permission that runs out is the owner's own setting, and another test.
      await desk.arm(rule, { armedUntil: null })
      await desk.until(async () => {
        expect((await desk.status())?.state).toBe("running")
      })
      const run = trader.state?.run?.id
      expect(run).toBeDefined()
      const { floor } = desk.exchange
      if (rule === WAIT) {
        showWindow(desk, trader, prices)
        await desk.until(() => {
          expect(floor.resting()).toHaveLength(1)
          expect(openOrders(trader.state?.ledger ?? {})).toMatchObject([
            { status: "resting" },
          ])
        })
      }
      const placed = desk.created().length

      floor.paused = kind
      const start = desk.clock.now()
      // The order that waits cannot be renewed now, so it ends on time.
      if (rule === WAIT) desk.clock.jump(11_000)
      let refused = await refusals(desk)
      for (let ts = start + STEP; ts <= start + TWO_HOURS; ts += STEP) {
        await nothingOpen(desk, trader)
        await jumpTo(desk, ts)
        showWindow(desk, trader, prices)
        // Kalshi turns at least one more order away, and the bot takes that as a no and nothing else.
        const before = refused
        await desk.until(async () => {
          refused = await refusals(desk)
          expect(refused).toBeGreaterThan(before)
        })
        expect(trader.state?.run).toMatchObject({ id: run, endedTs: null })
      }
      await nothingOpen(desk, trader)
      expect(desk.clock.now() - start).toBeGreaterThanOrEqual(TWO_HOURS)
      expect(desk.created()).toHaveLength(placed)
      expect(floor.resting()).toEqual([])
      expect(await desk.status()).toMatchObject({
        state: "running",
        stopReason: null,
        runId: run,
      })

      floor.paused = null
      desk.clock.jump(2_500)
      const ticker = showWindow(desk, trader, prices)
      await desk.until(() => {
        expect(desk.created().length).toBeGreaterThan(placed)
        if (rule === TAKE) {
          expect(desk.held(ticker)).toBeGreaterThan(0)
          expect(positionOf(trader, ticker)).toBe(desk.held(ticker))
        } else expect(floor.resting(ticker)).toHaveLength(1)
      })
      expect(await desk.status()).toMatchObject({
        state: "running",
        stopReason: null,
        runId: run,
      })
      const { control } = await readBotControl(desk.store, desk.owner)
      expect(control.enabled).toBe(true)
    }
  )
})

describe("a restart while the bid of a turn waits", () => {
  type Desk = Awaited<ReturnType<typeof setUp>>
  /** Bids for two YES contracts for five seconds, then buys at once what the bid left. One turn only, so that no later turn is in the count. */
  const BID_FIRST = ruleWith({
    every: 60,
    size: { kind: "contracts", contracts: 2 },
    order: { kind: "take", maxSlippage: 0, bidFirst: 5 },
  })
  const TURN = first.closeTs - 13 * 60_000

  /**
   * A bot whose bid waits at 60 cents, right after the turn with 13 minutes left.
   *
   * An answer that is on its way during a long jump of the clock looks as old as the jump, and the
   * gateway trusts nothing older than five seconds. So the long jump ends three seconds before the
   * turn, and the short one waits until the gateway has read the exchange's records again.
   */
  const withBid = async (): Promise<{ desk: Desk; old: Trader }> => {
    const desk = await setUp()
    const old = desk.trader("a")
    await desk.arm(BID_FIRST)
    await desk.until(async () => {
      expect((await desk.status())?.state).toBe("running")
    })
    const { clock, exchange } = desk
    const readings = () =>
      exchange.requests.filter(
        ({ call }) => call === "GET /exchange/user_data_timestamp"
      ).length
    clock.jump(TURN - 3_000 - clock.now())
    const before = readings()
    await desk.until(() => {
      expect(readings()).toBeGreaterThanOrEqual(before + 2)
    })
    clock.jump(TURN + 200 - clock.now())
    desk.show(A, 60, 62)
    await desk.until(() => {
      expect(exchange.floor.resting(A)).toMatchObject([
        { price: 6_000, qty: 2 * CONTRACT, postOnly: true },
      ])
      expect(openOrders(old.state?.ledger ?? {})).toMatchObject([
        { status: "resting" },
      ])
    })
    return { desk, old }
  }
  /** The process ends, and someone sells into the bid while nobody is there: five contracts go to the others who bid 60 cents, the sixth to the bot. */
  const dieAndFillOne = (desk: Desk, old: Trader): void => {
    desk.kill(old)
    desk.exchange.floor.trade(A, "no", 6_000, 6 * CONTRACT)
    expect(desk.held(A)).toBe(CONTRACT)
  }

  it("books what the bid bought while nobody looked, and buys only the rest", async () => {
    const { desk, old } = await withBid()
    dieAndFillOne(desk, old)

    const next = desk.trader("b")
    await desk.until(() => {
      expect(positionOf(next, A)).toBe(2 * CONTRACT)
      expect(openOrders(next.state?.ledger ?? {})).toEqual([])
    })
    // One contract at the bid of 60 cents, and the one that the bid left at the 62 cents on offer.
    expect(openPositions(next.state!.account)).toMatchObject([
      { ticker: A, qty: 2 * CONTRACT, cost: (60 + 62) * 10_000 },
    ])
    expect(next.state?.account.cash).toBe(desk.exchange.floor.account(0).cash)
    await desk.pass(600)
    // The bid, and one order for the one contract. Nothing waits, and nothing was bought twice.
    expect(desk.created()).toHaveLength(2)
    expect(desk.exchange.floor.resting(A)).toEqual([])
    expect(desk.held(A)).toBe(2 * CONTRACT)
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
      runId: old.state?.run?.id,
      openOrders: [],
    })
  })

  it("leaves no bid behind and buys nothing more when the turn is over by then", async () => {
    const { desk, old } = await withBid()
    dieAndFillOne(desk, old)
    // Four seconds before the next turn: too late for one more order of this one.
    desk.clock.jump(TURN + 56_000 - desk.clock.now())

    const next = desk.trader("b")
    await desk.until(() => {
      expect(next.isHolding).toBe(true)
      expect(positionOf(next, A)).toBe(CONTRACT)
      expect(openOrders(next.state?.ledger ?? {})).toEqual([])
      expect(next.state?.rules[A]?.attempt ?? null).toBeNull()
    })
    await desk.pass(600)
    expect(desk.created()).toHaveLength(1)
    expect(desk.exchange.floor.resting(A)).toEqual([])
    expect(desk.held(A)).toBe(CONTRACT)
    expect(next.state?.account.cash).toBe(desk.exchange.floor.account(0).cash)
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
      runId: old.state?.run?.id,
    })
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
