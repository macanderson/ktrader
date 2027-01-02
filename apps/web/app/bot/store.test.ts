import {
  type BotPlan,
  type BotStatus,
  type BotStatusDetails,
  type BotTurn,
  DEFAULT_LIMITS,
  defaultPlan,
  type Order,
  planFor,
  type Rule,
} from "@ktrader/core"
import { PAPER_RUN_PLAN, paperRunMoney } from "@ktrader/core/go-live/paper-run"
import type { PlanLeg } from "@ktrader/core/plan-legs"
import { tradeOf, tradeStats } from "@ktrader/core/records/bot-trades"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { describe, expect, it } from "vitest"

import type {
  BotHistory,
  BotReading,
  CommandAnswer,
  OrderHistory,
  OwnTradeList,
  Refusal,
} from "./api"
import { PATHS } from "./api"
import { createApi } from "./client"
import { planEditLines } from "./plan-words"
import { readingOf } from "./reading"
import {
  ASK_AT_TURN_MS,
  ASK_EVERY_MS,
  createDesk,
  doneWords,
  type DeskApi,
  HISTORY_EVERY_MS,
  type HistoryAsk,
  type Reply,
  RESULT_EVERY_MS,
} from "./store"

const NOW = Date.UTC(2026, 11, 28, 19, 22, 30)
const ZEROS = "0".repeat(64)

const reading = (
  seq = 0,
  storage: BotReading["storage"] = "blob"
): BotReading =>
  readingOf({
    sample: null,
    now: NOW,
    storage,
    commit: null,
    control: {
      revision: 0,
      updatedTs: 0,
      enabled: false,
      mode: "paper",
      plan: null,
      limits: DEFAULT_LIMITS,
      money: null,
      armedTs: 0,
      armedUntil: 0,
      flattenOnStop: false,
      clearedOrders: [],
    },
    controlProblem: "missing",
    status: {
      runId: "run-1",
      heartbeatTs: NOW - 3_000,
      revision: 0,
      mode: "paper",
      state: "off",
      stopReason: null,
      note: "The bot is switched off.",
      limits: DEFAULT_LIMITS,
      cash: 1_000_000_000,
      atRisk: 0,
      pnlToday: 0,
      pnlTotal: 0,
      feesTotal: 0,
      drawdown: 0,
      openOrders: [],
      positions: [],
      armedUntil: 0,
      rule: null,
      shift: { holder: "s", startedTs: NOW, endsTs: null, leaseUntil: NOW },
      signals: { seq, hash: ZEROS },
      problem: null,
    },
    statusUnreachable: false,
  })

const order = (n: number): Order => ({
  clientId: `run-1-${n}`,
  orderId: `paper-${n}`,
  ticker: "KXBTC15M-26DEC281430-30",
  book: "bid",
  price: 5_400,
  qty: 500,
  tif: "ioc",
  postOnly: false,
  reduceOnly: false,
  expiresTs: null,
  reason: `Reason ${n}`,
  status: "filled",
  filledQty: 500,
  avgPrice: 5_400,
  fees: 90_000,
  createdTs: NOW + n,
  updatedTs: NOW + n,
  error: null,
})

const ordersOf = (
  numbers: number[],
  older: string | null,
  runId = "run-1"
): OrderHistory => ({
  state: "ready",
  runs: [],
  runId,
  orders: numbers.map(order),
  older,
  equity: [],
})

const history = (
  ask: HistoryAsk,
  orders: OrderHistory = ordersOf([], null)
): BotHistory => ({
  now: NOW,
  check: ask.check
    ? {
        ts: NOW,
        ok: true,
        count: 0,
        head: { seq: 0, hash: ZEROS },
        expected: null,
        at: null,
        problem: null,
        checkpoint: null,
        notes: [],
      }
    : null,
  log: { state: "ready", entries: [], costs: [] },
  orders,
  record: null,
  commands: { state: "ready", entries: [] },
  own: { state: "ready", trades: [] },
  books: null,
})

const REFUSED: Refusal = { reason: "unreachable", error: "No answer just now." }

/** A desk whose server, clock and timer the test holds. */
function bench(initial = reading()) {
  const asked: HistoryAsk[] = []
  const calls = { reading: 0 }
  const answers: {
    reading: () => Reply<BotReading>
    history: (ask: HistoryAsk) => Reply<BotHistory>
    command: () => Reply<CommandAnswer>
    ownPrice: () => Reply<OwnTradeList>
    deleteRun: (runId: string) => Reply<{ runId: string }>
  } = {
    reading: () => ({ ok: true, value: initial }),
    history: (ask) => ({ ok: true, value: history(ask) }),
    command: () => ({ ok: false, refusal: REFUSED }),
    ownPrice: () => ({ ok: false, refusal: REFUSED }),
    deleteRun: () => ({ ok: false, refusal: REFUSED }),
  }
  const api: DeskApi = {
    reading() {
      calls.reading += 1
      return Promise.resolve(answers.reading())
    },
    history(ask) {
      asked.push(ask)
      return Promise.resolve(answers.history(ask))
    },
    command: () => Promise.resolve(answers.command()),
    ownPrice: () => Promise.resolve(answers.ownPrice()),
    deleteRun: (runId) => Promise.resolve(answers.deleteRun(runId)),
  }
  const clock = { now: 5_000 }
  interface Timer {
    work: (() => void) | null
    ms: number
    ended: boolean
  }
  /** The steady one, and the one for the moment the bot decides. */
  const timer: Timer = { work: null, ms: 0, ended: false }
  const turnTimer: Timer = { work: null, ms: 0, ended: false }
  const page = { seen: true, shown: null as (() => void) | null }
  const desk = createDesk({
    initial,
    api,
    now: () => clock.now,
    isSeen: () => page.seen,
    onSeen(listener) {
      page.shown = listener
      return () => {
        page.shown = null
      }
    },
    setInterval(work, ms) {
      const started = ms === ASK_AT_TURN_MS ? turnTimer : timer
      started.work = work
      started.ms = ms
      return started
    },
    clearInterval(given) {
      for (const one of [timer, turnTimer]) if (given === one) one.ended = true
    },
  })
  /** Lets everything that was started come to its end. */
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await Promise.resolve()
  }
  const tick = async (ms = ASK_EVERY_MS): Promise<void> => {
    clock.now += ms
    timer.work?.()
    await settle()
  }
  /** The same for the timer that watches for a decision. */
  const watch = async (): Promise<void> => {
    clock.now += ASK_AT_TURN_MS
    turnTimer.work?.()
    await settle()
  }
  return {
    desk,
    api,
    asked,
    calls,
    answers,
    clock,
    timer,
    turnTimer,
    page,
    settle,
    tick,
    watch,
  }
}

/** A reading of a bot that trades the rule on duty, taken so long after 2:22 PM. */
function running(
  secondsPast: number,
  changes: Partial<BotStatus & BotStatusDetails> = {}
): BotReading {
  const from = reading()
  return {
    ...from,
    now: NOW - 30_000 + secondsPast * 1_000,
    control: { ...from.control, enabled: true, plan: defaultPlan() },
    status: from.status && { ...from.status, state: "running", ...changes },
  }
}

/** What the bot made of its turn at 2:22 PM. */
const decided = (changes: Partial<BotTurn> = {}): BotTurn => ({
  ticker: "KXBTC15M-26DEC281430-30",
  openTs: Date.UTC(2026, 11, 28, 19, 15),
  closeTs: Date.UTC(2026, 11, 28, 19, 30),
  turn: NOW - 30_000,
  ts: NOW - 29_800,
  ageMs: 100,
  side: null,
  why: "no signal",
  qty: null,
  limit: null,
  highest: null,
  needed: 100,
  sides: [],
  refused: null,
  ...changes,
})

describe("the page's side of the bot", () => {
  it("starts from what the server read and counts time from when it took over", async () => {
    const { desk, asked, timer, settle } = bench()
    expect(desk.get()).toMatchObject({ heardAt: null, history: null })
    desk.start()
    expect(desk.get().heardAt).toBe(5_000)
    expect(desk.get().busy.check).toBe(true)
    expect(timer.ms).toBe(ASK_EVERY_MS)
    await settle()
    // The first reading of the history comes with the chain check.
    expect(asked).toEqual([{ check: true, run: null, before: null }])
    expect(desk.get().check).toMatchObject({ ok: true })
    expect(desk.get().busy.check).toBe(false)
  })

  it("asks nothing without file storage", async () => {
    const { desk, asked, calls, tick } = bench(reading(0, "memory"))
    desk.start()
    await tick()
    expect(asked).toEqual([])
    expect(calls.reading).toBe(0)
  })

  it("reads the status again while somebody looks, and at once when they come back", async () => {
    const { desk, calls, answers, page, clock, tick, settle } = bench()
    desk.start()
    await settle()
    answers.reading = () => ({ ok: true, value: reading(0) })
    await tick()
    expect(calls.reading).toBe(1)
    expect(desk.get().heardAt).toBe(clock.now)

    page.seen = false
    await tick()
    expect(calls.reading).toBe(1)

    page.seen = true
    page.shown?.()
    await settle()
    expect(calls.reading).toBe(2)
  })

  it("reads the history again when the log has grown, without the check, and not too often", async () => {
    const { desk, asked, answers, tick, settle } = bench()
    desk.start()
    await settle()
    answers.reading = () => ({ ok: true, value: reading(4) })
    await tick()
    // Ten seconds after the first reading of the history is too early.
    expect(asked).toHaveLength(1)
    await tick()
    expect(asked).toHaveLength(2)
    expect(asked[1]).toEqual({ check: false, run: "run-1", before: null })
    // The check that was made stays.
    expect(desk.get().check).toMatchObject({ ok: true })
    await tick(HISTORY_EVERY_MS)
    await tick(HISTORY_EVERY_MS)
    // Nothing new in the log: nothing to read.
    expect(asked).toHaveLength(2)
  })

  it("asks every two seconds while the bot decides, until it has said what came of it", async () => {
    const { desk, calls, answers, settle, watch } = bench(running(1))
    desk.start()
    await settle()
    answers.reading = () => ({ ok: true, value: running(3) })
    await watch()
    expect(calls.reading).toBe(1)
    answers.reading = () => ({
      ok: true,
      value: running(5, { turns: [decided()] }),
    })
    await watch()
    expect(calls.reading).toBe(2)
    await watch()
    expect(calls.reading).toBe(2)
  })

  it("goes on asking until every strategy of a set has said what came of its turn", async () => {
    const leg = (id: string, rule: Rule): PlanLeg => ({
      id,
      rule,
      markets: [{ series: "KXBTC15M", share: 0.5 }],
    })
    // The first one looks all the time and has no turns. The other two decide every minute.
    const { every: _, ...always } = EVERY_MINUTE
    const plan: BotPlan = {
      kind: "set",
      legs: [
        leg("always", always),
        leg("one", EVERY_MINUTE),
        leg("two", EVERY_MINUTE),
      ],
    }
    const withTurns = (secondsPast: number, turns: BotTurn[]): BotReading => {
      const from = running(secondsPast, { turns })
      return { ...from, control: { ...from.control, plan } }
    }
    const { desk, calls, answers, settle, watch } = bench(withTurns(1, []))
    desk.start()
    await settle()
    answers.reading = () => ({
      ok: true,
      value: withTurns(3, [decided({ leg: "one" })]),
    })
    await watch()
    expect(calls.reading).toBe(1)
    answers.reading = () => ({
      ok: true,
      value: withTurns(5, [decided({ leg: "one" }), decided({ leg: "two" })]),
    })
    await watch()
    expect(calls.reading).toBe(2)
    await watch()
    expect(calls.reading).toBe(2)
  })

  it("goes on asking after a decision to buy, because the fill follows", async () => {
    const buy = running(3, { turns: [decided({ side: "yes", why: null })] })
    const { desk, calls, answers, settle, watch } = bench(buy)
    desk.start()
    await settle()
    answers.reading = () => ({ ok: true, value: buy })
    await watch()
    expect(calls.reading).toBe(1)
    answers.reading = () => ({ ok: true, value: running(20) })
    await watch()
    expect(calls.reading).toBe(2)
    // Twenty seconds past the minute the turn is long over.
    await watch()
    expect(calls.reading).toBe(2)
  })

  it("does not watch for a decision of a bot that is off, or while nobody looks", async () => {
    for (const [first, isSeen] of [
      [running(1, { state: "off" }), true],
      [running(1), false],
    ] as const) {
      const { desk, calls, page, settle, watch } = bench(first)
      page.seen = isSeen
      desk.start()
      await settle()
      await watch()
      expect(calls.reading).toBe(0)
    }
  })

  it("reads the history again when a result changed the books and not the log", async () => {
    const { desk, asked, answers, tick, settle } = bench()
    desk.start()
    await settle()
    const settled = reading()
    answers.reading = () => ({
      ok: true,
      value: {
        ...settled,
        status: settled.status && { ...settled.status, pnlTotal: 2_210_000 },
      },
    })
    await tick(HISTORY_EVERY_MS)
    expect(asked).toHaveLength(2)
    await tick(HISTORY_EVERY_MS)
    expect(asked).toHaveLength(2)
  })

  it("asks for the result of a closed market once a minute until it is there", async () => {
    const { desk, asked, answers, tick, settle } = bench()
    const withResult = (ask: HistoryAsk, result: "yes" | null): BotHistory => {
      const trade = tradeOf({
        // Closed at 2:15 PM.
        ticker: "KXBTC15M-26DEC281415-15",
        ts: NOW - 12 * 60_000,
        result,
        yesQty: 500,
        yesValue: 500 * 5_400,
        noQty: 0,
        noValue: 0,
        fees: 90_000,
      })
      const view = {
        trades: tradeStats([trade]),
        orders: {
          sent: 1,
          filled: 1,
          partly: 0,
          unfilled: 0,
          open: 0,
          qty: 500,
          filledQty: 500,
          fillRate: 1,
        },
        recent: [trade],
        parts: [],
      }
      return {
        ...history(ask),
        record: {
          state: "ready",
          mode: "paper",
          all: view,
          run: null,
          every: { all: view, run: null },
          runs: [],
        },
      }
    }
    answers.history = (ask) => ({ ok: true, value: withResult(ask, null) })
    desk.start()
    await settle()
    await tick(HISTORY_EVERY_MS)
    expect(asked).toHaveLength(1)
    await tick(RESULT_EVERY_MS)
    expect(asked).toHaveLength(2)
    answers.history = (ask) => ({ ok: true, value: withResult(ask, "yes") })
    await tick(RESULT_EVERY_MS)
    expect(asked).toHaveLength(3)
    await tick(RESULT_EVERY_MS)
    expect(asked).toHaveLength(3)
  })

  it("keeps what it has and says so when the status cannot be read", async () => {
    const { desk, answers, tick, settle } = bench()
    desk.start()
    await settle()
    answers.reading = () => ({ ok: false, refusal: REFUSED })
    await tick()
    expect(desk.get().reading.status?.state).toBe("off")
    expect(desk.get().readingProblem).toBe(
      "The bot's status could not be read again just now, so what is shown may be out of date. No answer just now."
    )
    answers.reading = () => ({ ok: false, refusal: "offline" })
    await tick()
    expect(desk.get().readingProblem).toContain(
      "The server did not answer. Check your connection."
    )
    answers.reading = () => ({ ok: true, value: reading() })
    await tick()
    expect(desk.get().readingProblem).toBeNull()
  })

  it("says why the history could not be read, and tries again", async () => {
    const { desk, asked, answers, tick, settle } = bench()
    answers.history = () => ({ ok: false, refusal: REFUSED })
    desk.start()
    await settle()
    expect(desk.get()).toMatchObject({
      history: null,
      historyProblem: "No answer just now.",
    })
    answers.history = (ask) => ({ ok: true, value: history(ask) })
    await tick(HISTORY_EVERY_MS)
    expect(asked.at(-1)).toEqual({ check: true, run: null, before: null })
    expect(desk.get()).toMatchObject({ historyProblem: null })
    expect(desk.get().history).not.toBeNull()
  })

  it("shows what a command changed, and says how it went", async () => {
    const { desk, answers, settle, clock } = bench()
    desk.start()
    await settle()
    const armed = reading()
    armed.control = {
      ...armed.control,
      enabled: true,
      armedUntil: NOW + 3_600_000,
    }
    const entry = {
      id: "a",
      ts: NOW,
      userId: "owner",
      command: { kind: "arm" as const, forMs: 3_600_000 },
      outcome: { kind: "done" as const, ts: NOW, revision: 1 },
    }
    answers.command = () => ({
      ok: true,
      value: {
        entry,
        logged: true,
        reading: armed,
        commands: { state: "ready", entries: [entry] },
      },
    })
    clock.now += 700
    expect(await desk.send(entry.command)).toEqual({
      ok: true,
      text: "The bot is started. It may trade until Dec 28, 3:22 PM.",
    })
    expect(desk.get().reading).toBe(armed)
    expect(desk.get().heardAt).toBe(clock.now)
    expect(desk.get().history?.commands).toEqual({
      state: "ready",
      entries: [entry],
    })
  })

  it("says that a command was carried out but not written down", async () => {
    const { desk, answers } = bench()
    answers.command = () => ({
      ok: true,
      value: {
        entry: {
          id: "a",
          ts: NOW,
          userId: "owner",
          command: { kind: "stop" },
          outcome: { kind: "done", ts: NOW, revision: 1 },
        },
        logged: false,
        reading: reading(),
        commands: { state: "unreachable" },
      },
    })
    expect(await desk.send({ kind: "stop" })).toEqual({
      ok: true,
      text: "The bot is told to stop. This could not be written to the list of commands.",
    })
  })

  it.each([
    [true, "It then sells what it holds, for up to 5¢ less than the best bid."],
    [false, "What it holds stays open until the result."],
  ])(
    "says what the bot's commands say about selling after a stop: %s",
    async (flattenOnStop, words) => {
      const { desk, answers } = bench()
      const after = reading()
      answers.command = () => ({
        ok: true,
        value: {
          entry: {
            id: "a",
            ts: NOW,
            userId: "owner",
            command: { kind: "stop", sells: true },
            outcome: { kind: "done", ts: NOW, revision: 1 },
          },
          logged: true,
          reading: { ...after, control: { ...after.control, flattenOnStop } },
          commands: { state: "unreachable" },
        },
      })
      expect((await desk.send({ kind: "stop", sells: true })).text).toBe(
        `The bot is told to stop. ${words}`
      )
    }
  )

  it("passes on why a command was refused, and changes nothing", async () => {
    const { desk, answers } = bench()
    const before = desk.get().reading
    expect(await desk.send({ kind: "stop" })).toEqual({
      ok: false,
      text: "No answer just now.",
    })
    answers.command = () => ({ ok: false, refusal: "offline" })
    expect(await desk.send({ kind: "stop" })).toEqual({
      ok: false,
      text: "The server did not answer. Check your connection.",
    })
    expect(desk.get().reading).toBe(before)
  })

  it("knows the bot as it stands from the refusal, so that the next press is asked about that plan", async () => {
    const { desk, answers, clock } = bench()
    const from = reading()
    // The paper run was started elsewhere after this page had read the bot.
    const botNow: BotReading = {
      ...{ ...from, now: NOW + 4_000 },
      control: {
        ...from.control,
        plan: PAPER_RUN_PLAN,
        money: paperRunMoney(NOW),
      },
    }
    const text = "The strategies of this bot have changed."
    answers.command = () => ({
      ok: false,
      refusal: { reason: "plan_changed", error: text, botNow },
    })
    const ends = (): boolean =>
      planEditLines(desk.get().reading).some((line) =>
        line.startsWith("This ends the paper run")
      )
    expect(ends()).toBe(false)
    clock.now += 700
    expect(
      await desk.send({ kind: "assign_set", legs: [], onPlan: "none" })
    ).toEqual({ ok: false, text, botNow })
    // No poll in between: the lines of the editor and the plan it opens on are right at once.
    expect(desk.get()).toMatchObject({ reading: botNow, heardAt: clock.now })
    expect(ends()).toBe(true)
  })

  it("adds older orders below, each order once, and keeps them when the newest are read again", async () => {
    const { desk, asked, answers, tick, settle } = bench()
    answers.history = (ask) => ({
      ok: true,
      value: history(
        ask,
        ask.before === "page-2"
          ? ordersOf([3, 2, 1], null)
          : ordersOf([5, 4, 3], "page-2")
      ),
    })
    desk.start()
    await settle()
    await desk.showOlder()
    expect(asked.at(-1)).toEqual({
      check: false,
      run: "run-1",
      before: "page-2",
    })
    const numbers = (): string[] => {
      const { history: read } = desk.get()
      return read?.orders.state === "ready"
        ? read.orders.orders.map(({ clientId }) => clientId)
        : []
    }
    expect(numbers()).toEqual([5, 4, 3, 2, 1].map((n) => `run-1-${n}`))
    expect(desk.get().history?.orders).toMatchObject({ older: null })

    // A new order arrives, and the newest page is read again.
    answers.reading = () => ({ ok: true, value: reading(7) })
    answers.history = (ask) => ({
      ok: true,
      value: history(ask, ordersOf([6, 5, 4], "page-2b")),
    })
    await tick(HISTORY_EVERY_MS)
    expect(numbers()).toEqual([6, 5, 4, 3, 2, 1].map((n) => `run-1-${n}`))
    expect(desk.get().history?.orders).toMatchObject({ older: null })
  })

  it("lists another run from its newest order", async () => {
    const { desk, asked, answers, settle } = bench()
    desk.start()
    await settle()
    answers.history = (ask) => ({
      ok: true,
      value: history(ask, ordersOf([9], null, "run-0")),
    })
    await desk.showRun("run-0")
    expect(asked.at(-1)).toEqual({ check: false, run: "run-0", before: null })
    expect(desk.get().history?.orders).toMatchObject({
      runId: "run-0",
      orders: [{ clientId: "run-1-9" }],
    })
    expect(desk.get().busy.run).toBe(false)
  })

  it("checks the chain again when asked", async () => {
    const { desk, asked, settle } = bench()
    desk.start()
    await settle()
    await desk.checkLog()
    expect(asked.at(-1)).toEqual({ check: true, run: "run-1", before: null })
    await desk.checkLog("start")
    expect(asked.at(-1)).toEqual({ check: "all", run: "run-1", before: null })
  })

  it("asks for a decision when it is woken, also while nobody looks, and not in between", async () => {
    const { desk, calls, page, settle } = bench(running(1))
    desk.start()
    await settle()
    page.seen = false
    const before = calls.reading
    desk.watch()
    await settle()
    expect(calls.reading).toBe(before + 1)
    const quiet = bench(running(30))
    quiet.desk.start()
    await quiet.settle()
    const asked = quiet.calls.reading
    quiet.desk.watch()
    await quiet.settle()
    expect(quiet.calls.reading).toBe(asked)
  })

  it("shows the price that the owner paid as soon as it is saved", async () => {
    const { desk, answers, settle } = bench()
    desk.start()
    await settle()
    const price = {
      ticker: "KXBTC15M-26DEC281430-30",
      side: "yes" as const,
      price: 5_400,
    }
    expect(await desk.ownPrice(price)).toEqual({
      ok: false,
      text: REFUSED.error,
    })
    expect(desk.get().history?.own).toEqual({ state: "ready", trades: [] })
    const own: OwnTradeList = {
      state: "ready",
      trades: [{ ...price, ts: NOW }],
    }
    answers.ownPrice = () => ({ ok: true, value: own })
    expect(await desk.ownPrice(price)).toEqual({
      ok: true,
      text: "Your price is saved.",
    })
    expect(desk.get().history?.own).toEqual(own)
  })

  it("reads the history again without a run that was deleted", async () => {
    const { desk, asked, answers, settle } = bench()
    desk.start()
    await settle()
    const before = asked.length
    expect(await desk.deleteRun("run-1")).toEqual({
      ok: false,
      text: REFUSED.error,
    })
    expect(asked).toHaveLength(before)
    answers.deleteRun = (runId) => ({ ok: true, value: { runId } })
    expect(await desk.deleteRun("run-1")).toEqual({
      ok: true,
      text: "The run is deleted.",
    })
    expect(asked.slice(before)).toEqual([
      { check: false, run: null, before: null },
    ])
  })

  const numbersOn = ({
    get,
  }: Pick<ReturnType<typeof createDesk>, "get">): number[] => {
    const orders = get().history?.orders
    return orders?.state === "ready"
      ? orders.orders.map(({ clientId }) => Number(clientId.split("-")[2]))
      : []
  }

  it.each([
    ["one page", false],
    ["two pages", true],
  ])(
    "starts the list again when %s of it do not meet the newest orders",
    async (_shown, hasOlder) => {
      const { desk, answers, tick, settle } = bench()
      const pages: Record<string, OrderHistory> = {
        first: ordersOf([4, 3], "c3"),
        c3: ordersOf([2, 1], null),
        fresh: ordersOf([9, 8], "c8"),
        c8: ordersOf([7, 6, 5, 4], "c4"),
      }
      let newest = "first"
      answers.history = (ask) => ({
        ok: true,
        value: history(ask, pages[ask.before ?? newest]),
      })
      desk.start()
      await settle()
      if (hasOlder) await desk.showOlder()
      // More orders came in than a page holds while nobody looked.
      newest = "fresh"
      answers.reading = () => ({ ok: true, value: reading(7) })
      await tick(HISTORY_EVERY_MS)
      expect(numbersOn(desk)).toEqual([9, 8])
      await desk.showOlder()
      expect(numbersOn(desk)).toEqual([9, 8, 7, 6, 5, 4])
      expect(desk.get().history?.orders).toMatchObject({ older: "c4" })
    }
  )

  describe("while an answer is on its way", () => {
    /** Holds the next answers of one question until the test lets them go. */
    function hold<Ask extends unknown[], T>(
      answer: (...ask: Ask) => Reply<T>
    ): { ask: (...ask: Ask) => Promise<Reply<T>>; letGo: () => void } {
      const waiting: (() => void)[] = []
      return {
        ask: (...ask) => {
          // What the server knows is what it knew when it was asked.
          const known = answer(...ask)
          return new Promise((resolve) => waiting.push(() => resolve(known)))
        },
        letGo: () => waiting.shift()?.(),
      }
    }
    const recordOf = (...ids: string[]) =>
      ({
        state: "ready",
        runs: ids.map((id) => ({ id })),
      }) as unknown as NonNullable<BotHistory["record"]>
    const runsOn = (desk: ReturnType<typeof createDesk>): string[] => {
      const record = desk.get().history?.record
      return record?.state === "ready" ? record.runs.map(({ id }) => id) : []
    }
    /** A desk with a history, on which a read by itself is under way. */
    async function whileReading() {
      const one = bench()
      one.desk.start()
      await one.settle()
      const held = hold(one.answers.history)
      one.api.history = (ask) => {
        one.asked.push(ask)
        return held.ask(ask)
      }
      return { ...one, held }
    }

    it("shows the run that was chosen once the read under way has ended", async () => {
      const { desk, asked, answers, held, tick, settle } = await whileReading()
      answers.reading = () => ({ ok: true, value: reading(4) })
      await tick(HISTORY_EVERY_MS)
      const before = asked.length
      const chosen = desk.showRun("run-0")
      await settle()
      expect(asked).toHaveLength(before)
      expect(desk.get().busy.run).toBe(true)
      held.letGo()
      await settle()
      expect(asked.at(-1)).toMatchObject({ run: "run-0" })
      held.letGo()
      await chosen
      expect(asked).toHaveLength(before + 1)
      expect(desk.get().busy.run).toBe(false)
    })

    it("proves the log once the read under way has ended", async () => {
      const { desk, asked, answers, held, tick, settle } = await whileReading()
      answers.reading = () => ({ ok: true, value: reading(4) })
      await tick(HISTORY_EVERY_MS)
      const checked = desk.checkLog("start")
      expect(desk.get().busy.check).toBe(true)
      held.letGo()
      await settle()
      expect(asked.at(-1)).toMatchObject({ check: "all" })
      expect(desk.get().busy.check).toBe(true)
      held.letGo()
      await checked
      expect(desk.get().busy.check).toBe(false)
    })

    it("does not bring back a run that was deleted, and reads again without it", async () => {
      const one = bench()
      one.answers.history = (ask) => ({
        ok: true,
        value: { ...history(ask), record: recordOf("new", "old") },
      })
      one.answers.deleteRun = (runId) => ({ ok: true, value: { runId } })
      one.desk.start()
      await one.settle()
      const held = hold(one.answers.history)
      one.api.history = (ask) => {
        one.asked.push(ask)
        return held.ask(ask)
      }
      one.answers.reading = () => ({ ok: true, value: reading(4) })
      await one.tick(HISTORY_EVERY_MS)
      const before = one.asked.length
      expect((await one.desk.deleteRun("old")).ok).toBe(true)
      expect(runsOn(one.desk)).toEqual(["new"])
      held.letGo()
      await one.settle()
      expect(runsOn(one.desk)).toEqual(["new"])
      expect(one.asked).toHaveLength(before + 1)
    })

    const stopped = (): CommandAnswer => {
      const entry = {
        id: "stop",
        ts: NOW,
        userId: "owner",
        command: { kind: "stop" as const },
        outcome: { kind: "done" as const, ts: NOW, revision: 1 },
      }
      return {
        entry,
        logged: true,
        reading: reading(9),
        commands: { state: "ready", entries: [entry] },
      }
    }

    it("keeps a command that the history does not know yet, and reads it again", async () => {
      const { desk, asked, answers, held, tick, settle } = await whileReading()
      answers.reading = () => ({ ok: true, value: reading(9) })
      answers.command = () => ({ ok: true, value: stopped() })
      await tick(HISTORY_EVERY_MS)
      await desk.send({ kind: "stop" })
      held.letGo()
      await settle()
      expect(desk.get().history?.commands).toMatchObject({
        entries: [{ id: "stop" }],
      })
      const before = asked.length
      await tick(HISTORY_EVERY_MS)
      expect(asked).toHaveLength(before + 1)
    })

    it("does not put a status from before a command back over the newer one", async () => {
      const { desk, api, answers, tick, settle } = bench()
      desk.start()
      await settle()
      const held = hold(() => ({ ok: true, value: reading(1) }) as const)
      api.reading = () => held.ask()
      answers.command = () => ({ ok: true, value: stopped() })
      await tick()
      await desk.send({ kind: "stop" })
      held.letGo()
      await settle()
      expect(desk.get().reading.status?.signals.seq).toBe(9)
    })
  })

  it("asks at once when the page comes back, and shows a newer reading that came with it", async () => {
    const { desk, calls, clock, settle } = bench()
    const leave = desk.start()
    await settle()
    leave()
    expect(calls.reading).toBe(0)
    clock.now += 300_000
    const newer = { ...reading(3), now: NOW + 300_000 }
    desk.take(newer)
    expect(desk.get()).toMatchObject({ reading: newer, heardAt: clock.now })
    desk.take(reading(1))
    expect(desk.get().reading).toBe(newer)
    desk.start()
    await settle()
    expect(calls.reading).toBe(1)
  })

  it("stops asking when the page is left", async () => {
    const { desk, calls, timer, turnTimer, page, tick, settle } = bench()
    const stop = desk.start()
    await settle()
    stop()
    expect(timer.ended).toBe(true)
    expect(turnTimer.ended).toBe(true)
    expect(page.shown).toBeNull()
    await tick()
    expect(calls.reading).toBe(0)
  })
})

describe("a choice of contracts", () => {
  const CRYPTO = { class: ["crypto"], asset: [], kind: [] }
  const EURO = { class: [], asset: ["EURUSD"], kind: [] }
  const EVERY = { class: [], asset: [], kind: [] }

  it("reads the history again for it, and for every contract once it is taken back", async () => {
    const { desk, asked, answers, settle } = bench()
    answers.history = (ask) => ({
      ok: true,
      value: history(ask, ordersOf([ask.choice ? 1 : 2], "9")),
    })
    desk.start()
    await settle()
    desk.choose(EVERY)
    await settle()
    // Nothing changed, so nothing is asked.
    expect(asked).toHaveLength(1)

    desk.choose(CRYPTO)
    // What is on the page is about other contracts, and is gone at once.
    expect(desk.get().history).toBeNull()
    await settle()
    expect(asked[1]).toEqual({
      check: false,
      run: "run-1",
      before: null,
      choice: CRYPTO,
    })
    await desk.showOlder()
    expect(asked[2]).toMatchObject({ before: "9", choice: CRYPTO })

    desk.choose(EVERY)
    await settle()
    expect(asked[3]).toEqual({ check: false, run: "run-1", before: null })
  })

  it("asks for it from the first reading on, when the page opens with it", async () => {
    const { desk, asked, settle } = bench()
    desk.choose(CRYPTO)
    desk.start()
    await settle()
    expect(asked).toEqual([
      { check: true, run: null, before: null, choice: CRYPTO },
    ])
  })

  it("drops the answer about a choice that was changed while it was read", async () => {
    const { desk, asked, answers, settle } = bench()
    desk.start()
    await settle()
    answers.history = (ask) => ({
      ok: true,
      value: history(ask, ordersOf([ask.choice === EURO ? 5 : 4], null)),
    })
    const seen: unknown[] = []
    desk.subscribe(() => {
      const orders = desk.get().history?.orders
      if (orders?.state === "ready") seen.push(orders.orders[0]?.clientId)
    })
    desk.choose(CRYPTO)
    desk.choose(EURO)
    await settle()
    expect(asked.map(({ choice }) => choice)).toEqual([undefined, CRYPTO, EURO])
    expect(new Set(seen)).toEqual(new Set(["run-1-5"]))
    // The second press came before the first answer, and still asks about the same run.
    expect(asked.map(({ run }) => run)).toEqual([null, "run-1", "run-1"])
  })

  it.each([
    ["while it is being opened", false],
    ["once it is on the page", true],
  ])("stays with the run that was opened, chosen %s", async (_, isRead) => {
    const { desk, asked, answers, settle } = bench()
    desk.start()
    await settle()
    answers.history = (ask) => ({
      ok: true,
      value: history(ask, ordersOf([9], null, ask.run ?? "run-1")),
    })
    const opened = desk.showRun("run-0")
    if (isRead) await opened
    desk.choose(CRYPTO)
    desk.choose(EURO)
    await opened
    await settle()
    expect(asked.slice(1).map(({ run }) => run)).not.toContain("run-1")
    expect(asked.slice(1).map(({ run }) => run)).not.toContain(null)
    expect(asked.at(-1)).toMatchObject({ run: "run-0", choice: EURO })
    expect(desk.get().history?.orders).toMatchObject({ runId: "run-0" })
  })

  it("keeps the result of a check that was made while the choice changed", async () => {
    const { desk, answers, settle } = bench()
    desk.start()
    await settle()
    answers.history = (ask) => {
      const value = history(ask)
      if (value.check) value.check.count = 7
      return { ok: true, value }
    }
    const checked = desk.checkLog("start")
    desk.choose(CRYPTO)
    await checked
    await settle()
    expect(desk.get().check?.count).toBe(7)
    expect(desk.get().busy.check).toBe(false)
  })

  it("makes a check again that failed while the choice changed, after the read for the choice", async () => {
    const { desk, asked, answers, settle } = bench()
    desk.start()
    await settle()
    answers.history = (ask) =>
      ask.check && !ask.choice
        ? { ok: false, refusal: REFUSED }
        : { ok: true, value: history(ask) }
    const checked = desk.checkLog("start")
    desk.choose(CRYPTO)
    await checked
    await settle()
    expect(asked.slice(1).map(({ check }) => check)).toEqual([
      "all",
      false,
      "all",
    ])
    expect(desk.get().history).not.toBeNull()
  })
})

describe("the page's way to the server", () => {
  const sent: { url: string; init: RequestInit | undefined }[] = []
  const api = (respond: () => Promise<Response>) =>
    createApi((input, init) => {
      sent.push({ url: String(input), init })
      return respond()
    }, "real")

  it("asks for the status, the history and a command where the server has them", async () => {
    sent.length = 0
    const server = api(() => Promise.resolve(Response.json({ fine: true })))
    await server.reading()
    await server.history({ check: false, run: null, before: null })
    await server.history({ check: true, run: "run 1", before: "abc" })
    await server.history({ check: "all", run: null, before: null })
    await server.command({ kind: "stop" })
    expect(sent.map(({ url }) => url)).toEqual([
      `${PATHS.reading}?bot=real`,
      `${PATHS.history}?bot=real`,
      `${PATHS.history}?check=1&run=run+1&before=abc&bot=real`,
      `${PATHS.history}?check=all&bot=real`,
      `${PATHS.commands}?bot=real`,
    ])

    expect(sent[4]?.init).toMatchObject({
      method: "POST",
      body: '{"kind":"stop"}',
    })
    for (const { init } of sent) expect(init?.cache).toBe("no-store")

    sent.length = 0
    await server.history({
      ...{ check: false, run: null, before: null },
      choice: { class: ["crypto"], asset: ["BTC", "ETH"], kind: [] },
    })
    expect(sent[0]?.url).toBe(
      `${PATHS.history}?class=crypto&asset=BTC%2CETH&bot=real`
    )
  })

  it("passes on the server's own words when it says no", async () => {
    const server = api(() =>
      Promise.resolve(Response.json(REFUSED, { status: 503 }))
    )
    expect(await server.reading()).toEqual({ ok: false, refusal: REFUSED })
  })

  it("has words of its own when the answer is not the server's", async () => {
    const server = api(() =>
      Promise.resolve(new Response("<html>Bad gateway</html>", { status: 502 }))
    )
    expect(await server.reading()).toEqual({
      ok: false,
      refusal: {
        reason: "unreachable",
        error: "The server could not answer (502). Try again in a moment.",
      },
    })
  })

  it("says offline when nothing came back at all", async () => {
    const server = api(() => Promise.reject(new TypeError("Failed to fetch")))
    expect(await server.command({ kind: "stop" })).toEqual({
      ok: false,
      refusal: "offline",
    })
  })
})

it("says when an assigned strategy is traded", () => {
  // The commands hold the strategy that the command assigned.
  const from = reading()
  const control = { ...from.control, plan: planFor(EVERY_MINUTE) }
  const words = (changes: Partial<BotReading>) =>
    doneWords(
      { kind: "assign", strategy: "version:learned-odds@2" },
      {
        reading: { ...from, control, ...changes },
        entry: {
          id: "1",
          ts: NOW,
          userId: "owner",
          command: { kind: "assign", strategy: "version:learned-odds@2" },
          outcome: { kind: "done", ts: NOW, revision: 1 },
        },
        logged: true,
        commands: { state: "ready", entries: [] },
      }
    )
  const { status } = reading()
  const permission = { ok: true } as const
  expect(words({})).toBe(
    "Learned odds 2: every minute is assigned. The next start trades it."
  )
  expect(
    words({ permission, status: status && { ...status, openEnds: true } })
  ).toBe(
    "Learned odds 2: every minute is assigned. The bot changes over within seconds."
  )
  // A bot from before strategies could change ends its run instead.
  expect(words({ permission })).toBe(
    "Learned odds 2: every minute is assigned. The bot ends its run, and trades it once you start it again."
  )
})
