/** What must hold when something around the bot changes or breaks: its code, the signal log, the database, the exchange's answers. */
import type { BotStatus, EquityPoint, Fill } from "@ktrader/core"
import {
  behaviourChecksum,
  checksumLike,
  CONTRACT,
  ruleChecksum,
  tenthsChecksum,
} from "@ktrader/core"
import { openAccount } from "@ktrader/core/risk/account"
import type { BotHistory } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { createPaperGateway } from "./paper-gateway"
import {
  bench,
  CASH,
  LIMITS,
  market,
  OPEN,
  ruleWith,
  TICK_MS,
} from "./testing/bench"
import type { Bench } from "./testing/bench"
import type { TraderOptions, Venue } from "./trader"

const TICKER = "TEST-1"
const MINUTE = 60_000
/** Buys one YES contract at the price on offer and holds it to the result. */
const TAKE = ruleWith()
/** The same, up to five times, and out again five cents lower. */
const STOP = ruleWith({ exit: { stop: 5 }, maxEntries: 5 })

/** Buys once, waits ten cents higher with what it holds, and gets out five cents lower. */
const TARGET = ruleWith({
  exit: { target: 10, targetStyle: "wait", stop: 5 },
})

/** Code that gives every rule another name, as a release does that decides differently. */
const otherCode = (frozen: string): string =>
  `${frozen.slice(0, 3)}${"0".repeat(28)}`

/** Lets the signal log refuse every write until it is told otherwise. */
function breakLog({ store }: Bench): { isDown: boolean } {
  const log = { isDown: false }
  const swap = store.compareAndSwap.bind(store)
  store.compareAndSwap = (name, body, expected) =>
    log.isDown && name.includes("/signals/")
      ? Promise.reject(new Error("The store did not answer."))
      : swap(name, body, expected)
  return log
}

/** A database that keeps every save it was given, and can be down. */
function database() {
  const saves: BotHistory[] = []
  const db = {
    isDown: false,
    saves,
    tries: 0,
    save: (history: BotHistory): Promise<void> => {
      db.tries += 1
      if (db.isDown)
        return Promise.reject(new Error("The database did not answer."))
      saves.push(history)
      return Promise.resolve()
    },
    runIds: (): string[] => [...new Set(saves.map(({ run }) => run.id))],
    /** The row of a run as it was saved last. */
    row: (id: string): BotHistory["run"] | undefined =>
      saves.findLast(({ run }) => run.id === id)?.run,
    curve: (id: string): EquityPoint[] =>
      saves
        .filter(({ run }) => run.id === id)
        .flatMap(({ equity = [] }) => equity),
  }
  return db
}

describe("a run whose code changes", () => {
  it("stays open, sells at its stop, and opens nothing", async () => {
    const desk = bench()
    const before = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(STOP)
    await desk.run(8_000)
    expect(before.state?.account.positions[TICKER]?.qty).toBe(CONTRACT)
    const runId = before.state?.run?.id
    before.leave()
    await desk.run(2_000)
    expect(before.isGone).toBe(true)

    const after = desk.trader("b", { checksumLike: otherCode })
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.run(4_000)
    const status = await desk.status()
    expect(status).toMatchObject({ runId, state: "halted", stopReason: null })
    expect(status?.note).toContain("The bot's code has changed")
    expect(status?.note).not.toContain("The plan was changed")
    expect(after.state?.run).toMatchObject({ id: runId, endedTs: null })
    expect(desk.sends).toHaveLength(1)

    desk.quote(TICKER, 42, 44)
    await desk.run(4_000)
    expect(desk.sends).toHaveLength(2)
    expect(desk.sends[1]).toMatchObject({ reduceOnly: true, saved: true })
    // The rule would buy again, up to five times. This code may not.
    for (let n = 0; n < 5; n++) {
      desk.quote(TICKER, 48, 50)
      await desk.run(4_000)
    }
    expect(desk.sends).toHaveLength(2)
    expect(after.state?.run).toMatchObject({ id: runId, endedTs: null })
    expect((await desk.status())?.positions).toEqual([])
  })

  it("goes on as before when only the closer look at it is new", async () => {
    const desk = bench()
    const before = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(STOP)
    await desk.run(8_000)
    expect(before.state?.run).toMatchObject({
      checksum: ruleChecksum(STOP),
      behaviour: behaviourChecksum(STOP),
    })
    before.leave()
    await desk.run(2_000)
    await forgetNews(desk)
    const after = desk.trader("b")
    desk.list(market())
    desk.quote(TICKER, 42, 44)
    await desk.run(4_000)
    // A document of an older bot still loads, and its run goes on.
    expect((await desk.status())?.state).toBe("running")
    expect(desk.sends[1]).toMatchObject({ reduceOnly: true })
    expect(after.state?.run?.id).toBe(before.state?.run?.id)
  })
})

describe("a run of a rule that buys between 98 and 99 cents", () => {
  /** The two names that every run has say nothing about how such a rule trades: `needsTenths`. */
  const HIGH = ruleWith({
    filters: { price: { min: 98.1, max: 98.9 } },
    maxEntries: 2,
    every: 60,
  })
  const names = {
    checksum: ruleChecksum(HIGH),
    behaviour: behaviourChecksum(HIGH),
    tenths: tenthsChecksum(HIGH),
  }
  const legs = [
    { id: "high", rule: HIGH, markets: [{ series: "TEST", share: 1 }] },
  ]

  /** One contract is held, and the next one is due in the next minute. */
  async function holdOne(plan?: "set") {
    const desk = bench()
    const before = desk.trader("a", { series: { updown: "TEST" } })
    desk.list(market())
    desk.quote(TICKER, 98.4, 98.5)
    await desk.arm(HIGH, plan && { plan: { kind: "set", legs } })
    for (let n = 0; n < 20 && desk.sends.length === 0; n++)
      await desk.run(TICK_MS)
    expect(desk.sends).toHaveLength(1)
    before.leave()
    await desk.run(2_000)
    return { desk, run: before.state?.run }
  }

  /** What a bot with this code does with the run in the next minute. */
  async function goOn(desk: Bench, code: Partial<TraderOptions> = {}) {
    const after = desk.trader("b", { series: { updown: "TEST" }, ...code })
    desk.list(market())
    for (let n = 0; n < 32; n++) {
      desk.quote(TICKER, 98.4, 98.5)
      await desk.run(2_000)
    }
    return { status: await desk.status(), run: after.state?.run }
  }

  it("freezes a third name, for the one rule and for a strategy of a set", async () => {
    expect((await holdOne()).run).toMatchObject(names)
    expect((await holdOne("set")).run).toMatchObject({
      ...names,
      legs: [{ id: "high", ...names }],
    })
    // A rule that the older markets make order keeps the two names it always had.
    const desk = bench()
    const trader = desk.trader("a")
    await desk.arm(STOP)
    await desk.run(2_000)
    expect(trader.state?.run).toMatchObject({
      checksum: ruleChecksum(STOP),
      behaviour: behaviourChecksum(STOP),
    })
    expect(trader.state?.run).not.toHaveProperty("tenths")
  })

  it("goes on with the same code", async () => {
    const { desk, run } = await holdOne()
    const after = await goOn(desk)
    expect(after.status).toMatchObject({ runId: run?.id, state: "running" })
    expect(desk.sends).toHaveLength(2)
  })

  it.each(["one rule", "a set"])(
    "goes on when an older bot froze two names only: %s",
    async (kind) => {
      const { desk, run } = await holdOne(kind === "a set" ? "set" : undefined)
      await rewrite(desk, ({ run: saved }) => {
        for (const one of [saved, ...(saved.legs ?? [])])
          Reflect.deleteProperty(one, "tenths")
      })
      const after = await goOn(desk)
      expect(after.status).toMatchObject({ runId: run?.id, state: "running" })
      expect(after.run).not.toHaveProperty("tenths")
      expect(desk.sends).toHaveLength(2)
    }
  )

  it.each(["one rule", "a set"])(
    "opens nothing new under code that only the third name tells apart: %s",
    async (kind) => {
      const { desk, run } = await holdOne(kind === "a set" ? "set" : undefined)
      const after = await goOn(desk, {
        checksumLike: (frozen, rule, sizeOf) =>
          frozen.startsWith("r3-")
            ? otherCode(frozen)
            : checksumLike(frozen, rule, sizeOf),
      })
      expect(after.status).toMatchObject({ runId: run?.id, state: "halted" })
      expect(after.status?.note).toContain("The bot's code has changed")
      expect(desk.sends).toHaveLength(1)
    }
  )
})

type StoredRun = Record<string, unknown> & { legs?: Record<string, unknown>[] }

/** Changes the saved books as another version of the bot would have written them. */
async function rewrite(
  { store }: Bench,
  change: (state: Record<string, unknown> & { run: StoredRun }) => void
): Promise<void> {
  const name = "bot/owner/state.json"
  const found = await store.read(name)
  if (!found) throw new Error("There is no state.")
  const state = JSON.parse(new TextDecoder().decode(found.body)) as Record<
    string,
    unknown
  > & { run: StoredRun }
  change(state)
  await store.compareAndSwap(name, JSON.stringify(state), found.etag)
}

/** Rewrites the state as a bot saved it that did not know the newer fields. */
const forgetNews = (desk: Bench): Promise<void> =>
  rewrite(desk, (state) => {
    for (const key of [
      "pastRuns",
      "equity",
      "signalBreak",
      "shares",
      "signalOf",
    ])
      Reflect.deleteProperty(state, key)
    for (const key of ["limits", "behaviour"])
      Reflect.deleteProperty(state.run, key)
  })

describe("while the signal log cannot be written", () => {
  it("the rule still sells, and the log gets its lines later", async () => {
    const desk = bench()
    const log = breakLog(desk)
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(STOP)
    await desk.run(8_000)
    expect((await desk.status())?.positions).toHaveLength(1)

    log.isDown = true
    // Long enough for the price a minute after the signal, which has to go into the log.
    await desk.run(MINUTE)
    desk.quote(TICKER, 42, 44)
    await desk.run(4_000)
    const status = await desk.status()
    expect(status?.positions).toEqual([])
    expect(status?.problem).toContain("The signal log could not be written.")
    expect(desk.sends).toHaveLength(2)
    expect(desk.sends[1]).toMatchObject({
      reduceOnly: true,
      saved: true,
      leased: true,
    })

    log.isDown = false
    await desk.run(4_000)
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })
    expect(trader.state?.signals.outbox).toEqual([])
  })

  it("a stop by the owner still sells what is held", async () => {
    const desk = bench()
    const log = breakLog(desk)
    desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE, { flattenOnStop: true })
    await desk.run(8_000)
    log.isDown = true
    await desk.control({ enabled: false })
    desk.quote(TICKER, 47, 49)
    await desk.run(8_000)
    expect((await desk.status())?.positions).toEqual([])
    expect(desk.sends.at(-1)).toMatchObject({ reduceOnly: true })
  })

  it("a waiting order can still be canceled", async () => {
    const desk = bench()
    const log = breakLog(desk)
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 52)
    await desk.arm(
      ruleWith({
        order: {
          kind: "wait",
          offset: 1,
          cancelAfter: 300,
          cancelOnMove: null,
        },
      })
    )
    await desk.run(4_000)
    expect((await desk.status())?.openOrders).toHaveLength(1)
    log.isDown = true
    const canceled: string[] = []
    const [gateway] = desk.gateways
    if (!gateway) throw new Error("No gateway was opened.")
    const cancel = gateway.cancel.bind(gateway)
    gateway.cancel = (order) => {
      canceled.push(order.clientId)
      return cancel(order)
    }
    await desk.control({ enabled: false })
    await desk.run(8_000)
    expect(canceled).toEqual([desk.sends[0]?.clientId])
    expect(trader.state?.run?.endedTs).not.toBe(null)
  })
})

describe("a profit target that cannot be written down", () => {
  /** Buys, and lets the log fail before the target can leave. */
  async function holdWithoutTarget(changes = {}) {
    const desk = bench()
    const log = breakLog(desk)
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TARGET, changes)
    for (let n = 0; n < 20 && desk.sends.length === 0; n++)
      await desk.run(TICK_MS)
    expect(desk.sends).toHaveLength(1)
    log.isDown = true
    await desk.run(2 * TICK_MS)
    expect(trader.state?.account.positions[TICKER]?.qty).toBe(CONTRACT)
    // The target is in the books, and it has not left.
    expect(Object.keys(trader.state?.ledger ?? {})).toHaveLength(2)
    expect(desk.sends).toHaveLength(1)
    return { desk, log, trader }
  }

  it("does not hold back the stop", async () => {
    const { desk, log, trader } = await holdWithoutTarget()
    desk.quote(TICKER, 42, 44)
    await desk.run(2_000)
    expect(desk.sends).toHaveLength(2)
    expect(desk.sends[1]).toMatchObject({ reduceOnly: true, saved: true })
    expect(trader.state?.account.positions[TICKER]?.qty).toBe(0)

    log.isDown = false
    await desk.run(4_000)
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })
  })

  it("does not hold back the sale after a stop by the owner", async () => {
    const { desk, trader } = await holdWithoutTarget({ flattenOnStop: true })
    await desk.control({ enabled: false })
    for (let n = 0; n < 12 && trader.state?.run?.endedTs === null; n++) {
      desk.quote(TICKER, 48, 50)
      await desk.run(TICK_MS)
    }
    expect(trader.state?.run?.stopReason).toBe("stopped_by_owner")
    await desk.run(1_500)
    expect(desk.sends).toHaveLength(2)
    expect(desk.sends[1]).toMatchObject({ reduceOnly: true, saved: true })
    expect(trader.state?.account.positions[TICKER]?.qty).toBe(0)
  })

  it("is not tried again before the log can be written, and leaves then", async () => {
    const { desk, log, trader } = await holdWithoutTarget()
    for (let n = 0; n < 10; n++) {
      desk.quote(TICKER, 48, 50)
      await desk.run(4_000)
    }
    expect(Object.keys(trader.state?.ledger ?? {})).toHaveLength(2)
    expect(desk.sends).toHaveLength(1)

    log.isDown = false
    desk.quote(TICKER, 48, 50)
    await desk.run(4_000)
    expect(desk.sends).toHaveLength(2)
    expect(desk.sends[1]).toMatchObject({ reduceOnly: false, logged: true })
    expect((await desk.status())?.openOrders).toMatchObject([
      { status: "resting", price: 6_000 },
    ])
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })
  })
})

describe("a result that comes after the run that bought", () => {
  /** One run buys at 50 cents and is stopped, and the next one is on. */
  async function twoRuns(changes = {}) {
    const desk = bench()
    const db = database()
    const trader = desk.trader("a", { saveHistory: db.save })
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    const first = trader.state?.run?.id ?? ""
    await desk.control({ enabled: false })
    await desk.run(8_000)
    await desk.arm(TAKE, changes)
    await desk.run(8_000)
    const second = trader.state?.run?.id ?? ""
    expect(second).not.toBe(first)
    expect(desk.sends).toHaveLength(1)
    return { desk, db, trader, first, second }
  }

  it("counts to that run, and the stops still go by all of it", async () => {
    const { desk, db, trader, first, second } = await twoRuns()
    desk.list(market({ status: "determined", result: "no" }))
    await desk.run(4_000)
    expect(db.row(first)).toMatchObject({ pnl: -517_500, fees: 17_500 })
    expect(db.curve(first).at(-1)?.pnl).toBe(-517_500)
    // An ended run stays ended as it was.
    expect(db.row(first)).toMatchObject({ stopReason: "stopped_by_owner" })
    expect(db.row(second)).toMatchObject({ pnl: 0, fees: 0 })
    expect(db.curve(second).map(({ pnl }) => pnl)).not.toContain(-500_000)
    expect(trader.status).toMatchObject({ pnlRun: 0, pnlTotal: -517_500 })
  })

  it("counts to that run after a restart", async () => {
    const { desk, db, trader, first, second } = await twoRuns()
    trader.leave()
    await desk.run(2_000)
    const next = desk.trader("b", { saveHistory: db.save })
    desk.list(market({ status: "determined", result: "yes" }))
    await desk.run(4_000)
    expect(next.isHolding).toBe(true)
    expect(db.row(first)).toMatchObject({ pnl: 482_500 })
    expect(db.row(second)).toMatchObject({ pnl: 0 })
  })

  it("is shared out when the later run sold what the earlier one had bought", async () => {
    const { desk, db, trader, first, second } = await twoRuns({
      flattenOnStop: true,
    })
    desk.quote(TICKER, 47, 49)
    await desk.control({ enabled: false })
    await desk.run(8_000)
    expect((await desk.status())?.positions).toEqual([])
    desk.list(market({ status: "determined", result: "yes" }))
    await desk.run(4_000)
    // Bought at 50 and paid 1 dollar. Sold at 47 what paid 1 dollar. A fee each way.
    expect(db.row(first)?.pnl).toBe(500_000 - 17_500)
    expect(db.row(second)?.pnl).toBe(470_000 - 1_000_000 - 17_500)
    // Together that is what the account made.
    expect(trader.status?.pnlTotal).toBe(-30_000 - 35_000)
    expect(trader.state?.shares).toEqual({})
  })
})

describe("a change of the limits during a run", () => {
  it("is written down once with its time, in the log and with the run", async () => {
    const desk = bench()
    const db = database()
    const trader = desk.trader("a", { saveHistory: db.save })
    desk.list(market())
    await desk.arm(TAKE)
    await desk.run(4_000)
    const tight = { ...LIMITS, maxOpenOrders: 2 }
    const from = desk.now
    await desk.control({ limits: tight })
    await desk.run(8_000)
    // The same limits again are no change.
    await desk.control({ limits: { ...tight } })
    await desk.run(8_000)
    await desk.control({ limits: LIMITS })
    await desk.run(8_000)

    const run = trader.state?.run
    const lines = (await desk.signals()).flatMap(({ line }) =>
      line.kind === "limits" ? [line] : []
    )
    expect(lines).toMatchObject([
      { runId: run?.id, limits: tight },
      { runId: run?.id, limits: LIMITS },
    ])
    const [first] = lines
    expect(first?.ts).toBeGreaterThan(from)
    expect(first?.ts).toBeLessThan(from + 8_000)
    const changes = lines.map(({ ts, limits }) => ({ ts, limits }))
    expect(db.row(run?.id ?? "")).toMatchObject({
      limits: LIMITS,
      limitChanges: changes,
    })
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })
  })

  it("is written down before the stop that it causes", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    desk.quote(TICKER, 20, 22)
    await desk.run(1_000)
    await desk.control({ limits: { ...LIMITS, maxTotalLoss: 10_000 } })
    await desk.run(8_000)
    expect(trader.state?.run?.stopReason).toBe("total_loss")
    const kinds = (await desk.signals()).map(({ line }) => line.kind)
    expect(kinds.slice(-2)).toEqual(["limits", "stop"])
  })
})

describe("a save of the books that got no answer", () => {
  /** The next `count` saves of the state arrive, and the answer does not. */
  function loseAnswers({ store }: Bench) {
    const line = { lost: 0 }
    const swap = store.compareAndSwap.bind(store)
    store.compareAndSwap = async (name, body, expected) => {
      const etag = await swap(name, body, expected)
      if (line.lost > 0 && name.endsWith("/state.json")) {
        line.lost -= 1
        throw new Error("The store did not answer in time.")
      }
      return etag
    }
    return line
  }

  it.each([1, 3])(
    "is known again when %i in a row had arrived all the same",
    async (count) => {
      const desk = bench()
      const line = loseAnswers(desk)
      const trader = desk.trader("a")
      desk.list(market())
      desk.quote(TICKER, 48, 50)
      await desk.arm(TAKE)
      await desk.run(2_000)
      line.lost = count
      // Long enough to renew the lease. Its new end is another one at every try, so what is there is never what comes next.
      await desk.run(2 * MINUTE)
      expect(line.lost).toBe(0)
      expect(trader.isHolding).toBe(true)
      expect(desk.gateways).toHaveLength(1)
      expect(desk.sends).toHaveLength(1)
      expect((await desk.status())?.positions).toHaveLength(1)
      expect(await desk.checkLog(trader)).toMatchObject({ ok: true })
    }
  )
})

describe("a trade that is told after its order was over", () => {
  it("gets a line of its own in the log", async () => {
    const desk = bench()
    const listeners: ((fill: Fill) => void)[] = []
    const trader = desk.trader("a", {
      open(_mode, account, at): Venue {
        const gateway = createPaperGateway({ account, id: "late", now: at })
        gateway.place = (request) =>
          Promise.resolve({
            ...request,
            orderId: "x1",
            status: "canceled",
            filledQty: 0,
            avgPrice: null,
            fees: 0,
            createdTs: desk.now,
            updatedTs: desk.now,
            error: null,
          })
        gateway.onFill = (listener) => {
          listeners.push(listener)
          return () => undefined
        }
        return {
          gateway,
          quietSinceTs: () => gateway.quietSinceTs,
          hear: () => undefined,
          advance: () => undefined,
        }
      },
    })
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    const entries = await desk.signals()
    expect(entries.slice(0, 3).map(({ line }) => line.kind)).toEqual([
      "run",
      "signal",
      "order",
    ])
    // Long after the last price that was written down for the signal.
    await desk.run(6 * MINUTE)
    const [sent] = Object.values(trader.state?.ledger ?? {})
    if (!sent) throw new Error("No order was sent.")
    const { clientId, ticker, book } = sent.order
    const late: Fill = {
      id: "late-1",
      orderId: "x1",
      clientId,
      ticker,
      book,
      price: 5_000,
      qty: CONTRACT,
      maker: false,
      fee: 17_500,
      ts: desk.now - 1_000,
    }
    for (const tell of listeners) tell(late)
    await desk.run(2_000)
    expect(trader.state?.account.positions[TICKER]?.qty).toBe(CONTRACT)
    const last = (await desk.signals()).at(-1)
    expect(last?.line).toMatchObject({ kind: "fill", signal: 2, clientId })
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })
  })
})

describe("the history", () => {
  it("gets every order and trade once when the database was down across two runs and a restart", async () => {
    const desk = bench()
    const db = database()
    db.isDown = true
    const before = desk.trader("a", { saveHistory: db.save })
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    const limits = (await desk.status())?.limits
    // The owner changes the limits later. The run started with the others.
    await desk.control({ limits: { ...LIMITS, maxOrderContracts: 3 } })
    await desk.run(8_000)
    await desk.control({ enabled: false })
    await desk.run(8_000)
    const first = before.state?.run?.id
    const markets = [market(), market({ ticker: "TEST-2" })] as const
    desk.list(...markets)
    await desk.arm(TAKE)
    await desk.run(6_000)
    desk.quote("TEST-2", 48, 50)
    await desk.run(4_000)
    const second = before.state?.run?.id
    expect(second).not.toBe(first)
    expect(before.state?.account.positions["TEST-2"]?.qty).toBe(CONTRACT)
    expect(db.saves).toEqual([])

    // The process dies, and the next one finds everything in the saved state.
    desk.kill(before)
    const after = desk.trader("b", { saveHistory: db.save })
    desk.list(...markets)
    await desk.run(100_000)
    expect(after.isHolding).toBe(true)
    db.isDown = false
    await desk.run(30_000)

    expect(db.runIds().sort()).toEqual([first, second].sort())
    const orders = db.saves.flatMap(({ run, orders: rows = [] }) =>
      rows.map(({ clientId, status }) => [run.id, clientId, status])
    )
    const [one, two] = desk.sends.map(({ clientId }) => clientId)
    expect(orders.sort()).toEqual(
      [
        [first, one, "filled"],
        [second, two, "filled"],
      ].sort()
    )
    const fills = db.saves.flatMap(({ fills: rows = [] }) => rows)
    expect(fills.map(({ id }) => id).sort()).toEqual(
      [...(after.state?.account.fillIds ?? [])].sort()
    )
    expect(fills).toHaveLength(2)
    expect(db.row(first ?? "")).toMatchObject({
      stopReason: "stopped_by_owner",
      limits,
      limitChanges: [{ limits: { ...LIMITS, maxOrderContracts: 3 } }],
      plan: { counted: false, checksum: ruleChecksum(TAKE) },
    })
    expect(db.row(first ?? "")?.endedTs).not.toBe(null)
    expect(db.row(second ?? "")?.endedTs).toBe(null)
    expect(after.state?.unsaved).toEqual({ orders: [], fills: [] })
  })

  it("keeps the profit of a run when the bot changes to another place to trade", async () => {
    const desk = bench()
    const db = database()
    db.isDown = true
    let isDemoUp = false
    const open: TraderOptions["open"] = (mode, account, now): Venue => {
      if (mode === "demo" && !isDemoUp)
        throw new Error("The demo exchange did not answer.")
      const gateway = createPaperGateway({
        account: mode === "demo" ? openAccount(CASH) : account,
        id: `${mode}-${now}`,
        now,
      })
      return {
        gateway,
        hear: (event, ts) => {
          gateway.hear(event, ts)
        },
        advance: (ts) => {
          gateway.advance(ts)
        },
      }
    }
    const trader = desk.trader("a", {
      saveHistory: db.save,
      switches: { allowDemo: true },
      open,
    })
    const first = market()
    desk.list(first)
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    desk.list({ ...first, status: "determined", result: "no" })
    await desk.run(4_000)
    await desk.control({ enabled: false })
    await desk.run(8_000)
    const runId = trader.state?.run?.id ?? ""
    await desk.arm(TAKE, { mode: "demo" })
    await desk.run(8_000)
    // The books are the other ones already, and no new run has started there.
    expect(trader.state?.mode).toBe("demo")
    expect(trader.state?.run?.id).toBe(runId)
    expect(db.saves).toEqual([])

    db.isDown = false
    await desk.run(40_000)
    const itsOwn = {
      mode: "paper",
      stopReason: "stopped_by_owner",
      pnl: -517_500,
      fees: 17_500,
    }
    expect(db.saves.map(({ run }) => run)).toMatchObject([itsOwn])

    isDemoUp = true
    await desk.run(40_000)
    const next = trader.state?.run?.id ?? ""
    expect(next).not.toBe(runId)
    expect(db.row(next)).toMatchObject({ mode: "demo", pnl: 0, fees: 0 })
    expect(db.row(runId)).toMatchObject(itsOwn)
    expect(db.curve(runId).at(-1)?.pnl).toBe(-517_500)
  })

  it("says that it is starting while what it holds has to end before it trades in another place", async () => {
    const desk = bench()
    const trader = desk.trader("a", { switches: { allowDemo: true } })
    const first = market()
    desk.list(first)
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    await desk.control({ mode: "demo" })
    await desk.run(8_000)
    // Nobody has to do anything: it goes on by itself, so it did not stop itself.
    const waits =
      "The bot still has positions or orders on paper. They have to end before it trades on the demo exchange."
    expect(await desk.status()).toMatchObject({
      mode: "paper",
      state: "starting",
      note: waits,
      problem: waits,
    })
    desk.list({ ...first, status: "determined", result: "no" })
    await desk.run(8_000)
    expect(trader.state?.mode).toBe("demo")
  })

  it("gets the end of a run that ended while a slow save was on its way", async () => {
    const desk = bench()
    const db = database()
    const slow: (() => void)[] = []
    const trader = desk.trader("a", {
      // The first save takes long. The others do not.
      saveHistory: (history) =>
        db.tries === 0
          ? new Promise((done) => {
              db.tries += 1
              slow.push(() => {
                db.saves.push(history)
                done()
              })
            })
          : db.save(history),
    })
    desk.list(market())
    // Nothing ever costs this little, so no order keeps a run in the books.
    const idle = ruleWith({ filters: { price: { min: 1, max: 2 } } })
    await desk.arm(idle)
    await desk.run(8_000)
    const first = trader.state?.run?.id ?? ""
    expect(slow).toHaveLength(1)
    await desk.control({ enabled: false })
    await desk.run(8_000)
    await desk.arm(idle)
    await desk.run(8_000)
    const second = trader.state?.run?.id ?? ""
    expect(second).not.toBe(first)
    expect(db.saves).toEqual([])

    for (const answer of slow) answer()
    await desk.run(4_000)
    expect(db.saves[0]?.run).toMatchObject({ id: first, endedTs: null })
    expect(db.row(first)).toMatchObject({ stopReason: "stopped_by_owner" })
    expect(db.row(first)?.endedTs).not.toBe(null)

    await desk.control({ enabled: false })
    await desk.run(8_000)
    expect(db.row(second)?.stopReason).toBe("stopped_by_owner")
    expect(trader.state?.equity).toEqual([])
    const { tries } = db
    await desk.run(MINUTE)
    expect(db.tries).toBe(tries)
  })

  it("keeps a row that changed while it was being saved", async () => {
    const desk = bench()
    const db = database()
    let answer: (() => void) | null = null
    const slow = (history: BotHistory): Promise<void> =>
      new Promise((done) => {
        answer = () => {
          void db.save(history)
          done()
        }
      })
    const trader = desk.trader("a", {
      saveHistory: slow,
      timing: { historyMs: 5_000 },
    })
    desk.list(market())
    await desk.arm(TAKE)
    // The save of the run's start is still on its way when the order is sent and filled.
    await desk.run(2_000)
    desk.quote(TICKER, 48, 50)
    await desk.run(4_000)
    expect(trader.state?.unsaved.fills).toHaveLength(1)
    const release = (): void => {
      answer?.()
      answer = null
    }
    release()
    await desk.run(1_000)
    expect(trader.state?.unsaved.fills).toHaveLength(1)
    release()
    await desk.run(1_000)
    expect(trader.state?.unsaved).toEqual({ orders: [], fills: [] })
    expect(db.saves.flatMap(({ fills = [] }) => fills)).toHaveLength(1)
  })

  it("draws a curve that ends at the profit of its run, also after a loss on the same day", async () => {
    const desk = bench()
    const db = database()
    const trader = desk.trader("a", { saveHistory: db.save })
    const first = market()
    const second = market({ ticker: "TEST-2" })
    desk.list(first)
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    desk.list({ ...first, status: "determined", result: "no" })
    await desk.run(4_000)
    await desk.control({ enabled: false })
    await desk.run(8_000)
    const losing = trader.state?.run?.id ?? ""

    desk.list(second)
    await desk.arm(TAKE)
    await desk.run(6_000)
    desk.quote("TEST-2", 48, 50)
    await desk.run(4_000)
    desk.list({ ...second, status: "determined", result: "yes" })
    await desk.run(4_000)
    const winning = trader.state?.run?.id ?? ""
    expect(winning).not.toBe(losing)

    // Half a dollar and a fee are lost, and then half a dollar less a fee is won.
    expect(db.row(losing)?.pnl).toBe(-517_500)
    expect(db.row(winning)?.pnl).toBe(482_500)
    expect(db.curve(losing).at(0)?.pnl).toBe(0)
    expect(db.curve(losing).at(-1)?.pnl).toBe(-517_500)
    expect(db.curve(winning).at(0)?.pnl).toBe(0)
    expect(db.curve(winning).at(-1)?.pnl).toBe(482_500)
    // The page shows the run alone. The stops go by what the day brought before it as well.
    expect(trader.status).toMatchObject({
      pnlRun: 482_500,
      pnlTotal: 482_500 - 517_500,
    })
  })

  it("says once that it cannot be saved, and that it can again", async () => {
    const desk = bench()
    const db = database()
    db.isDown = true
    const events: string[] = []
    desk.trader("a", {
      saveHistory: db.save,
      log: (_level, _message, { event }) => {
        if (event.startsWith("history")) events.push(event)
      },
    })
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(2 * MINUTE)
    expect(db.tries).toBeGreaterThan(3)
    expect(events).toEqual(["history_failed"])
    db.isDown = false
    await desk.run(MINUTE)
    expect(events).toEqual(["history_failed", "history_saved"])
  })

  it("is left alone for a quarter of an hour while nothing happens, and for good after the end", async () => {
    const desk = bench()
    const db = database()
    const trader = desk.trader("a", { saveHistory: db.save })
    desk.list(market())
    // Nothing ever costs this little, so the bot never trades.
    await desk.arm(ruleWith({ filters: { price: { min: 1, max: 2 } } }))
    await desk.run(5_000)
    expect(db.tries).toBe(1)
    const runId = trader.state?.run?.id ?? ""
    await desk.run(14 * MINUTE + 50_000)
    expect(db.tries).toBe(1)
    await desk.run(10_000)
    expect(db.tries).toBe(2)
    // One point a minute, and one at the start.
    expect(db.curve(runId).length).toBeGreaterThanOrEqual(15)
    expect(db.curve(runId).length).toBeLessThanOrEqual(17)

    await desk.control({ enabled: false })
    await desk.run(8_000)
    expect(db.tries).toBe(3)
    expect(db.row(runId)?.stopReason).toBe("stopped_by_owner")
    await desk.run(20 * MINUTE)
    expect(db.tries).toBe(3)
  })
})

describe("the comparison of the positions with the exchange", () => {
  it.each<[string, () => Promise<never>, number]>([
    [
      "fails",
      () => Promise.reject(new Error("The exchange said 500.")),
      100_000,
    ],
    ["is never answered", () => new Promise<never>(() => undefined), 130_000],
  ])("opens nothing new after it %s three times", async (_name, ask, ms) => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    // Waits for a lower price.
    await desk.arm(ruleWith({ filters: { price: { min: 10, max: 45 } } }))
    await desk.run(8_000)
    const checked = trader.status?.positionsCheckedTs
    expect(checked).toBeGreaterThan(OPEN)

    const [gateway] = desk.gateways
    if (!gateway) throw new Error("No gateway was opened.")
    const answer = gateway.positions.bind(gateway)
    gateway.positions = ask
    await desk.run(ms)
    expect(trader.status?.positionsCheckedTs).toBe(checked)
    desk.quote(TICKER, 40, 42)
    await desk.run(4_000)
    expect((await desk.status())?.problem).toContain(
      "The bot could not compare its positions with the exchange's"
    )
    expect(desk.sends).toEqual([])
    const refused = (await desk.signals()).map(({ line }) => line)
    expect(refused.at(-1)).toMatchObject({ kind: "signal", order: null })

    gateway.positions = answer
    await desk.run(32_000)
    expect(trader.status?.positionsCheckedTs).toBeGreaterThan(checked ?? 0)
    expect((await desk.status())?.problem ?? "").not.toContain("compare")
    desk.quote(TICKER, 40, 42)
    await desk.run(4_000)
    expect(desk.sends).toHaveLength(1)
  })
})

describe("the status while no prices arrive", () => {
  it("says since when, and is not written again for every second", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    const written: BotStatus[] = []
    const note = (name: string, body: string | Uint8Array): void => {
      if (!name.endsWith("status.json")) return
      const text =
        typeof body === "string" ? body : new TextDecoder().decode(body)
      written.push(JSON.parse(text) as BotStatus)
    }
    const { store } = desk
    const write = store.write.bind(store)
    const swap = store.compareAndSwap.bind(store)
    store.write = (name, body) => {
      note(name, body)
      return write(name, body)
    }
    store.compareAndSwap = (name, body, expected) => {
      note(name, body)
      return swap(name, body, expected)
    }
    desk.list(market())
    await desk.arm(TAKE)
    await desk.run(2_000)
    // The last price is too old for the bot's limits a few seconds later, and then nothing comes any more.
    desk.quote(TICKER, 1, 99)
    const last = desk.now
    await desk.run(20_000)
    const { problem, quietSinceTs } = trader.status ?? {}
    expect(quietSinceTs).toBe(last)
    expect(problem).toContain("No prices have arrived since")
    written.length = 0
    await desk.run(5 * MINUTE)
    expect(trader.status).toMatchObject({ problem, quietSinceTs })
    // A sign of life every half minute, and the position check in between.
    expect(written.length).toBeGreaterThan(5)
    expect(written.length).toBeLessThanOrEqual(21)

    desk.quote(TICKER, 1, 99)
    await desk.run(1_000)
    expect(trader.status).toMatchObject({ problem: null, quietSinceTs: null })
  })
})
