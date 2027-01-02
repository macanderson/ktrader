import {
  type BotAccounts,
  type BotPlan,
  type BotStatus,
  DEFAULT_EDGE,
  DEFAULT_LIMITS,
  DEFAULT_MONEY,
  defaultPlan,
  PAPER_LIMITS,
  planFor,
  type Order,
  REAL_LIMITS,
  REAL_MONEY,
  type Rule,
  ruleChecksum,
  type SignalEntry,
  type SignalLine,
} from "@ktrader/core"
import {
  PAPER_RUN_LIMITS,
  PAPER_RUN_PLAN,
  paperRunMoney,
} from "@ktrader/core/go-live/paper-run"
import { addBot } from "@ktrader/core/bots/list"
import { planKey } from "@ktrader/core/plan-key"
import type { BotRelease } from "@ktrader/core/release"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { LEARNED_ODDS } from "@ktrader/core/rules/learned-odds"
import {
  BEST_SETUPS,
  findVersion,
  STRATEGY_VERSIONS,
} from "@ktrader/core/strategy/catalog"
import { ENGINE_VERSION, engineNeeded } from "@ktrader/core/strategy/version"
import {
  appendSignals,
  assignRule,
  chainSignal,
  changeBotList,
  changeBotControl,
  changeBotRelease,
  type Db,
  type DocumentStore,
  memoryStore,
  NO_SIGNALS,
  notePayouts,
  readBotControl,
  saveBotHistory,
  saveRule,
  setBotPlan,
  startPaperRun,
  type Viewer,
  writeBotStatus,
} from "@ktrader/db"
import { saveBooksCheck } from "@ktrader/db/books-check"
import { ensureSchema } from "@ktrader/db/client"
import { MIGRATIONS } from "@ktrader/db/migrations"
import { copyPayouts } from "@ktrader/db/payouts"
import { addTenant } from "@ktrader/db/testing/accounts"
import { openTestDatabase } from "@ktrader/db/testing/database"
import { describe, expect, it } from "vitest"

import type { BotCommand, BotHistory, BotReading } from "../../bot/api"
import { setupWords } from "../../bot/setup-words"
import { LIMIT_FIELDS } from "../../bot/limits"
import {
  addLeg,
  editOf,
  keptRef,
  madeFor,
  parseEdit,
  type SetLeg,
  withPercent,
  withStrategy,
} from "../../bot/plan-set"
import { lostOrders } from "../../bot/reading"
import { planOfSetup } from "../../bot/setups"
import type { BotOwner } from "../../bot/side"
import {
  checkWords,
  commandWords,
  headline,
  isSilent,
  oldForStrategy,
  type Reported,
} from "../../bot/words"
import { moveTo } from "../../bot/release"
import { commandRecord, readCommands } from "./audit"
import {
  BOOK_DAYS_LISTED,
  type BotTools,
  LOG_LINES,
  NEWEST_CHANGES,
  readBot,
  readHistory,
  saveOwnPrice,
  sendCommand,
} from "./service"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const NOW = Date.UTC(2026, 11, 28, 19, 22, 30)

const owner: Viewer = { userId: "owner", role: "owner" }
const member: Viewer = {
  userId: "someone",
  role: "member",
  accountId: "someones",
}
/** The same owner, about the bot with real money. */
const REAL: BotOwner = { ...owner, side: "real" }

/** File storage in this process that the page takes for a Blob store. */
const blobStore = (): DocumentStore => ({ ...memoryStore(), kind: "blob" })

/** The same, with every call about a document that `breaks` names refused. */
function breaking(
  store: DocumentStore,
  breaks: (name: string) => boolean
): DocumentStore {
  const guard = <T>(name: string, work: () => Promise<T>): Promise<T> =>
    breaks(name) ? Promise.reject(new Error("no answer")) : work()
  return {
    kind: store.kind,
    read: (name) => guard(name, () => store.read(name)),
    write: (name, body) => guard(name, () => store.write(name, body)),
    compareAndSwap: (name, body, expected) =>
      guard(name, () => store.compareAndSwap(name, body, expected)),
    list: (prefix, cursor) => guard(prefix, () => store.list(prefix, cursor)),
    remove: (names) => store.remove(names),
  }
}

interface Bench extends BotTools {
  clock: { now: number }
}

function bench(
  viewer: BotOwner = owner,
  store: DocumentStore = blobStore(),
  db: Db | null = null
): Bench {
  const clock = { now: NOW }
  let ids = 0
  return {
    clock,
    sample: null,
    viewer,
    caller: "person",
    store,
    openDb: () => Promise.resolve(db),
    commit: "a".repeat(40),
    now: () => clock.now,
    newId: () => `command-${++ids}`,
  }
}

const STATUS: BotStatus = {
  runId: "run-1",
  heartbeatTs: NOW - 3 * SECOND,
  revision: 0,
  mode: "paper",
  state: "running",
  stopReason: null,
  note: "Trading on paper money.",
  limits: DEFAULT_LIMITS,
  cash: 992_050_000,
  atRisk: 3_870_000,
  pnlToday: -4_250_000,
  pnlTotal: -4_250_000,
  feesTotal: 610_000,
  drawdown: 6_460_000,
  openOrders: [],
  positions: [],
  armedUntil: 0,
  rule: { checksum: ruleChecksum(defaultPlan().rule), counted: false },
  shift: {
    holder: "shift-1",
    startedTs: NOW - 12 * MINUTE,
    endsTs: null,
    leaseUntil: NOW + 87 * SECOND,
  },
  signals: NO_SIGNALS,
  problem: null,
}

/** A bot that knows money settings. */
const REPORT = { ...STATUS, money: null }

/** The bot with real money, off and waiting for its first start. */
const REAL_BOT = {
  ...REPORT,
  runId: null,
  mode: "live" as const,
  state: "off" as const,
  openEnds: true,
}

/** A bot that says which paper account it trades with, as the paper run needs. */
const TODAY = { ...REPORT, paperOpenedTs: 0, paperRecord: null }
const START: BotCommand = { kind: "paper_run", starts: true }
/** The button of a setup. */
const OVER = {
  kind: "start_over",
  strategy: "version:learned-odds@5",
} as const satisfies BotCommand
/** Two strategies side by side that every engine can trade. */
const TWO: SetLeg[] = [
  {
    id: "btc",
    strategy: "version:learned-odds@5",
    markets: [{ series: "KXBTC15M", share: 1 }],
  },
  {
    id: "eth",
    strategy: "version:learned-odds@5",
    markets: [{ series: "KXETH15M", share: 0.25 }],
  },
]

const COMMANDS: BotCommand[] = [
  { kind: "arm", forMs: 4 * HOUR },
  { kind: "stop" },
  { kind: "limits", limits: { ...DEFAULT_LIMITS, maxDailyLoss: 10_000_000 } },
  {
    kind: "money",
    money: {
      bankroll: 5_000_000_000,
      sizing: { kind: "kelly", fraction: 0.5 },
      minTrade: 25_000_000,
      maxTrade: null,
    },
    limits: { ...DEFAULT_LIMITS, maxDailyLoss: 500_000_000 },
    newAccount: false,
  },
]

const LOST: Order = {
  clientId: "run-1-lost-1",
  orderId: null,
  ticker: "KXBTC15M-26DEC281415-15",
  book: "bid",
  price: 5_400,
  qty: 100,
  tif: "ioc",
  postOnly: false,
  reduceOnly: false,
  expiresTs: NOW - 5 * MINUTE,
  reason: "The combined odds beat the price by 3.1¢ after the fee",
  status: "unknown",
  filledQty: 0,
  avgPrice: null,
  fees: 0,
  createdTs: NOW - 5 * MINUTE - 3 * SECOND,
  updatedTs: NOW - 5 * MINUTE,
  error: null,
}
/** Not the one that a bot trades by itself. */
const FAVORITES = findVersion("learned-odds@4")?.rule ?? LEARNED_ODDS
const ASSIGN: BotCommand = {
  kind: "assign",
  strategy: "version:learned-odds@4",
}
const CLEAR: BotCommand = { kind: "clear", clientId: LOST.clientId }

/** A bot that stopped over an order that nobody can find. */
const STUCK: BotStatus = {
  ...STATUS,
  state: "halted",
  stopReason: "unknown_order",
  note: `It cannot be found out what became of an order on ${LOST.ticker}.`,
  openOrders: [LOST],
}

/** What the server sent, as a browser has it. */
const onPage = <T>(sent: T): T => JSON.parse(JSON.stringify(sent)) as T

/** What the answer said, or the test fails with why it said no. */
function valueOf<T>(
  answer: { ok: true; value: T } | { ok: false; refusal: { error: string } }
): T {
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value
}

const reported = (reading: BotReading): Reported => {
  if (reading.status === null) throw new Error("There is no status.")
  return { ...reading, status: reading.status }
}

const entriesOf = async ({ store, viewer }: BotTools) => {
  const list = await readCommands(store, viewer, 50)
  if (list.state !== "ready") throw new Error("The list cannot be read.")
  return list.entries
}

describe("reading the bot", () => {
  it("is refused without permission", async () => {
    const tools = bench(member)
    await writeBotStatus(tools.store, member, STATUS)
    const answer = await readBot(tools)
    expect(answer).toMatchObject({
      ok: false,
      status: 403,
      refusal: { reason: "not_allowed" },
    })
  })

  it("says which storage it read, and reads a missing bot as off", async () => {
    const reading = valueOf(await readBot(bench(owner, memoryStore())))
    expect(reading).toMatchObject({
      storage: "memory",
      commit: "a".repeat(40),
      controlProblem: "missing",
      status: null,
      statusUnreachable: false,
      silentAfter: null,
      stops: null,
      now: NOW,
    })
    expect(reading.control.enabled).toBe(false)
    expect(reading.permission.ok).toBe(false)
  })

  it("passes on the status with the distance to each stop, counted in core", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, STATUS)
    const reading = valueOf(await readBot(tools))
    expect(reading.status).toEqual(STATUS)
    expect(reading.stops).toEqual([
      { stop: "daily_loss", limit: 25_000_000, left: 20_750_000 },
      { stop: "total_loss", limit: 100_000_000, left: 95_750_000 },
      { stop: "drawdown", limit: 100_000_000, left: 93_540_000 },
    ])
  })

  it("calls a bot silent once its last sign of life is older than a minute", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, STATUS)
    const fresh = valueOf(await readBot(tools))
    expect(fresh.silentAfter).toBe(STATUS.heartbeatTs + MINUTE)
    expect(isSilent(fresh, NOW)).toBe(false)
    expect(headline(reported(fresh), NOW).word).toBe("Running")
    // The page counts on from the reading: a minute after the heartbeat is still fine.
    expect(isSilent(fresh, STATUS.heartbeatTs + MINUTE)).toBe(false)
    expect(isSilent(fresh, STATUS.heartbeatTs + MINUTE + 1)).toBe(true)

    await writeBotStatus(tools.store, owner, {
      ...STATUS,
      heartbeatTs: NOW - 4 * MINUTE,
    })
    const stale = valueOf(await readBot(tools))
    expect(isSilent(stale, NOW)).toBe(true)
    const said = headline(reported(stale), NOW)
    expect(said).toMatchObject({ word: "Not running", silent: true })
    expect(said.lines[0]).toBe(
      "The bot is not running. Its last sign of life was 4 min ago, and a bot that runs gives one at least every 30 seconds."
    )
  })

  it("shows the bot with real money and the one on paper apart", async () => {
    const paper = bench()
    const real = { ...paper, viewer: REAL }
    await writeBotStatus(paper.store, owner, STATUS)
    const live: BotStatus = { ...STATUS, mode: "live", runId: "l-1", cash: 1 }
    await writeBotStatus(real.store, REAL, live)
    expect(valueOf(await readBot(paper))).toMatchObject({
      side: "paper",
      status: STATUS,
    })
    const reading = valueOf(await readBot(real))
    expect(reading).toMatchObject({ side: "real", status: live })
    expect(headline(reported(reading), NOW).word).toBe("Running")
  })

  it("shows a bot whose saved books cannot be read as stopped, with the last numbers it knew", async () => {
    const tools = bench()
    const problem =
      'The saved books have no "peak". The bot does not trade on books it cannot read.'
    await writeBotStatus(tools.store, owner, {
      ...STATUS,
      state: "halted",
      note: problem,
      problem,
    })
    const reading = valueOf(await readBot(tools))
    const said = headline(reported(reading), NOW)
    expect(said).toMatchObject({ word: "Stopped itself", trouble: true })
    expect(said.lines).toEqual([
      problem,
      "It trades again only after you have looked into this and started it again. The numbers below are the last ones it knew.",
      "The bot is switched off.",
    ])
    expect(reading.status?.pnlToday).toBe(STATUS.pnlToday)
    expect(reading.stops?.[0]?.left).toBe(20_750_000)
  })

  it("answers when file storage does not, and says so", async () => {
    const tools = bench(
      owner,
      breaking(blobStore(), () => true)
    )
    const reading = valueOf(await readBot(tools))
    expect(reading).toMatchObject({
      controlProblem: "unreachable",
      status: null,
      statusUnreachable: true,
    })
  })
})

describe("a command", () => {
  it.each([...COMMANDS, ASSIGN, CLEAR, START])(
    "$kind is refused without permission, and nothing is written",
    async (command) => {
      const tools = bench(member)
      const answer = await sendCommand(tools, command)
      expect(answer).toMatchObject({
        ok: false,
        status: 403,
        refusal: { reason: "not_allowed" },
      })
      const { documents } = await tools.store.list("", null)
      expect(documents).toEqual([])
    }
  )

  it("arm switches the bot on for the time asked, on the rule on duty", async () => {
    const tools = bench()
    const answer = valueOf(
      await sendCommand(tools, { kind: "arm", forMs: 4 * HOUR })
    )
    const { control, problem } = await readBotControl(tools.store, owner)
    expect(problem).toBeNull()
    expect(control).toMatchObject({
      enabled: true,
      mode: "paper",
      armedTs: NOW,
      armedUntil: NOW + 4 * HOUR,
      plan: defaultPlan(),
    })
    expect(answer.logged).toBe(true)
    expect(answer.reading.control).toEqual(control)
    expect(answer.reading.permission).toEqual({ ok: true })
    expect(answer.entry).toEqual({
      id: "command-1",
      ts: NOW,
      userId: "owner",
      command: { kind: "arm", forMs: 4 * HOUR },
      outcome: { kind: "done", ts: NOW, revision: control.revision },
    })
  })

  it("stop now switches the bot off", async () => {
    const tools = bench()
    valueOf(await sendCommand(tools, { kind: "arm", forMs: HOUR }))
    tools.clock.now += MINUTE
    const answer = valueOf(await sendCommand(tools, { kind: "stop" }))
    expect(answer.reading.control.enabled).toBe(false)
    expect(answer.reading.permission).toMatchObject({
      ok: false,
      reason: "The bot is switched off.",
    })
  })

  it.each([true, false])(
    "stop now writes down whether it sells: %s",
    async (sells) => {
      const tools = bench()
      await writeBotStatus(tools.store, owner, STATUS)
      valueOf(await sendCommand(tools, { kind: "arm", forMs: HOUR }))
      tools.clock.now += MINUTE
      const answer = valueOf(await sendCommand(tools, { kind: "stop", sells }))
      expect(answer.reading.control).toMatchObject({
        enabled: false,
        flattenOnStop: sells,
      })
      expect(answer.entry.command).toEqual({ kind: "stop", sells })
    }
  )

  it("stop now does not wait for a status that does not come", async () => {
    const store = blobStore()
    let silent = false
    const tools = bench(owner, {
      ...store,
      read: (name) => {
        if (!silent || !name.endsWith("status.json")) return store.read(name)
        // Only the read before the stop: the answer to the page reads it again.
        silent = false
        return new Promise(() => undefined)
      },
    })
    await writeBotStatus(tools.store, owner, STATUS)
    valueOf(await sendCommand(tools, { kind: "arm", forMs: HOUR }))
    silent = true
    const answer = valueOf(
      await sendCommand(tools, { kind: "stop", sells: true })
    )
    expect(silent).toBe(false)
    expect(answer.reading.control).toMatchObject({
      enabled: false,
      flattenOnStop: false,
    })
  })

  it("stop now is carried out whatever is sent as the choice", async () => {
    const tools = bench()
    valueOf(await sendCommand(tools, { kind: "arm", forMs: HOUR }))
    const answer = valueOf(
      await sendCommand(tools, { kind: "stop", sells: "yes" })
    )
    expect(answer.entry.command).toEqual({ kind: "stop" })
    expect(answer.reading.control).toMatchObject({
      enabled: false,
      flattenOnStop: false,
    })
  })

  it.each(["demo", "live"] as const)(
    "stop now stops a bot on %s and does not let it be told to sell",
    async (mode) => {
      // Told to trade there, and still there after the plan went back to paper.
      for (const planned of [mode, "paper"] as const) {
        const tools = bench()
        await setBotPlan(tools.store, owner, NOW - MINUTE, {
          mode: planned,
          plan: defaultPlan(),
          flattenOnStop: false,
        })
        await writeBotStatus(tools.store, owner, { ...STATUS, mode })
        const answer = valueOf(
          await sendCommand(tools, { kind: "stop", sells: true })
        )
        expect(answer.reading.control).toMatchObject({
          enabled: false,
          flattenOnStop: false,
        })
      }
    }
  )

  it("new limits are written as they were sent, and arm nothing", async () => {
    const tools = bench()
    const limits = { ...DEFAULT_LIMITS, maxDailyLoss: 10_000_000 }
    const answer = valueOf(await sendCommand(tools, { kind: "limits", limits }))
    expect(answer.reading.control.limits).toEqual(limits)
    expect(answer.reading.control).toMatchObject({
      enabled: false,
      armedUntil: 0,
    })
  })

  it("is in the list of commands, newest first, with who gave it and what came of it", async () => {
    const tools = bench()
    for (const command of COMMANDS) {
      valueOf(await sendCommand(tools, command))
      tools.clock.now += MINUTE
    }
    const entries = await entriesOf(tools)
    expect(entries.map(({ command }) => command)).toEqual(
      [...COMMANDS].reverse()
    )
    for (const entry of entries) {
      expect(entry.userId).toBe("owner")
      expect(entry.outcome?.kind).toBe("done")
    }
    const history = valueOf(
      await readHistory(tools, { check: false, run: null, before: null })
    )
    expect(history.commands).toEqual({ state: "ready", entries })
  })

  it.each([
    null,
    "arm",
    {},
    { kind: "start" },
    { kind: "arm" },
    { kind: "arm", forMs: "3600000" },
    { kind: "arm", forMs: 0 },
    { kind: "arm", forMs: 1.5 * HOUR + 0.5 },
    { kind: "flatten" },
    { kind: "clear" },
    { kind: "clear", clientId: "" },
    { kind: "clear", clientId: 7 },
    { kind: "plan", mode: "live" },
    { kind: "move" },
    { kind: "move", commit: "main", strategies: { paper: null, real: null } },
    { kind: "move", commit: "c".repeat(40) },
    { kind: "move", commit: "c".repeat(40), strategies: { paper: 1 } },
    {
      ...{ kind: "move", commit: "c".repeat(40), onPlan: { real: 7 } },
      strategies: { paper: null, real: "learned-odds@4" },
    },
    ...[7, "", "x".repeat(1_001)].map((version) => ({
      kind: "move",
      commit: "c".repeat(40),
      package: version,
      strategies: { paper: null, real: null },
    })),
  ])("%j is no command", async (body) => {
    const tools = bench()
    expect(await sendCommand(tools, body)).toMatchObject({
      ok: false,
      status: 400,
      refusal: { reason: "bad_request" },
    })
    expect((await tools.store.list("", null)).documents).toEqual([])
  })

  it.each([
    [{ ...DEFAULT_LIMITS, maxDailyLoss: 0 }, "Loss in a day"],
    [{ ...DEFAULT_LIMITS, maxDailyLoss: -5_000_000 }, "Loss in a day"],
    [
      { ...DEFAULT_LIMITS, maxOrderContracts: 2.505 },
      "Most contracts in one order",
    ],
    [{ ...DEFAULT_LIMITS, maxTotalLoss: "100" }, "Loss in the whole run"],
    [{ ...DEFAULT_LIMITS, extra: 1 }, '"extra" is not a limit'],
    [{ maxDailyLoss: 10_000_000 }, "Most contracts in one order"],
    [null, "The limits are missing"],
  ])("refuses the limits %j", async (limits, says) => {
    const tools = bench()
    const answer = await sendCommand(tools, { kind: "limits", limits })
    expect(answer).toMatchObject({
      ok: false,
      status: 400,
      refusal: { reason: "bad_limits" },
    })
    expect(!answer.ok && answer.refusal.error).toContain(says)
    expect((await tools.store.list("", null)).documents).toEqual([])
  })

  const SETTINGS = {
    bankroll: 5_000_000_000,
    sizing: { kind: "percent", percent: 5 },
    minTrade: 25_000_000,
    maxTrade: 400_000_000,
  } as const
  const setMoney = (changes: object = {}, more: object = {}) => ({
    kind: "money",
    money: { ...SETTINGS, ...changes },
    limits: { ...DEFAULT_LIMITS, maxMarketLoss: 500_000_000 },
    newAccount: false,
    ...more,
  })

  it.each([
    [{ bankroll: 0 }, "Account value"],
    [{ bankroll: "5000" }, "Account value"],
    [{ minTrade: -1 }, "Smallest trade"],
    [{ maxTrade: 0 }, "Largest trade"],
    [{ maxTrade: 10_000_000 }, "below the smallest"],
    [{ sizing: { kind: "percent", percent: 101 } }, "Share of the account"],
    [{ sizing: { kind: "contracts", contracts: 2.5 } }, "Contracts in each"],
    [{ sizing: { kind: "percent" } }, "incomplete"],
    [{ sizing: { kind: "martingale", times: 2 } }, "incomplete"],
    [{ openedTs: 7 }, "incomplete"],
  ])("refuses the money settings %j", async (changes, says) => {
    const tools = bench()
    const answer = await sendCommand(tools, setMoney(changes))
    expect(answer).toMatchObject({
      ok: false,
      status: 400,
      refusal: { reason: "bad_money" },
    })
    expect(!answer.ok && answer.refusal.error).toContain(says)
    expect((await tools.store.list("", null)).documents).toEqual([])
  })

  it("saves the money settings with the limits, and the bot goes on with a new account", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, REPORT)
    valueOf(await sendCommand(tools, { kind: "arm", forMs: HOUR }))
    tools.clock.now += MINUTE
    const opened = valueOf(await sendCommand(tools, setMoney()))
    expect(opened.reading.permission.ok).toBe(true)
    expect(opened.reading.control).toMatchObject({
      money: { ...SETTINGS, openedTs: tools.clock.now },
      limits: { maxMarketLoss: 500_000_000 },
      armedUntil: NOW + HOUR,
    })
    tools.clock.now += MINUTE
    // Another size alone goes to the run that is under way.
    const sized = valueOf(
      await sendCommand(tools, setMoney({ minTrade: 50_000_000 }))
    )
    expect(sized.reading.permission.ok).toBe(true)
    expect(sized.reading.control.money).toMatchObject({ minTrade: 50_000_000 })
  })

  it("sets the size of a real trade and its limits, and opens no account there", async () => {
    const real = bench(REAL)
    await writeBotStatus(real.store, REAL, REAL_BOT)
    const before = valueOf(await readBot(real)).control
    expect(before.money).toEqual(REAL_MONEY)
    valueOf(await sendCommand(real, { kind: "arm", forMs: null }))
    const sizing = { kind: "contracts", contracts: 25 }
    const limits = { ...REAL_LIMITS, maxOrderContracts: 25, maxDailyLoss: null }
    const { reading } = valueOf(
      await sendCommand(real, setMoney({ bankroll: 0, sizing }, { limits }))
    )
    expect(reading.control).toMatchObject({
      money: { ...SETTINGS, sizing, bankroll: 0, openedTs: 0 },
      limits,
      armedUntil: null,
    })
    // The run goes on with them.
    expect(reading.permission.ok).toBe(true)
    for (const [changes, more] of [
      [{}, {}],
      [{ bankroll: 0 }, { newAccount: true }],
    ])
      expect(await sendCommand(real, setMoney(changes, more))).toMatchObject({
        ok: false,
        status: 400,
      })
    expect((await readBotControl(real.store, REAL)).control).toEqual(
      reading.control
    )
    expect((await readBotControl(real.store, owner)).problem).toBe("missing")
  })

  it("saves shares of the account and the setting for the measured edge for a bot that reads them", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, { ...REPORT, shares: true })
    const shares = { minTrade: 0.01, maxTrade: 0.1, maxDailyLoss: 0.2 }
    const edge = { follows: false, priorOrders: 250, halfLifeDays: 7 }
    const { reading } = valueOf(
      await sendCommand(tools, setMoney({ shares, edge }))
    )
    expect(reading.control.money).toMatchObject({ ...SETTINGS, shares, edge })
    // With real money too, and before any bot has reported: nobody has to read them yet.
    const real = bench(REAL)
    const sent = setMoney({ bankroll: 0, shares, edge: DEFAULT_EDGE })
    expect(
      valueOf(await sendCommand(real, sent)).reading.control.money
    ).toMatchObject({ shares, edge: DEFAULT_EDGE })
  })

  it.each([[{ shares: { maxTrade: 0.1 } }], [{ edge: DEFAULT_EDGE }]])(
    "never writes %j for a bot that reads sums only, which would take the commands for damaged",
    async (newer) => {
      const tools = bench()
      // This bot reads money settings, and says nothing of shares.
      await writeBotStatus(tools.store, owner, REPORT)
      const answer = await sendCommand(tools, setMoney(newer))
      expect(answer).toMatchObject({
        ok: false,
        status: 409,
        refusal: { reason: "old_bot" },
      })
      expect(!answer.ok && answer.refusal.error).toBe(
        "The bot on your server is an older version. It reads sums in dollars only, and it does not measure the edge. Update the bot on its server, then try again."
      )
      expect((await readBotControl(tools.store, owner)).problem).toBe("missing")
      // The same settings as sums are saved.
      valueOf(await sendCommand(tools, setMoney()))
    }
  )

  it("saves that the bot leaves cash where it is, for a bot with real money that can move it", async () => {
    const off = setMoney({ bankroll: 0, moveCash: false })
    const real = bench(REAL)
    // An older bot would take the commands for damaged.
    await writeBotStatus(real.store, REAL, REPORT)
    expect(await sendCommand(real, off)).toMatchObject({
      ok: false,
      status: 409,
      refusal: { reason: "old_bot" },
    })
    await writeBotStatus(real.store, REAL, { ...REPORT, movesCash: true })
    const { reading } = valueOf(await sendCommand(real, off))
    expect(reading.control.money).toMatchObject({ moveCash: false })
    // On paper there is nothing to move.
    expect(
      await sendCommand(bench(), setMoney({ moveCash: false }))
    ).toMatchObject({ ok: false, status: 400 })
  })

  it.each([
    [{ shares: { maxTrade: 1.5 } }, "Largest trade: Enter a share"],
    [{ shares: { other: 0.1 } }, "is no amount that can be a share"],
    [{ shares: { minTrade: 0.2, maxTrade: 0.1 } }, "below the smallest"],
    [{ edge: { follows: true } }, "measured edge is incomplete"],
    [
      { edge: { ...DEFAULT_EDGE, halfLifeDays: 0 } },
      "Days until a result counts half",
    ],
  ])("refuses the newer money settings %j", async (changes, says) => {
    const tools = bench()
    const answer = await sendCommand(tools, setMoney(changes))
    expect(answer).toMatchObject({
      ok: false,
      status: 400,
      refusal: { reason: "bad_money" },
    })
    expect(!answer.ok && answer.refusal.error).toContain(says)
    expect((await tools.store.list("", null)).documents).toEqual([])
  })

  it("never writes money settings for a bot that cannot read them", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, STATUS)
    expect(await sendCommand(tools, setMoney())).toMatchObject({
      ok: false,
      status: 409,
      refusal: { reason: "old_bot" },
    })
    const armed = valueOf(
      await sendCommand(tools, { kind: "arm", forMs: HOUR })
    )
    expect(armed.reading.control).toMatchObject({
      money: null,
      limits: DEFAULT_LIMITS,
    })
  })

  it("leaves a plan alone whose rule names the size", async () => {
    const tools = bench()
    await setBotPlan(tools.store, owner, NOW - MINUTE, {
      mode: "demo",
      plan: defaultPlan(),
      flattenOnStop: false,
    })
    expect(await sendCommand(tools, setMoney())).toMatchObject({
      ok: false,
      status: 409,
      refusal: { reason: "not_paper" },
    })
    expect((await readBotControl(tools.store, owner)).control.money).toBeNull()
  })

  it("starts the paper run at once, and goes on with it after a stop", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, TODAY)
    valueOf(await sendCommand(tools, { kind: "arm", forMs: HOUR }))
    tools.clock.now += MINUTE
    const startedTs = tools.clock.now
    const run = {
      enabled: true,
      mode: "paper",
      plan: PAPER_RUN_PLAN,
      limits: PAPER_RUN_LIMITS,
      money: { openedTs: startedTs },
    }
    const begun = valueOf(await sendCommand(tools, START))
    expect(begun.reading.permission.ok).toBe(true)
    // This bot knows no permission without an end.
    expect(begun.reading.control).toMatchObject({
      ...run,
      armedUntil: startedTs + 31 * 24 * HOUR,
    })
    tools.clock.now += MINUTE
    valueOf(await sendCommand(tools, { kind: "stop" }))
    tools.clock.now += MINUTE
    await writeBotStatus(tools.store, owner, { ...TODAY, openEnds: true })
    const again = valueOf(await sendCommand(tools, START))
    expect(again.reading.control).toMatchObject({ ...run, armedUntil: null })
    expect((await entriesOf(tools)).map(({ command }) => command.kind)).toEqual(
      ["paper_run", "stop", "paper_run", "arm"]
    )
  })

  it("changes nothing about the paper run until the bot starts on its strategy", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, TODAY)
    valueOf(await sendCommand(tools, START))
    const { control } = await readBotControl(tools.store, owner)
    for (const [command, reason] of [
      [{ kind: "limits", limits: DEFAULT_LIMITS }, "paper_run"],
      [setMoney(), "not_paper"],
    ] as const)
      expect(await sendCommand(tools, command)).toMatchObject({
        ok: false,
        status: 409,
        refusal: { reason },
      })
    expect((await readBotControl(tools.store, owner)).control).toEqual(control)

    tools.clock.now += MINUTE
    const other = valueOf(
      await sendCommand(tools, { kind: "arm", forMs: HOUR })
    )
    // A new paper account, with what a new account starts with.
    expect(other.reading.control).toMatchObject({
      enabled: true,
      plan: defaultPlan(),
      money: { ...DEFAULT_MONEY, openedTs: tools.clock.now },
      armedUntil: tools.clock.now + HOUR,
    })
  })

  it("changes nothing about a paper run that starts in the same moment", async () => {
    for (const [command, reason] of [
      [{ kind: "limits", limits: DEFAULT_LIMITS }, "paper_run"],
      [setMoney(), "not_paper"],
    ] as const) {
      const tools = bench()
      await writeBotStatus(tools.store, owner, { ...TODAY, openEnds: true })
      let isFirst = true
      /** Somebody else starts the run right after the commands were read for the first time. */
      const store: DocumentStore = {
        ...tools.store,
        read: async (name) => {
          const found = await tools.store.read(name)
          if (isFirst && name.endsWith("/control.json")) {
            isFirst = false
            await startPaperRun(tools.store, owner, NOW, true)
          }
          return found
        },
      }
      expect(await sendCommand({ ...tools, store }, command)).toMatchObject({
        ok: false,
        status: 409,
        refusal: { reason },
      })
      expect((await readBotControl(tools.store, owner)).control).toMatchObject({
        limits: PAPER_RUN_LIMITS,
        money: paperRunMoney(NOW),
      })
    }
  })

  it("assigns a strategy version, which a bot that is on trades without a new start", async () => {
    const tools = bench()
    valueOf(await sendCommand(tools, { kind: "arm", forMs: HOUR }))
    const { control: before } = await readBotControl(tools.store, owner)
    tools.clock.now += MINUTE
    const { reading, entry } = valueOf(await sendCommand(tools, ASSIGN))
    expect(reading.control).toEqual({
      ...before,
      plan: planFor(FAVORITES),
      revision: reading.control.revision,
      updatedTs: tools.clock.now,
    })
    expect(entry).toMatchObject({ command: ASSIGN, outcome: { kind: "done" } })
    expect((await entriesOf(tools))[0]).toEqual(entry)
  })

  it("assigns to the bot with real money alone, and starts nothing", async () => {
    const tools = bench(REAL)
    const { reading } = valueOf(await sendCommand(tools, ASSIGN))
    expect(reading.control).toMatchObject({
      enabled: false,
      mode: "live",
      plan: planFor(FAVORITES),
    })
    expect((await readBotControl(tools.store, owner)).control.plan).toBeNull()
  })

  it("ends the paper run when a strategy is assigned", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, TODAY)
    valueOf(await sendCommand(tools, START))
    tools.clock.now += MINUTE
    const { reading } = valueOf(await sendCommand(tools, ASSIGN))
    expect(reading.control).toMatchObject({
      enabled: true,
      plan: planFor(FAVORITES),
      money: { ...DEFAULT_MONEY, openedTs: tools.clock.now },
    })
  })

  it("assigns a saved rule, and the rule of an old run", async () => {
    const test = await openTestDatabase()
    try {
      await ensureSchema(test.db)
      const saved = { ...LEARNED_ODDS, cooldown: 180 }
      const traded = { ...LEARNED_ODDS, cooldown: 120 }
      await saveRule(
        test.db,
        owner,
        { id: "mine", name: "Mine", rule: saved },
        NOW
      )
      await saveBotHistory(test.db, owner, {
        run: {
          id: "run-9",
          mode: "paper",
          plan: planFor(traded),
          limits: DEFAULT_LIMITS,
          limitChanges: [],
          startedTs: NOW,
          updatedTs: NOW,
          endedTs: null,
          stopReason: null,
          pnl: 0,
          fees: 0,
        },
        orders: [],
        fills: [],
        equity: [],
      })
      const tools = bench(owner, blobStore(), test.db)
      for (const [strategy, rule] of [
        ["saved:mine", saved],
        ["run:run-9", traded],
      ] as const) {
        const answer = await sendCommand(tools, { kind: "assign", strategy })
        expect(valueOf(answer).reading.control.plan).toEqual(planFor(rule))
      }
      // Nobody else's.
      const other = { ...tools, viewer: { ...owner, userId: "other" } }
      expect(
        await sendCommand(other, { kind: "assign", strategy: "saved:mine" })
      ).toMatchObject({ ok: false, status: 409 })
    } finally {
      await test.close()
    }
  })

  it("assigns nothing that is not there", async () => {
    const tools = bench()
    for (const strategy of [
      "version:learned-odds@99",
      "saved:gone",
      "run:gone",
    ])
      expect(
        await sendCommand(tools, { kind: "assign", strategy })
      ).toMatchObject({
        ok: false,
        status: 409,
        refusal: { reason: "no_such_strategy" },
      })
    for (const strategy of [undefined, 7, "", "learned-odds@2", "rule:a b"])
      expect(
        await sendCommand(tools, { kind: "assign", strategy })
      ).toMatchObject({ ok: false, status: 400 })
    expect((await readBotControl(tools.store, owner)).control.plan).toBeNull()
  })

  it("assigns no strategy that the bot's engine cannot trade, and says to update the bot first", async () => {
    const tools = bench()
    const bidsFirst = findVersion("learned-odds@6")?.rule ?? LEARNED_ODDS
    const command = { kind: "assign", strategy: "version:learned-odds@6" }
    // A bot that does not say which engine it has is from before there was a second one.
    await writeBotStatus(tools.store, owner, REPORT)
    const words = oldForStrategy({ needed: 3, has: 1 })
    expect(words).toBe(
      'This strategy needs engine 3, and the bot on your server has engine 1. Update the bot first with "Move both bots" on the Bot page, then try again.'
    )
    expect(await sendCommand(tools, command)).toMatchObject({
      ok: false,
      status: 409,
      refusal: { reason: "old_bot", error: words },
    })
    expect((await readBotControl(tools.store, owner)).problem).toBe("missing")
    // What every engine can read is still assigned to it.
    expect(
      valueOf(await sendCommand(tools, ASSIGN)).reading.control.plan
    ).toEqual(planFor(FAVORITES))
    // An engine that is too old gets the same answer as one that says nothing.
    await writeBotStatus(tools.store, owner, { ...REPORT, engine: 2 })
    expect(await sendCommand(tools, command)).toMatchObject({
      ok: false,
      refusal: {
        reason: "old_bot",
        error: oldForStrategy({ needed: 3, has: 2 }),
      },
    })
    await writeBotStatus(tools.store, owner, {
      ...REPORT,
      engine: ENGINE_VERSION,
    })
    expect(
      valueOf(await sendCommand(tools, command)).reading.control.plan
    ).toEqual(planFor(bidsFirst))
  })

  it("gives an older bot no rule with a size that it cannot read, and leaves its commands as they were", async () => {
    const test = await openTestDatabase()
    try {
      await ensureSchema(test.db)
      const rule: Rule = {
        ...LEARNED_ODDS,
        size: { kind: "contracts", contracts: 25_000 },
      }
      await saveRule(test.db, owner, { id: "large", name: "Large", rule }, NOW)
      const tools = bench(owner, blobStore(), test.db)
      const command = { kind: "assign", strategy: "saved:large" }
      await writeBotStatus(tools.store, owner, { ...REPORT, engine: 3 })
      await sendCommand(tools, ASSIGN)
      const before = await readBotControl(tools.store, owner)
      expect(before.control.plan).toEqual(planFor(FAVORITES))
      expect(await sendCommand(tools, command)).toMatchObject({
        ok: false,
        status: 409,
        refusal: {
          reason: "old_bot",
          error:
            'This strategy needs engine 4, and the bot on your server has engine 3. Update the bot first with "Move both bots" on the Bot page, then try again.',
        },
      })
      // The bot still finds the commands that it can read, to the last field.
      expect(await readBotControl(tools.store, owner)).toEqual(before)
      await writeBotStatus(tools.store, owner, { ...REPORT, engine: 4 })
      expect(
        valueOf(await sendCommand(tools, command)).reading.control.plan
      ).toEqual(planFor(rule))
    } finally {
      await test.close()
    }
  })

  it("assigns any strategy while no bot has reported", async () => {
    const tools = bench()
    const bidsFirst = findVersion("learned-odds@6")?.rule ?? LEARNED_ODDS
    const answer = await sendCommand(tools, {
      kind: "assign",
      strategy: "version:learned-odds@6",
    })
    expect(valueOf(answer).reading.control.plan).toEqual(planFor(bidsFirst))
  })

  it("starts no bot on a strategy that its engine cannot trade", async () => {
    const tools = bench()
    // Assigned while no bot had reported. Then an older bot reports.
    await sendCommand(tools, {
      kind: "assign",
      strategy: "version:learned-odds@6",
    })
    await writeBotStatus(tools.store, owner, { ...REPORT, openEnds: true })
    const start = { kind: "arm", forMs: 4 * HOUR }
    expect(await sendCommand(tools, start)).toMatchObject({
      ok: false,
      status: 409,
      refusal: {
        reason: "old_bot",
        error: oldForStrategy({ needed: 3, has: 1 }),
      },
    })
    expect((await readBotControl(tools.store, owner)).control.enabled).toBe(
      false
    )
    await writeBotStatus(tools.store, owner, {
      ...REPORT,
      openEnds: true,
      engine: ENGINE_VERSION,
    })
    expect(
      valueOf(await sendCommand(tools, start)).reading.control.enabled
    ).toBe(true)
  })

  /** One strategy of a command, on one coin. */
  const setLeg = (
    id: string,
    series: string,
    share: number,
    strategy: string = ASSIGN.strategy
  ): SetLeg => ({ id, strategy, markets: [{ series, share }] })
  /** A bot that can trade several strategies at once. */
  const KNOWS_SETS = { ...TODAY, sets: true as const }

  it("assigns several strategies, each on its coin with its share, and writes down what was sent", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, KNOWS_SETS)
    const legs = [
      setLeg("btc", "KXBTC15M", 0.5),
      setLeg("eth", "KXETH15M", 0.25),
    ]
    const { reading } = valueOf(
      await sendCommand(tools, { kind: "assign_set", legs })
    )
    expect(reading.control.plan).toEqual({
      kind: "set",
      legs: [
        {
          id: "btc",
          rule: FAVORITES,
          markets: [{ series: "KXBTC15M", share: 0.5 }],
        },
        {
          id: "eth",
          rule: FAVORITES,
          markets: [{ series: "KXETH15M", share: 0.25 }],
        },
      ],
    })
    expect(reading.planProblem).toBe(null)
    // The list of commands holds the names that were sent, never a rule.
    expect((await entriesOf(tools)).at(-1)).toMatchObject({
      command: { kind: "assign_set", legs },
      outcome: { kind: "done" },
    })
    // Before any bot has reported there is nobody who could misread it.
    const fresh = bench()
    expect(
      valueOf(await sendCommand(fresh, { kind: "assign_set", legs })).reading
        .control.plan
    ).toMatchObject({ kind: "set" })
  })

  it("refuses a command that was made for settings that have changed since, but never a stop", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, {
      ...KNOWS_SETS,
      openOrders: [LOST],
    })
    const revisionNow = async () =>
      valueOf(await readBot(tools)).control.revision
    const before = await revisionNow()
    valueOf(await sendCommand(tools, { kind: "arm", forMs: HOUR }))
    const now = await revisionNow()
    expect(now).not.toBe(before)
    for (const command of COMMANDS) {
      const answer = await sendCommand(tools, {
        ...command,
        onRevision: before,
      })
      if (command.kind === "stop") continue
      expect(answer, command.kind).toMatchObject({
        ok: false,
        status: 409,
        refusal: { reason: "settings_changed" },
      })
    }
    const stopped = valueOf(await readBot(tools)).control
    // Nothing but the stop was carried out.
    expect(stopped).toMatchObject({ enabled: false, clearedOrders: [] })
    valueOf(
      await sendCommand(tools, {
        kind: "arm",
        forMs: HOUR,
        onRevision: stopped.revision,
      })
    )
    expect(
      await sendCommand(tools, { kind: "arm", forMs: HOUR, onRevision: "7" })
    ).toMatchObject({ ok: false, status: 400 })
  })

  it("refuses it also when they change between the look and the write", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, KNOWS_SETS)
    valueOf(await sendCommand(tools, { kind: "arm", forMs: HOUR }))
    const { revision } = valueOf(await readBot(tools)).control
    const { store } = tools
    let isFirst = true
    const answer = await sendCommand(
      {
        ...tools,
        store: {
          ...store,
          async compareAndSwap(name, body, expected) {
            if (name.endsWith("/control.json") && isFirst) {
              isFirst = false
              await changeBotControl(store, owner, NOW + 1, () => ({
                flattenOnStop: true,
              }))
            }
            return store.compareAndSwap(name, body, expected)
          },
        },
      },
      { kind: "arm", forMs: 2 * HOUR, onRevision: revision }
    )
    expect(answer).toMatchObject({
      ok: false,
      refusal: { reason: "settings_changed" },
    })
    expect(valueOf(await readBot(tools)).control).toMatchObject({
      flattenOnStop: true,
      armedUntil: NOW + HOUR,
    })
  })

  it("takes a change whose answer got lost for its own, and does not refuse it", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, KNOWS_SETS)
    valueOf(await sendCommand(tools, { kind: "arm", forMs: HOUR }))
    const { revision } = valueOf(await readBot(tools)).control
    const { store } = tools
    let isFirst = true
    const lossy: DocumentStore = {
      ...store,
      async compareAndSwap(name, body, expected) {
        const saved = await store.compareAndSwap(name, body, expected)
        if (!name.endsWith("/control.json") || !isFirst) return saved
        isFirst = false
        return null
      },
    }
    valueOf(
      await sendCommand(
        { ...tools, store: lossy },
        { kind: "arm", forMs: 2 * HOUR, onRevision: revision }
      )
    )
    expect(valueOf(await readBot(tools)).control.armedUntil).toBe(
      NOW + 2 * HOUR
    )
  })

  it("refuses a change that was made for another plan, and leaves the plan as it is", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, KNOWS_SETS)
    const planNow = async () => valueOf(await readBot(tools)).control.plan
    const both = [
      setLeg("btc", "KXBTC15M", 0.5),
      setLeg("eth", "KXETH15M", 0.25),
    ]
    valueOf(await sendCommand(tools, { kind: "assign_set", legs: both }))
    // Two changes made for one plan: the second would undo the first.
    const onPlan = planKey(await planNow())
    const [btc, eth] = both.map(({ id }) => ({
      kind: "assign_set",
      onPlan,
      legs: both.map((leg) =>
        leg.id === id ? { ...leg, strategy: "version:learned-odds@2" } : leg
      ),
    }))
    valueOf(await sendCommand(tools, btc))
    const after = await planNow()
    for (const late of [
      eth,
      { kind: "assign", strategy: "version:learned-odds@2", onPlan },
      { kind: "assign", strategy: "version:learned-odds@2", onPlan: "none" },
    ])
      expect(await sendCommand(tools, late)).toMatchObject({
        ok: false,
        status: 409,
        refusal: {
          reason: "plan_changed",
          botNow: { control: { plan: after } },
        },
      })
    expect(await planNow()).toEqual(after)
    // A check that cannot be read is not left out.
    expect(await sendCommand(tools, { ...eth, onPlan: 7 })).toMatchObject({
      ok: false,
      status: 400,
    })
    // Made for the plan of now, or for any plan, it goes through.
    valueOf(await sendCommand(tools, { ...eth, onPlan: planKey(after) }))
    expect(await planNow()).not.toEqual(after)
    valueOf(
      await sendCommand(tools, {
        kind: "assign",
        strategy: "version:learned-odds@2",
      })
    )
    // A bot that was assigned nothing has a name for that too.
    valueOf(
      await sendCommand(bench(), {
        kind: "assign",
        strategy: "version:learned-odds@2",
        onPlan: "none",
      })
    )
  })

  it("shows no plan with a refusal when it cannot read the one of now", async () => {
    const store = blobStore()
    valueOf(await sendCommand(bench(owner, store), ASSIGN))
    // It answers for the check before the change and for the change, and then no more.
    let asked = 0
    const tools = bench(
      owner,
      breaking(store, (name) => name.endsWith("/control.json") && ++asked > 2)
    )
    const other = { kind: "assign", strategy: "version:learned-odds@2" }
    const refused = await sendCommand(tools, { ...other, onPlan: "none-such" })
    if (refused.ok) throw new Error("It took the change.")
    expect(asked).toBeGreaterThan(2)
    expect(refused.refusal.reason).toBe("plan_changed")
    expect(refused.refusal).not.toHaveProperty("botNow")
  })

  it.each([
    ["one strategy", { kind: "assign", strategy: "version:learned-odds@2" }],
    ["several", { kind: "assign_set", legs: TWO }],
  ])(
    "takes a repeated press for %s as done when its answer was lost, and changes nothing",
    async (_, wanted) => {
      const tools = bench()
      await writeBotStatus(tools.store, owner, KNOWS_SETS)
      valueOf(await sendCommand(tools, ASSIGN))
      const controlNow = async () =>
        (await readBotControl(tools.store, owner)).control
      const press = { ...wanted, onPlan: planKey((await controlNow()).plan) }
      valueOf(await sendCommand(tools, press))
      const after = await controlNow()
      tools.clock.now += MINUTE
      const { entry, reading } = valueOf(await sendCommand(tools, press))
      expect(entry.outcome).toMatchObject({ kind: "done" })
      expect(reading.control).toEqual(after)
      expect(await controlNow()).toEqual(after)
      // It is no way around the check: another plan is still refused.
      const other = { ...ASSIGN, onPlan: press.onPlan }
      expect(await sendCommand(tools, other)).toMatchObject({
        refusal: { reason: "plan_changed", botNow: { control: after } },
      })
      expect(await controlNow()).toEqual(after)
    }
  )

  it("leaves a paper run alone that began on the same rule, for a repeated press and for a page that has not seen it", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, {
      ...{ ...TODAY, openEnds: true, sets: true, engine: ENGINE_VERSION },
    })
    const controlNow = async () =>
      (await readBotControl(tools.store, owner)).control
    const { rule } = PAPER_RUN_PLAN
    const its = { id: "btc", strategy: keptRef(rule) }
    const half = [{ series: "KXBTC15M", share: 0.5 }]
    await setBotPlan(tools.store, owner, NOW, {
      mode: "paper",
      plan: { kind: "set", legs: [{ id: "btc", rule, markets: half }] },
      flattenOnStop: false,
    })
    const whole = {
      kind: "assign_set",
      legs: [{ ...its, markets: [{ series: "KXBTC15M", share: 1 }] }],
    }
    const press = { ...whole, onPlan: planKey((await controlNow()).plan) }
    valueOf(await sendCommand(tools, press))
    const ordinary = (await controlNow()).plan
    expect(ordinary).toEqual(planFor(rule))
    tools.clock.now += MINUTE
    valueOf(await sendCommand(tools, START))
    const run = await controlNow()
    expect(run.plan).toEqual(PAPER_RUN_PLAN)
    tools.clock.now += MINUTE
    valueOf(await sendCommand(tools, press))
    expect(await controlNow()).toEqual(run)
    // The page that saw the rule assigned in the ordinary way cannot end the run unasked.
    const late = { ...ASSIGN, onPlan: planKey(ordinary) }
    expect(await sendCommand(tools, late)).toMatchObject({
      refusal: { reason: "plan_changed", botNow: { control: run } },
    })
    expect(await controlNow()).toEqual(run)
    // Whoever saw the run ends it, also with its own rule.
    const seen = { ...whole, onPlan: planKey(run.plan) }
    valueOf(await sendCommand(tools, seen))
    expect((await controlNow()).plan).toEqual(planFor(rule))
  })

  it("lets the editor of an older page undo nothing, shows the plan of now, and keeps what was entered", async () => {
    const tools = bench(REAL)
    await writeBotStatus(tools.store, REAL, { ...REAL_BOT, sets: true })
    const planNow = async () => valueOf(await readBot(tools)).control.plan
    // A rule that no version of the catalog names, so the editor names it by the plan.
    const own = { ...FAVORITES, cooldown: 120 }
    await setBotPlan(tools.store, REAL, NOW, {
      mode: "live",
      plan: planFor(own),
      flattenOnStop: false,
    })
    // The page as the browser has it, with a second strategy at 30% typed into the editor.
    const opened = onPage(await planNow())
    const typed = addLeg(editOf(opened), opened).map((leg, index) =>
      index === 0
        ? withStrategy(leg, "version:learned-odds@2", opened)
        : withPercent(leg, 0, 30)
    )
    const pressed = (plan: BotPlan | null): BotCommand => {
      const read = parseEdit(typed, plan)
      if (!read.ok) throw new Error(read.problem ?? "A share is wrong.")
      return madeFor({ kind: "assign_set", legs: read.legs }, plan)
    }
    // Another device drops the rule that the second line names.
    valueOf(await sendCommand(tools, ASSIGN))
    const newer = await planNow()
    const refused = onPage(await sendCommand(tools, pressed(opened)))
    expect(refused).toMatchObject({
      status: 409,
      refusal: { reason: "plan_changed", botNow: { control: { plan: newer } } },
    })
    expect(await planNow()).toEqual(newer)
    // The editor stands on the plan of now. What it cannot assign any more it says itself.
    const shown = refused.ok
      ? null
      : (refused.refusal.botNow?.control.plan ?? null)
    expect(parseEdit(typed, shown)).toMatchObject({
      ok: false,
      problem: expect.stringContaining("Strategy 2 names a rule") as string,
    })
    typed[1] = withStrategy(typed[1]!, "version:learned-odds@2", shown)
    const { reading } = valueOf(await sendCommand(tools, pressed(shown)))
    expect(reading.control.plan).toMatchObject({
      kind: "set",
      legs: [
        { markets: [{ series: "KXBTC15M", share: 1 }] },
        { markets: [{ series: "KXETH15M", share: 0.3 }] },
      ],
    })
  })

  it.each(BEST_SETUPS.map((setup) => [setup.name, setup] as const))(
    "lets the setup %s of an older page undo nothing with real money",
    async (_, setup) => {
      const tools = bench(REAL)
      await writeBotStatus(tools.store, REAL, {
        ...{ ...REAL_BOT, shares: true, engine: ENGINE_VERSION },
        ...{ sets: true, grows: true },
      })
      const planNow = async () => valueOf(await readBot(tools)).control.plan
      const command = setupWords(
        onPage(valueOf(await readBot(tools))),
        NOW,
        {},
        [setup]
      )?.choices[0]?.command
      if (!command) throw new Error("The card does not offer it.")
      valueOf(await sendCommand(tools, ASSIGN))
      const newer = await planNow()
      expect(await sendCommand(tools, command)).toMatchObject({
        status: 409,
        refusal: {
          reason: "plan_changed",
          botNow: { control: { plan: newer } },
        },
      })
      expect(await planNow()).toEqual(newer)
      // The next press was made with that plan in sight.
      valueOf(await sendCommand(tools, madeFor(command, newer)))
      expect(await planNow()).toEqual(
        planOfSetup(setup, {
          ...{ engine: ENGINE_VERSION, sets: true, grows: true },
        })?.plan
      )
    }
  )

  it("assigns a part that grows only to a bot that knows the field", async () => {
    const legs: SetLeg[] = [
      {
        ...setLeg("eth", "KXETH15M", 0.25),
        markets: [{ series: "KXETH15M", share: 0.25, grows: true }],
      },
    ]
    const tools = bench()
    await writeBotStatus(tools.store, owner, KNOWS_SETS)
    expect(
      await sendCommand(tools, { kind: "assign_set", legs })
    ).toMatchObject({
      ok: false,
      status: 409,
      refusal: {
        reason: "old_bot",
        error: expect.stringContaining('Press "Move both bots"'),
      },
    })
    await writeBotStatus(tools.store, owner, { ...KNOWS_SETS, grows: true })
    const { reading } = valueOf(
      await sendCommand(tools, { kind: "assign_set", legs })
    )
    expect(reading.control.plan).toMatchObject({
      kind: "set",
      legs: [{ id: "eth", markets: legs[0]!.markets }],
    })
    // The list of commands keeps the field.
    expect((await entriesOf(tools)).at(-1)).toMatchObject({
      command: { kind: "assign_set", legs },
    })
  })

  it("assigns one strategy with the whole stake on Bitcoin as a plan with one rule, which a bot of any age trades", async () => {
    const tools = bench()
    // This bot does not say that it can trade several strategies.
    await writeBotStatus(tools.store, owner, TODAY)
    const { reading } = valueOf(
      await sendCommand(tools, {
        kind: "assign_set",
        legs: [setLeg("btc", "KXBTC15M", 1)],
      })
    )
    expect(reading.control.plan).toEqual(planFor(FAVORITES))
  })

  it("refuses several strategies, a share, and another coin for a bot that trades one strategy only", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, TODAY)
    for (const legs of [
      [setLeg("btc", "KXBTC15M", 0.5), setLeg("eth", "KXETH15M", 0.5)],
      [setLeg("btc", "KXBTC15M", 0.5)],
      [setLeg("eth", "KXETH15M", 1)],
    ]) {
      const answer = await sendCommand(tools, { kind: "assign_set", legs })
      expect(answer).toMatchObject({
        ok: false,
        status: 409,
        refusal: { reason: "old_bot" },
      })
      expect(answer.ok ? "" : answer.refusal.error).toContain(
        "Update the bot on its server"
      )
    }
    expect((await readBotControl(tools.store, owner)).control.plan).toBeNull()
  })

  it("assigns no several strategies when the bot's engine cannot trade one of them", async () => {
    const tools = bench()
    const command = {
      kind: "assign_set",
      legs: [
        setLeg("btc", "KXBTC15M", 0.5),
        setLeg("eth", "KXETH15M", 0.5, "version:learned-odds@6"),
      ],
    }
    await writeBotStatus(tools.store, owner, { ...KNOWS_SETS, engine: 2 })
    expect(await sendCommand(tools, command)).toMatchObject({
      ok: false,
      status: 409,
      refusal: {
        reason: "old_bot",
        error: oldForStrategy({ needed: 3, has: 2 }),
      },
    })
    // One strategy alone is asked the same question.
    expect(
      await sendCommand(tools, {
        kind: "assign_set",
        legs: [setLeg("btc", "KXBTC15M", 1, "version:learned-odds@6")],
      })
    ).toMatchObject({ ok: false, refusal: { reason: "old_bot" } })
    expect((await readBotControl(tools.store, owner)).control.plan).toBeNull()
    await writeBotStatus(tools.store, owner, {
      ...KNOWS_SETS,
      engine: ENGINE_VERSION,
    })
    expect(
      valueOf(await sendCommand(tools, command)).reading.control.plan
    ).toMatchObject({ kind: "set", legs: [{ id: "btc" }, { id: "eth" }] })
  })

  it("gives the hourly levels as one market only to a bot that can trade them, and leaves the commands of an older one alone", async () => {
    const tools = bench()
    const command = {
      kind: "assign_set",
      legs: [
        setLeg("btc", "KXBTC15M", 0.75),
        setLeg("hour", "KXBTCD", 0.25, "version:ladder-above-98@1"),
      ],
    }
    await writeBotStatus(tools.store, owner, { ...KNOWS_SETS, engine: 5 })
    await sendCommand(tools, { kind: "assign_set", legs: TWO })
    const before = await readBotControl(tools.store, owner)
    expect(before.control.plan).toMatchObject({ kind: "set" })
    expect(await sendCommand(tools, command)).toMatchObject({
      ok: false,
      status: 409,
      refusal: {
        reason: "old_bot",
        error:
          'This strategy needs engine 6, and the bot on your server has engine 5. Update the bot first with "Move both bots" on the Bot page, then try again.',
      },
    })
    expect(await readBotControl(tools.store, owner)).toEqual(before)

    await writeBotStatus(tools.store, owner, { ...KNOWS_SETS, engine: 6 })
    expect(
      valueOf(await sendCommand(tools, command)).reading.control.plan
    ).toMatchObject({
      legs: [
        { id: "btc" },
        {
          id: "hour",
          rule: LADDER_ABOVE_98,
          markets: [{ series: "KXBTCD", share: 0.25 }],
        },
      ],
    })
  })

  it("keeps a rule that the plan holds, and assigns nothing for a rule that the plan has lost", async () => {
    const own = { ...LEARNED_ODDS, cooldown: 240 }
    const tools = bench()
    await writeBotStatus(tools.store, owner, KNOWS_SETS)
    await setBotPlan(tools.store, owner, NOW - MINUTE, {
      mode: "paper",
      plan: planFor(own),
      flattenOnStop: false,
    })
    const legs = [
      setLeg("btc", "KXBTC15M", 0.5, keptRef(own)),
      setLeg("eth", "KXETH15M", 0.5),
    ]
    const { reading } = valueOf(
      await sendCommand(tools, { kind: "assign_set", legs })
    )
    expect(reading.control.plan).toMatchObject({
      kind: "set",
      legs: [
        { id: "btc", rule: own },
        { id: "eth", rule: FAVORITES },
      ],
    })
    // The plan holds no such rule: nothing is assigned on a guess.
    const lost = { ...LEARNED_ODDS, cooldown: 300 }
    for (const strategy of [keptRef(lost), "saved:gone", "nothing"])
      expect(
        await sendCommand(tools, {
          kind: "assign_set",
          legs: [setLeg("btc", "KXBTC15M", 0.5, strategy)],
        })
      ).toMatchObject({
        ok: false,
        status: 409,
        refusal: { reason: "no_such_strategy" },
      })
    expect((await readBotControl(tools.store, owner)).control.plan).toEqual(
      reading.control.plan
    )
  })

  it("says in the bot's own words what is wrong with several strategies", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, KNOWS_SETS)
    for (const [legs, problem] of [
      [[], "The set has no strategy. Add one."],
      [
        [setLeg("btc", "KXBTC15M", 0.5), setLeg("btc", "KXETH15M", 0.5)],
        'Two strategies of the set are both named "btc". Give each its own name.',
      ],
      [
        [setLeg("btc", "KXBTC15M", 0)],
        "Strategy 1 has no share above zero for KXBTC15M. Set one: 1 is the whole stake.",
      ],
      [
        [setLeg("Bitcoin", "KXBTC15M", 0.5)],
        "Strategy 1 has a name that does not fit into an order. Use 1 to 8 lower-case letters and digits.",
      ],
    ] as const)
      expect(
        await sendCommand(tools, { kind: "assign_set", legs })
      ).toMatchObject({
        ok: false,
        status: 409,
        refusal: { reason: "bad_plan", error: problem },
      })
    // What is no list of strategies at all is not even written down.
    const before = (await entriesOf(tools)).length
    for (const legs of [undefined, "btc", [{}], [setLeg("", "KXBTC15M", 1)]])
      expect(
        await sendCommand(tools, { kind: "assign_set", legs })
      ).toMatchObject({ ok: false, status: 400 })
    expect(await entriesOf(tools)).toHaveLength(before)
    expect((await readBotControl(tools.store, owner)).control.plan).toBeNull()
  })

  it("goes on with the paper run after a deep fall, and begins anew one with the lines of before", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, TODAY)
    const openedTs = tools.clock.now
    const startOf = async () =>
      valueOf(await sendCommand(tools, START)).reading.control.money?.openedTs
    expect(await startOf()).toBe(openedTs)
    tools.clock.now += 200 * 24 * HOUR
    await writeBotStatus(tools.store, owner, {
      ...TODAY,
      pnlTotal: -5_000_000_000,
      drawdown: 5_000_000_000,
      paperOpenedTs: openedTs,
    })
    expect(await startOf()).toBe(openedTs)
    await changeBotControl(tools.store, owner, tools.clock.now, () => ({
      limits: { ...PAPER_RUN_LIMITS, maxDrawdown: 3_609_000_000 },
    }))
    expect(await startOf()).toBe(tools.clock.now)
    expect((await readBotControl(tools.store, owner)).control.limits).toEqual(
      PAPER_RUN_LIMITS
    )
  })

  it("starts no paper run with a bot that cannot keep one, or away from paper", async () => {
    const tools = bench()
    expect(await sendCommand(tools, START)).toMatchObject({
      ok: false,
      status: 409,
      refusal: { reason: "old_bot" },
    })
    await writeBotStatus(tools.store, owner, REPORT)
    expect(await sendCommand(tools, START)).toMatchObject({
      ok: false,
      refusal: { reason: "old_bot" },
    })
    await writeBotStatus(tools.store, owner, TODAY)
    await setBotPlan(tools.store, owner, NOW, {
      mode: "demo",
      plan: defaultPlan(),
      flattenOnStop: false,
    })
    expect(await sendCommand(tools, START)).toMatchObject({
      ok: false,
      status: 409,
      refusal: { reason: "not_paper" },
    })
    for (const starts of ["yes", false])
      expect(
        await sendCommand(tools, { kind: "paper_run", starts })
      ).toMatchObject({ ok: false, status: 400 })
  })

  it("starts over on one strategy in a new $100 account, also from the paper run", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, { ...TODAY, openEnds: true })
    valueOf(await sendCommand(tools, START))
    tools.clock.now += MINUTE
    const { reading } = valueOf(await sendCommand(tools, OVER))
    expect(reading.permission.ok).toBe(true)
    expect(reading.control).toMatchObject({
      enabled: true,
      armedTs: tools.clock.now,
      armedUntil: null,
      mode: "paper",
      plan: { rule: findVersion("learned-odds@5")?.rule, counted: false },
      limits: PAPER_LIMITS,
      money: { ...DEFAULT_MONEY, openedTs: tools.clock.now },
    })
    expect((await entriesOf(tools)).map(({ command }) => command)).toEqual([
      OVER,
      START,
    ])
  })

  it.each(BEST_SETUPS.map((setup) => [setup.name, setup] as const))(
    "starts over on %s with one command, in one new $100 account",
    async (name, setup) => {
      const tools = bench()
      const newest = {
        ...TODAY,
        openEnds: true,
        engine: ENGINE_VERSION,
        sets: true,
        grows: true,
      }
      await writeBotStatus(tools.store, owner, newest)
      // What the button of a setup sends for it.
      const command = setupWords(valueOf(await readBot(tools)), NOW, {}, [
        setup,
      ])?.choices.find((choice) => choice.name === name)?.command
      const plan = planOfSetup(setup, newest)?.plan
      if (!command || !plan) throw new Error("The card does not offer it.")
      const { reading, commands } = valueOf(await sendCommand(tools, command))
      expect(reading.permission.ok).toBe(true)
      expect(reading.control).toMatchObject({
        enabled: true,
        armedUntil: null,
        mode: "paper",
        plan,
        limits: PAPER_LIMITS,
        money: { ...DEFAULT_MONEY, bankroll: 100_000_000, openedTs: NOW },
      })
      // The list of commands keeps it and reads it again.
      expect(commands).toMatchObject({
        state: "ready",
        entries: [{ command, outcome: { kind: "done" } }],
      })
      // It is on now, so there is nothing to start.
      expect(
        setupWords(reading, NOW, {}, [setup])?.choices.find(
          ({ has }) => has !== null
        )?.name
      ).toBe(name)
    }
  )

  it.each(BEST_SETUPS.map((setup) => [setup.name, setup] as const))(
    "gives the bot with real money %s with one command, and changes nothing else",
    async (name, setup) => {
      const newest = {
        ...REAL_BOT,
        shares: true,
        engine: ENGINE_VERSION,
        sets: true,
        grows: true,
      }
      for (const isOn of [false, true]) {
        const tools = bench(REAL)
        await writeBotStatus(tools.store, REAL, newest)
        // A size and a limit that no start would set.
        const own: BotCommand = {
          kind: "money",
          money: {
            bankroll: 0,
            sizing: { kind: "contracts", contracts: 10 },
            minTrade: 0,
            maxTrade: null,
          },
          limits: { ...PAPER_LIMITS, maxDailyLoss: 60_000_000 },
          newAccount: false,
        }
        valueOf(await sendCommand(tools, own))
        if (isOn)
          valueOf(await sendCommand(tools, { kind: "arm", forMs: null }))
        const { control: before } = await readBotControl(tools.store, REAL)
        expect(before.enabled).toBe(isOn)
        tools.clock.now += MINUTE
        // What the button of a setup sends for it.
        const command = setupWords(
          valueOf(await readBot(tools)),
          tools.clock.now,
          {},
          [setup]
        )?.choices.find((choice) => choice.name === name)?.command
        const plan = planOfSetup(setup, newest)?.plan
        if (!command || !plan) throw new Error("The card does not offer it.")
        const { reading, commands } = valueOf(await sendCommand(tools, command))
        const now = tools.clock.now
        expect((await readBotControl(tools.store, REAL)).control).toEqual({
          ...before,
          plan,
          revision: now,
          updatedTs: now,
        })
        expect(commands.state === "ready" && commands.entries[0]).toMatchObject(
          { command, outcome: { kind: "done" } }
        )
        // The bot on paper heard nothing of it.
        expect((await readBotControl(tools.store, owner)).problem).toBe(
          "missing"
        )
        expect(
          setupWords(reading, now, {}, [setup])?.choices.flatMap(
            ({ has, name }) => (has === null ? [] : [[name, has]])
          )
        ).toEqual([
          [
            name,
            isOn ? "The bot is on with this." : "The next start trades this.",
          ],
        ])
      }
    }
  )

  it("starts over with commands that were damaged, since it sets all of them", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, { ...TODAY, openEnds: true })
    await tools.store.write("bot/owner/control.json", "{")
    const { reading } = valueOf(await sendCommand(tools, OVER))
    expect(reading).toMatchObject({
      controlProblem: null,
      permission: { ok: true },
      control: { money: { bankroll: DEFAULT_MONEY.bankroll } },
    })
  })

  it("changes nothing when it cannot start over", async () => {
    const newer = STRATEGY_VERSIONS.find(({ rule }) => engineNeeded(rule) > 1)
    const cases: [object, BotCommand, string, string][] = [
      [STATUS, OVER, "old_bot", "ignores trading settings"],
      [TODAY, OVER, "old_bot", "an end to its permission"],
      [
        { ...TODAY, openEnds: true },
        { ...OVER, strategy: `version:${newer?.id}` },
        "old_bot",
        "Update the bot first",
      ],
      [
        { ...TODAY, openEnds: true },
        { ...OVER, strategy: "version:gone@1" },
        "no_such_strategy",
        "not there any more",
      ],
      [
        { ...TODAY, openEnds: true },
        { kind: "start_over", legs: TWO },
        "old_bot",
        "trades one strategy on Bitcoin",
      ],
      [
        { ...TODAY, openEnds: true, sets: true },
        {
          kind: "start_over",
          legs: TWO.map((leg) => ({
            ...leg,
            strategy: `version:${newer?.id}`,
          })),
        },
        "old_bot",
        "Update the bot first",
      ],
      [
        { ...TODAY, openEnds: true, sets: true },
        {
          kind: "start_over",
          legs: TWO.map((leg) => ({ ...leg, strategy: "version:gone@1" })),
        },
        "no_such_strategy",
        "not there any more",
      ],
      [
        { ...TODAY, openEnds: true, sets: true },
        {
          kind: "start_over",
          legs: TWO.map((leg) => ({ ...leg, id: "same" })),
        },
        "bad_plan",
        'both named "same"',
      ],
    ]
    for (const [status, command, reason, error] of cases) {
      const tools = bench()
      await writeBotStatus(tools.store, owner, { ...STATUS, ...status })
      const before = await readBotControl(tools.store, owner)
      expect(await sendCommand(tools, command)).toMatchObject({
        ok: false,
        refusal: { reason, error: expect.stringContaining(error) },
      })
      expect(await readBotControl(tools.store, owner)).toEqual(before)
    }
  })

  it("starts over with paper money only", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, { ...TODAY, openEnds: true })
    await setBotPlan(tools.store, owner, NOW, {
      mode: "demo",
      plan: defaultPlan(),
      flattenOnStop: false,
    })
    expect(await sendCommand(tools, OVER)).toMatchObject({
      ok: false,
      status: 409,
      refusal: { reason: "not_paper" },
    })
    // The account of the bot with real money is the one at Kalshi.
    expect(await sendCommand(bench(REAL), OVER)).toMatchObject({
      ok: false,
      status: 400,
    })
    for (const wrong of [
      { strategy: "mine" },
      { legs: [{ id: "btc" }] },
      { legs: "all" },
      {},
    ])
      expect(
        await sendCommand(bench(), { kind: "start_over", ...wrong })
      ).toMatchObject({ ok: false, status: 400 })
    expect(
      await sendCommand(bench(REAL), { kind: "start_over", legs: TWO })
    ).toMatchObject({ ok: false, status: 400 })
  })

  it("no longer takes a bare number of contracts, nor a disarm", async () => {
    for (const old of [{ kind: "size", contracts: 5 }, { kind: "disarm" }])
      expect(await sendCommand(bench(), old)).toMatchObject({
        ok: false,
        status: 400,
      })
  })

  it("has a field for every limit the bot knows", () => {
    expect(LIMIT_FIELDS.map(({ key }) => key).sort()).toEqual(
      Object.keys(DEFAULT_LIMITS).sort()
    )
  })

  it("is refused without file storage", async () => {
    const tools = bench(owner, memoryStore())
    expect(await sendCommand(tools, { kind: "stop" })).toMatchObject({
      ok: false,
      status: 503,
      refusal: { reason: "no_file_storage" },
    })
  })

  it("arms real money until the owner stops it, and leaves the bot on paper alone", async () => {
    const paper = bench()
    const real = { ...paper, viewer: REAL }
    await writeBotStatus(real.store, REAL, REAL_BOT)
    const arm: BotCommand = { kind: "arm", forMs: null }
    const { reading } = valueOf(await sendCommand(real, arm))
    expect(reading).toMatchObject({
      side: "real",
      permission: { ok: true },
      control: { enabled: true, mode: "live", armedTs: NOW, armedUntil: null },
    })
    expect(await entriesOf(real)).toMatchObject([
      { command: arm, outcome: { kind: "done" } },
    ])
    // Neither armed nor told anything.
    expect((await readBotControl(paper.store, owner)).problem).toBe("missing")
    expect(await entriesOf(paper)).toEqual([])

    paper.clock.now += MINUTE
    const stopped = valueOf(await sendCommand(real, { kind: "stop" }))
    expect(stopped.reading.permission.ok).toBe(false)
    expect(stopped.reading.control.enabled).toBe(false)
  })

  it("does not start real money while no bot is there to read it, so that nothing trades later by itself", async () => {
    const real = bench(REAL)
    const refused = async (error: string): Promise<void> => {
      for (const forMs of [null, HOUR])
        expect(await sendCommand(real, { kind: "arm", forMs })).toMatchObject({
          ok: false,
          status: 409,
          refusal: { reason: "no_bot", error },
        })
      expect((await readBotControl(real.store, REAL)).control.enabled).toBe(
        false
      )
    }
    await refused(
      "No bot for real money has reported yet, so it cannot be started. Start or update the bot's program first."
    )
    // The one on paper is another bot.
    await writeBotStatus(real.store, owner, { ...REPORT, openEnds: true })
    await refused(
      "No bot for real money has reported yet, so it cannot be started. Start or update the bot's program first."
    )
    await writeBotStatus(real.store, REAL, {
      ...REAL_BOT,
      heartbeatTs: NOW - MINUTE - 1,
    })
    await refused(
      "The bot's program is not running, so real money cannot be started. Start the program first."
    )
    // It reports, but nobody holds the lease: after a clean end, and on books that cannot be read.
    await writeBotStatus(real.store, REAL, {
      ...REAL_BOT,
      shift: { ...REAL_BOT.shift, leaseUntil: 0 },
    })
    await refused(
      "No bot can trade with real money right now, so it cannot be started. Wait until the bot's program is back."
    )
    await writeBotStatus(real.store, REAL, {
      ...REAL_BOT,
      state: "halted",
      problem: "The saved books cannot be read.",
      shift: { ...REAL_BOT.shift, leaseUntil: REAL_BOT.heartbeatTs },
    })
    await refused(
      "No bot can trade with real money right now, so it cannot be started. The saved books cannot be read."
    )
    await writeBotStatus(real.store, REAL, {
      ...REAL_BOT,
      problem: "There is no key for real money.",
    })
    await refused(
      "The bot cannot trade with real money yet, so it cannot be started. There is no key for real money."
    )
    await writeBotStatus(real.store, REAL, {
      ...REAL_BOT,
      heartbeatTs: NOW - MINUTE,
    })
    valueOf(await sendCommand(real, { kind: "arm", forMs: null }))
    // A stop needs nobody there.
    real.clock.now += HOUR
    valueOf(await sendCommand(real, { kind: "stop" }))
  })

  it("starts real money at half of the Kelly stake, with no limit that is an amount of money", async () => {
    const real = bench(REAL)
    await writeBotStatus(real.store, REAL, REAL_BOT)
    const before = valueOf(await readBot(real)).control
    expect(before).toMatchObject({ money: REAL_MONEY, limits: REAL_LIMITS })
    expect(before.money?.sizing).toEqual({ kind: "kelly", fraction: 0.5 })
    expect(before.limits).toMatchObject({
      maxOrderContracts: null,
      maxMarketLoss: null,
      maxOpenLoss: null,
      maxDailyLoss: null,
      maxTotalLoss: null,
      maxDrawdown: null,
    })
    // A start changes none of it.
    const armed = valueOf(await sendCommand(real, { kind: "arm", forMs: HOUR }))
    expect(armed.reading.control).toMatchObject({
      money: before.money,
      limits: before.limits,
    })
  })

  it.each([
    ["real money", REAL],
    ["paper", owner],
  ])("takes a limit away when the owner says so: %s", async (_, viewer) => {
    const tools = bench(viewer)
    const limits = {
      ...DEFAULT_LIMITS,
      maxOrderContracts: null,
      maxDailyLoss: null,
    }
    const command = { kind: "limits", limits }
    const { reading } = valueOf(await sendCommand(tools, command))
    expect(reading.control.limits).toEqual(limits)
  })

  it("does not take a limit away from an older bot, which would not understand it", async () => {
    const tools = bench()
    await writeBotStatus(tools.store, owner, REPORT)
    const limits = { ...DEFAULT_LIMITS, maxDailyLoss: null }
    for (const command of [
      { kind: "limits", limits },
      { ...(COMMANDS.find(({ kind }) => kind === "money") ?? {}), limits },
    ])
      expect(await sendCommand(tools, command)).toMatchObject({
        ok: false,
        status: 409,
        refusal: { reason: "old_bot" },
      })
    expect((await readBotControl(tools.store, owner)).problem).toBe("missing")
  })

  it("never arms the bot on paper for real money, and writes down that it was asked", async () => {
    const tools = bench()
    await setBotPlan(tools.store, owner, NOW - MINUTE, {
      mode: "live",
      plan: defaultPlan(),
      flattenOnStop: false,
    })
    const before = await readBotControl(tools.store, owner)
    const answer = await sendCommand(tools, { kind: "arm", forMs: HOUR })
    expect(answer).toMatchObject({
      ok: false,
      status: 409,
      refusal: { reason: "not_paper" },
    })
    expect(await readBotControl(tools.store, owner)).toEqual(before)
    expect(before.control).toMatchObject({ enabled: false, armedUntil: 0 })
    expect(await entriesOf(tools)).toMatchObject([
      { command: { kind: "arm", forMs: HOUR }, outcome: { kind: "refused" } },
    ])
  })

  it.each([
    ["32 days", 32 * 24 * HOUR],
    ["no end", null],
  ])("arms for as long as the owner says: %s", async (_, forMs) => {
    for (const viewer of [owner, REAL]) {
      const tools = bench(viewer)
      await writeBotStatus(tools.store, viewer, {
        ...REAL_BOT,
        mode: viewer === REAL ? "live" : "paper",
      })
      const sent = await sendCommand(tools, { kind: "arm", forMs })
      expect(valueOf(sent).reading.control).toMatchObject({
        enabled: true,
        armedUntil: forMs === null ? null : NOW + forMs,
      })
    }
  })

  it.each([
    ["32 days", 32 * 24 * HOUR],
    ["no end", null],
  ])(
    "does not arm an older bot for longer than it knows: %s",
    async (_, forMs) => {
      const tools = bench()
      await writeBotStatus(tools.store, owner, REPORT)
      const answer = await sendCommand(tools, { kind: "arm", forMs })
      expect(answer).toMatchObject({
        ok: false,
        status: 409,
        refusal: {
          reason: "old_bot",
          error:
            "The bot on your server is an older version. It needs every limit and an end to its permission, 31 days ahead at most. Update the bot on its server, then try again.",
        },
      })
      expect((await readBotControl(tools.store, owner)).problem).toBe("missing")
      expect((await entriesOf(tools))[0]?.outcome?.kind).toBe("refused")
    }
  )

  it("does not arm on a plan that cannot be traded", async () => {
    const tools = bench()
    await setBotPlan(tools.store, owner, NOW - MINUTE, {
      mode: "paper",
      plan: {
        ...planFor(LEARNED_ODDS),
        counted: true,
        checksum: ruleChecksum(defaultPlan().rule),
      },
      flattenOnStop: false,
    })
    const answer = await sendCommand(tools, { kind: "arm", forMs: HOUR })
    expect(answer).toMatchObject({
      ok: false,
      status: 409,
      refusal: { reason: "bad_plan" },
    })
    expect((await readBotControl(tools.store, owner)).control.enabled).toBe(
      false
    )
  })

  describe("to move to another version", () => {
    const COMMIT = "c".repeat(40)
    const MOVE: BotCommand = {
      kind: "move",
      commit: COMMIT,
      strategies: { paper: "learned-odds@4", real: null },
    }
    const RELEASE: BotRelease = {
      checkedTs: NOW - MINUTE,
      current: { commit: "b".repeat(40), ts: NOW - 5 * HOUR },
      ready: {
        commit: COMMIT,
        ts: NOW - HOUR,
        readyTs: NOW - 30 * MINUTE,
        changes: ["A change"],
        count: 1,
      },
      previous: null,
      strategies: { [COMMIT]: ["learned-odds@4"] },
      move: null,
      problem: null,
    }

    it("asks the server, for both bots at once, and changes nothing about them", async () => {
      const tools = bench()
      await changeBotRelease(tools.store, owner, () => RELEASE)
      const before = valueOf(await readBot(tools))
      expect(before.release).toEqual(RELEASE)
      const answer = valueOf(await sendCommand(tools, MOVE))
      expect(answer.reading.release?.move).toMatchObject({
        commit: COMMIT,
        strategies: { paper: "learned-odds@4", real: null },
        state: "asked",
        askedTs: NOW,
      })
      expect(answer.entry.outcome?.kind).toBe("done")
      expect(answer.reading.control).toEqual(before.control)
      const real = valueOf(await readBot(bench(REAL, tools.store)))
      expect(real.release).toEqual(answer.reading.release)
      expect((await entriesOf(tools)).map(({ command }) => command)).toEqual([
        MOVE,
      ])
    })

    it("shows the newest changes of a long list, and how many there are in all", async () => {
      const tools = bench()
      const changes = Array.from({ length: 60 }, (_, n) => `Change ${60 - n}`)
      const ready = RELEASE.ready && { ...RELEASE.ready, changes, count: 60 }
      await changeBotRelease(tools.store, owner, () => ({ ...RELEASE, ready }))
      const shown = valueOf(await readBot(tools)).release?.ready
      expect(shown?.changes).toEqual(changes.slice(0, NEWEST_CHANGES))
      expect(shown?.count).toBe(60)
    })

    it("names the plans that its strategies were picked for, and is refused once a bot has another one", async () => {
      const tools = bench()
      const real = bench(REAL, tools.store)
      await changeBotRelease(tools.store, owner, () => RELEASE)
      // Nothing is to be picked while nobody knows which strategies are new.
      expect(valueOf(await readBot(tools))).not.toHaveProperty("plans")
      const offered = {
        ...RELEASE,
        strategies: { ...RELEASE.strategies, [RELEASE.current.commit]: [] },
      }
      await changeBotRelease(tools.store, owner, () => offered)
      await assignRule(tools.store, REAL, NOW - MINUTE, LEARNED_ODDS)
      const plans = { paper: null, real: planFor(LEARNED_ODDS) }
      for (const page of [tools, real])
        expect(valueOf(await readBot(page)).plans).toEqual(plans)
      const strategies = { paper: "learned-odds@4", real: "learned-odds@4" }
      const press = moveTo(COMMIT, strategies, plans)

      await assignRule(tools.store, REAL, NOW, LADDER_ABOVE_98)
      const now = { ...plans, real: planFor(LADDER_ABOVE_98) }
      const refused = await sendCommand(tools, press)
      expect(refused).toMatchObject({
        ok: false,
        status: 409,
        refusal: { reason: "plan_changed", botNow: { plans: now } },
      })
      expect(!refused.ok && refused.refusal.error).toContain(
        "The strategies of the bot with real money have changed"
      )
      expect(valueOf(await readBot(tools)).release).toEqual(offered)

      // A bot that keeps what it has does not hold up the move.
      const again = moveTo(COMMIT, strategies, now)
      const { reading, entry } = valueOf(await sendCommand(tools, again))
      expect(reading.release?.move).toMatchObject({
        strategies,
        onPlan: { paper: "none", real: planKey(now.real) },
      })
      expect(entry.command).toEqual(again)
      expect((await entriesOf(tools))[0]?.command).toEqual(again)
    })

    it("has no plan to show of a bot whose commands cannot be read", async () => {
      const tools = bench()
      await changeBotRelease(tools.store, owner, () => ({
        ...RELEASE,
        strategies: { ...RELEASE.strategies, [RELEASE.current.commit]: [] },
      }))
      await tools.store.write("bot/owner/real/control.json", "{")
      expect(valueOf(await readBot(tools)).plans).toEqual({ paper: null })
    })

    it("is refused while one is under way, and for a version that is not ready", async () => {
      const tools = bench()
      const refused = {
        ok: false,
        status: 409,
        refusal: { reason: "not_ready" },
      }
      expect(await sendCommand(tools, MOVE)).toMatchObject(refused)
      await changeBotRelease(tools.store, owner, () => RELEASE)
      expect(
        await sendCommand(tools, { ...MOVE, commit: "d".repeat(40) })
      ).toMatchObject(refused)
      valueOf(await sendCommand(tools, MOVE))
      expect(await sendCommand(tools, MOVE)).toMatchObject(refused)
    })

    it("goes back only to a version that reads the settings of the bot with real money", async () => {
      const tools = bench()
      const real = bench(REAL, tools.store)
      const BEFORE = "a".repeat(40)
      const back = {
        ...MOVE,
        commit: BEFORE,
        strategies: { paper: null, real: null },
      }
      const release = {
        ...RELEASE,
        previous: { commit: BEFORE, ts: NOW - 24 * HOUR },
      }
      await changeBotRelease(tools.store, owner, () => release)
      await writeBotStatus(tools.store, REAL, { ...REPORT, movesCash: true })
      const stays = setMoney({ bankroll: 0, moveCash: false })
      valueOf(await sendCommand(real, stays))
      // Whichever of the two pages asks: both bots move.
      for (const page of [tools, real]) {
        const answer = await sendCommand(page, back)
        expect(answer).toMatchObject({ ok: false, status: 409 })
        expect(!answer.ok && answer.refusal.error).toContain("would not trade")
      }
      expect(valueOf(await readBot(tools)).release).toEqual(release)
      // A version that has said that it reads the setting.
      const reads = { ...release, settings: { [BEFORE]: ["moveCash"] } }
      await changeBotRelease(tools.store, owner, () => reads)
      valueOf(await sendCommand(tools, back))
      // Every bot with real money counts, also a new one of the list.
      await changeBotRelease(tools.store, owner, () => release)
      valueOf(await sendCommand(real, setMoney({ bankroll: 0 })))
      const id = "b00001"
      await changeBotList(tools.store, owner, (bots) =>
        addBot(bots, {
          ...{ id, name: "Ether", side: "real", series: "KXETH15M" },
          ...{ share: 4_000, version: null, createdTs: NOW },
        })
      )
      const listed = { ...REAL, botId: id }
      const money = (await readBotControl(tools.store, REAL)).control.money
      if (!money) throw new Error("The bot has no settings.")
      const set = (moveCash?: false) =>
        changeBotControl(tools.store, listed, NOW, () => ({
          money: { ...money, ...(moveCash === false && { moveCash }) },
        }))
      await set(false)
      expect(await sendCommand(tools, back)).toMatchObject({ status: 409 })
      // With the setting on there is nothing that an older one could not read.
      await set()
      valueOf(await sendCommand(tools, back))
    })

    it("leaves the rest of the page readable when the versions cannot be read", async () => {
      const tools = bench(
        owner,
        breaking(blobStore(), (name) => name.endsWith("release.json"))
      )
      expect(valueOf(await readBot(tools)).release).toBeNull()
    })
  })

  describe("to trade in another account at Kalshi", () => {
    const IN_SUBACCOUNT: BotCommand = { kind: "kalshi_account", subaccount: 3 }
    const ACCOUNTS: BotAccounts = {
      used: 0,
      usable: [
        { subaccount: 0, cash: 500_000_000, cashElsewhere: 0 },
        { subaccount: 3, cash: 100_000_000, cashElsewhere: 0 },
      ],
      isBound: false,
    }
    /** What the server makes of the command when the bot has said this about its accounts. */
    const answerTo = async (
      accounts: Partial<BotAccounts> | null,
      command: unknown = IN_SUBACCOUNT
    ) => {
      const tools = bench(REAL)
      await writeBotStatus(tools.store, REAL, {
        ...REAL_BOT,
        ...(accounts && { accounts: { ...ACCOUNTS, ...accounts } }),
      })
      const before = await readBotControl(tools.store, REAL)
      const answer = await sendCommand(tools, command)
      const { control } = await readBotControl(tools.store, REAL)
      return { tools, answer, before: before.control, control }
    }

    it("names the account and changes nothing else", async () => {
      const { tools, answer, before, control } = await answerTo({})
      const { reading, entry } = valueOf(answer)
      const { revision, updatedTs } = control
      expect(control).toEqual({ ...before, revision, updatedTs, subaccount: 3 })
      expect(reading.control).toEqual(control)
      expect(entry).toMatchObject({
        command: IN_SUBACCOUNT,
        outcome: { kind: "done", revision },
      })
      // The line can be read again, and says what it was.
      const [line] = await entriesOf(tools)
      expect(line && commandWords(line).title).toBe(
        "Trade in subaccount 3 at Kalshi"
      )
      const paper = await readBotControl(tools.store, owner)
      expect(paper.problem).toBe("missing")
    })

    it.each<{
      about: string
      accounts: Partial<BotAccounts> | null
      reason: string
      says: RegExp
    }>([
      {
        about: "while the bot has something open",
        accounts: { isBound: true },
        reason: "bad_account",
        says: /still has orders, or contracts without a result, in the main account/,
      },
      {
        about: "that the key can't use",
        accounts: { usable: ACCOUNTS.usable?.slice(0, 1) },
        reason: "bad_account",
        says: /can't use subaccount 3/,
      },
      {
        about: "before Kalshi has listed any",
        accounts: { usable: null },
        reason: "bad_account",
        says: /has not said yet/,
      },
      {
        about: "of a bot that would take it for damaged commands",
        accounts: null,
        reason: "old_bot",
        says: /older version/,
      },
    ])("is refused $about", async ({ accounts, reason, says }) => {
      const { tools, answer, before, control } = await answerTo(accounts)
      expect(answer).toMatchObject({
        ok: false,
        status: 409,
        refusal: { reason, error: expect.stringMatching(says) as string },
      })
      expect(control).toEqual(before)
      expect((await entriesOf(tools))[0]?.outcome).toMatchObject({
        kind: "refused",
      })
    })

    it("is refused in other words before a bot has reported", async () => {
      const tools = bench(REAL)
      await sendCommand(tools, { kind: "stop" })
      expect(await sendCommand(tools, IN_SUBACCOUNT)).toMatchObject({
        ok: false,
        status: 409,
        refusal: {
          reason: "no_bot",
          error: expect.stringMatching(/has reported yet/) as string,
        },
      })
    })

    it("can be taken back while the bot waits to go there", async () => {
      const { tools } = await answerTo({})
      await writeBotStatus(tools.store, REAL, {
        ...REAL_BOT,
        accounts: { ...ACCOUNTS, isBound: true },
      })
      valueOf(
        await sendCommand(tools, { kind: "kalshi_account", subaccount: 0 })
      )
      const { control } = await readBotControl(tools.store, REAL)
      expect(control.subaccount).toBe(0)
    })

    it("is not for paper money, and no other number is one", async () => {
      expect(await sendCommand(bench(), IN_SUBACCOUNT)).toMatchObject({
        ok: false,
        status: 400,
      })
      for (const subaccount of [-1, 64, 1.5, "3", null, undefined]) {
        const { answer } = await answerTo({}, { ...IN_SUBACCOUNT, subaccount })
        expect(answer).toMatchObject({ ok: false, status: 400 })
      }
    })
  })

  describe("to clear an order", () => {
    it("names the order in the bot's commands, arms nothing, and can be given twice", async () => {
      const tools = bench()
      await writeBotStatus(tools.store, owner, STUCK)
      const answer = valueOf(await sendCommand(tools, CLEAR))
      expect(answer.reading.control).toMatchObject({
        clearedOrders: [LOST.clientId],
        enabled: false,
        armedUntil: 0,
      })
      expect(answer.entry).toMatchObject({
        command: CLEAR,
        outcome: { kind: "done", revision: answer.reading.control.revision },
      })
      expect(lostOrders(answer.reading, NOW)).toEqual([])
      tools.clock.now += MINUTE
      const again = valueOf(await sendCommand(tools, CLEAR))
      expect(again.reading.control).toEqual(answer.reading.control)
      expect((await entriesOf(tools)).map(({ command }) => command)).toEqual([
        CLEAR,
        CLEAR,
      ])
    })

    it("is refused for an order that the bot does not show", async () => {
      const tools = bench()
      const refused = {
        ok: false,
        status: 409,
        refusal: { reason: "no_such_order" },
      }
      expect(await sendCommand(tools, CLEAR)).toMatchObject(refused)
      await writeBotStatus(tools.store, owner, STATUS)
      expect(await sendCommand(tools, CLEAR)).toMatchObject(refused)
      expect((await readBotControl(tools.store, owner)).problem).toBe("missing")
    })

    it.each([
      { status: "resting" as const },
      { status: "pending" as const },
      // Its last chance to trade was less than two minutes ago.
      { expiresTs: NOW - 90 * SECOND },
    ])("is refused while it can still get an answer: %j", async (changes) => {
      const tools = bench()
      await writeBotStatus(tools.store, owner, {
        ...STUCK,
        openOrders: [{ ...LOST, ...changes }],
      })
      expect(await sendCommand(tools, CLEAR)).toMatchObject({
        ok: false,
        status: 409,
        refusal: { reason: "not_lost" },
      })
      expect((await readBotControl(tools.store, owner)).problem).toBe("missing")
      expect((await entriesOf(tools))[0]?.outcome?.kind).toBe("refused")
    })

    it("is not carried out when it cannot be written down", async () => {
      const store = blobStore()
      await writeBotStatus(store, owner, STUCK)
      const tools = bench(
        owner,
        breaking(store, (name) => name.includes("/command-record/"))
      )
      expect(await sendCommand(tools, CLEAR)).toMatchObject({
        ok: false,
        status: 503,
        refusal: { reason: "not_written_down" },
      })
      expect((await readBotControl(store, owner)).problem).toBe("missing")
    })
  })

  describe("that cannot be written down", () => {
    const page = `${commandRecord(owner)}000000001.json`

    it.each(COMMANDS.filter(({ kind }) => kind !== "stop"))(
      "$kind is not carried out while the list is damaged",
      async (command) => {
        const tools = bench()
        await tools.store.write(page, "{ not json")
        const answer = await sendCommand(tools, command)
        expect(answer).toMatchObject({
          ok: false,
          status: 409,
          refusal: { reason: "not_written_down" },
        })
        expect(!answer.ok && answer.refusal.error).toContain(page)
        expect((await readBotControl(tools.store, owner)).problem).toBe(
          "missing"
        )
      }
    )

    it.each(COMMANDS.filter(({ kind }) => kind !== "stop"))(
      "$kind is not carried out while the list does not answer",
      async (command) => {
        const store = blobStore()
        const tools = bench(
          owner,
          breaking(store, (name) => name.includes("/command-record/"))
        )
        expect(await sendCommand(tools, command)).toMatchObject({
          ok: false,
          status: 503,
          refusal: { reason: "not_written_down" },
        })
        expect((await readBotControl(store, owner)).problem).toBe("missing")
      }
    )

    it("a stop is carried out all the same, and the answer says so", async () => {
      const store = blobStore()
      valueOf(
        await sendCommand(bench(owner, store), { kind: "arm", forMs: HOUR })
      )
      const tools = bench(
        owner,
        breaking(store, (name) => name.includes("/command-record/"))
      )
      tools.clock.now += MINUTE
      const answer = valueOf(await sendCommand(tools, { kind: "stop" }))
      expect(answer.logged).toBe(false)
      expect(answer.commands).toEqual({ state: "unreachable" })
      const { control } = await readBotControl(store, owner)
      expect(control.enabled).toBe(false)
    })
  })

  it("that file storage does not take is written down as failed", async () => {
    const store = blobStore()
    const tools = bench(
      owner,
      breaking(store, (name) => name.endsWith("/control.json"))
    )
    const answer = await sendCommand(tools, { kind: "arm", forMs: HOUR })
    expect(answer).toMatchObject({
      ok: false,
      status: 503,
      refusal: { reason: "unreachable" },
    })
    expect(await entriesOf(tools)).toMatchObject([
      { command: { kind: "arm" }, outcome: { kind: "failed" } },
    ])
  })
})

const signal = (n: number): SignalLine => ({
  kind: "signal",
  ts: NOW - HOUR + n * SECOND,
  runId: "run-1",
  ticker: "KXBTC15M-26DEC281430-30",
  closeTs: NOW + 8 * MINUTE,
  side: "yes",
  reason: `Signal number ${n}`,
  quote: {
    ts: NOW - HOUR + n * SECOND - 2_400,
    bid: 5_200,
    bidQty: 4_200,
    ask: 5_400,
    askQty: 3_100,
  },
  book: null,
  model: 0.6,
  blended: 0.58,
  index: 88_412.5,
  order: null,
  refused: "The price is 2.4 seconds old. The limit is 2 seconds.",
})

/** Writes `count` lines to the log and returns them, oldest first. */
async function writeLog(
  { store, viewer }: BotTools,
  count: number
): Promise<SignalEntry[]> {
  const entries: SignalEntry[] = []
  let head = NO_SIGNALS
  for (let n = 1; n <= count; n++) {
    const entry = chainSignal(head, signal(n))
    entries.push(entry)
    head = { seq: entry.seq, hash: entry.hash }
  }
  await appendSignals(store, viewer, entries)
  return entries
}

const endOf = (entries: readonly SignalEntry[]) => {
  const last = entries.at(-1)
  if (!last) throw new Error("The log is empty.")
  return { seq: last.seq, hash: last.hash }
}

const order = (n: number, changes: Partial<Order> = {}): Order => ({
  clientId: `run-1-${String(n).padStart(4, "0")}`,
  orderId: `paper-${n}`,
  ticker: "KXBTC15M-26DEC281430-30",
  book: "bid",
  price: 5_400,
  qty: 500,
  tif: "ioc",
  postOnly: false,
  reduceOnly: false,
  expiresTs: NOW - HOUR + n * SECOND + 3 * SECOND,
  reason: `Reason number ${n}`,
  status: "filled",
  filledQty: 500,
  avgPrice: 5_400,
  fees: 90_000,
  createdTs: NOW - HOUR + n * SECOND,
  updatedTs: NOW - HOUR + n * SECOND + 300,
  error: null,
  ...changes,
})

describe("the owner's own price", () => {
  const PRICE = {
    ticker: "KXBTC15M-26DEC281430-30",
    side: "yes" as const,
    price: 5_400,
  }
  const ask = { check: false, run: null, before: null }

  it("is kept with its time, replaced by a newer one and taken away", async () => {
    const tools = bench()
    expect(valueOf(await saveOwnPrice(tools, PRICE))).toEqual({
      state: "ready",
      trades: [{ ...PRICE, ts: NOW }],
    })
    await saveOwnPrice(tools, { ...PRICE, price: 5_500 })
    expect(valueOf(await readHistory(tools, ask)).own).toEqual({
      state: "ready",
      trades: [{ ...PRICE, price: 5_500, ts: NOW }],
    })
    await saveOwnPrice(tools, { ...PRICE, price: null })
    expect(valueOf(await readHistory(tools, ask)).own).toEqual({
      state: "ready",
      trades: [],
    })
  })

  it("is one list for both bots, because it is about the contract", async () => {
    const store = blobStore()
    const on = (side: "paper" | "real") => bench({ ...owner, side }, store)
    await saveOwnPrice(on("real"), PRICE)
    expect(valueOf(await readHistory(on("paper"), ask)).own).toEqual({
      state: "ready",
      trades: [{ ...PRICE, ts: NOW }],
    })
  })

  it("is refused when it is no price, no side or no market", async () => {
    const tools = bench()
    for (const price of [0, 10_000, -100, 54.5, "5400", undefined])
      expect(await saveOwnPrice(tools, { ...PRICE, price })).toMatchObject({
        ok: false,
        status: 400,
        refusal: { reason: "bad_price" },
      })
    for (const wrong of [
      { ...PRICE, side: "up" },
      { ...PRICE, ticker: "TEST" },
      { ...PRICE, ticker: 7 },
    ])
      expect(await saveOwnPrice(tools, wrong)).toMatchObject({
        ok: false,
        status: 400,
        refusal: { reason: "bad_request" },
      })
    expect((await tools.store.list("", null)).documents).toEqual([])
  })

  it("is refused without permission or file storage", async () => {
    expect(await saveOwnPrice(bench(member), PRICE)).toMatchObject({
      ok: false,
      status: 403,
    })
    expect(
      await saveOwnPrice(bench(owner, memoryStore()), PRICE)
    ).toMatchObject({ ok: false, status: 503 })
  })

  it("never writes over a list that it cannot read, and says so", async () => {
    const tools = bench()
    await tools.store.write("bot/owner/own-trades.json", "{")
    expect(await saveOwnPrice(tools, PRICE)).toMatchObject({
      ok: false,
      status: 409,
      refusal: { reason: "not_written_down" },
    })
    expect(valueOf(await readHistory(tools, ask)).own).toEqual({
      state: "damaged",
    })
  })

  it("says so when storage does not answer, and still reads the rest", async () => {
    const tools = bench(
      owner,
      breaking(blobStore(), (name) => name.endsWith("own-trades.json"))
    )
    expect(await saveOwnPrice(tools, PRICE)).toMatchObject({
      ok: false,
      refusal: { reason: "unreachable" },
    })
    const history = valueOf(await readHistory(tools, ask))
    expect(history.own).toEqual({ state: "unreachable" })
    expect(history.log.state).toBe("ready")
  })
})

describe("the history", () => {
  const ask = { check: true, run: null, before: null }

  it("is refused without permission", async () => {
    expect(await readHistory(bench(member), ask)).toMatchObject({
      ok: false,
      status: 403,
      refusal: { reason: "not_allowed" },
    })
  })

  it("is refused without file storage", async () => {
    expect(await readHistory(bench(owner, memoryStore()), ask)).toMatchObject({
      ok: false,
      status: 503,
      refusal: { reason: "no_file_storage" },
    })
  })

  it("shows the chain check as passed when the log ends where the bot says", async () => {
    const tools = bench()
    const entries = await writeLog(tools, 12)
    const head = endOf(entries)
    await writeBotStatus(tools.store, owner, { ...STATUS, signals: head })
    const { check, log } = valueOf(await readHistory(tools, ask))
    expect(check).toEqual({
      ts: NOW,
      ok: true,
      count: 12,
      head,
      expected: head,
      at: null,
      problem: null,
      checkpoint: null,
      notes: [],
    })
    expect(log).toMatchObject({
      state: "ready",
      entries: [...entries].reverse(),
    })
    expect(check && checkWords(check, 12)).toMatchObject({
      ok: true,
      title: "The chain check passed",
    })
  })

  it("shows the chain check as broken at the line that was changed", async () => {
    const tools = bench()
    const entries = await writeLog(tools, 12)
    await writeBotStatus(tools.store, owner, {
      ...STATUS,
      signals: endOf(entries),
    })
    const name = "bot/owner/signals/0000000001.jsonl"
    const saved = await tools.store.read(name)
    const text = new TextDecoder().decode(saved?.body)
    expect(text).toContain("Signal number 7")
    await tools.store.write(
      name,
      text.replace("Signal number 7", "Signal number 77")
    )
    const { check } = valueOf(await readHistory(tools, ask))
    expect(check).toMatchObject({ ok: false, at: 7 })
    expect(check?.problem).toEqual(expect.any(String))
    expect(check && checkWords(check, 12)).toMatchObject({
      ok: false,
      title: "The signal log is broken at line 7",
    })
  })

  it("begins the check at the newest checkpoint, and at line 1 when every line is asked for", async () => {
    const tools = bench()
    const entries = await writeLog(tools, 2_250)
    await writeBotStatus(tools.store, owner, {
      ...STATUS,
      signals: endOf(entries),
    })
    // The first check has no checkpoint yet, and leaves one.
    expect(valueOf(await readHistory(tools, ask)).check).toMatchObject({
      ok: true,
      count: 2_250,
      checkpoint: null,
    })
    expect(valueOf(await readHistory(tools, ask)).check).toMatchObject({
      ok: true,
      count: 450,
      checkpoint: 2_000,
      head: endOf(entries),
    })
    const all = await readHistory(tools, { ...ask, check: "all" })
    expect(valueOf(all).check).toMatchObject({
      ok: true,
      count: 2_250,
      checkpoint: null,
    })
  })

  it("shows the chain check as broken when lines are missing at the end", async () => {
    const tools = bench()
    const entries = await writeLog(tools, 12)
    const later = chainSignal(endOf(entries), signal(13))
    await writeBotStatus(tools.store, owner, {
      ...STATUS,
      signals: { seq: later.seq, hash: later.hash },
    })
    const { check } = valueOf(await readHistory(tools, ask))
    expect(check).toMatchObject({ ok: false, count: 12 })
    expect(check && checkWords(check, 13).ok).toBe(false)
  })

  it("leaves the check out when it is not asked for, and lists the newest lines only", async () => {
    const tools = bench()
    const entries = await writeLog(tools, LOG_LINES + 130)
    await writeBotStatus(tools.store, owner, {
      ...STATUS,
      signals: endOf(entries),
    })
    const { check, log } = valueOf(
      await readHistory(tools, { ...ask, check: false })
    )
    expect(check).toBeNull()
    if (log.state !== "ready") throw new Error("The log was not read.")
    expect(log.entries).toHaveLength(LOG_LINES)
    expect(log.entries[0]?.seq).toBe(LOG_LINES + 130)
    expect(log.entries.at(-1)?.seq).toBe(131)
  })

  it("brings what the check against Kalshi found for this bot, the newest day first", async () => {
    const store = blobStore()
    const on = (viewer: BotOwner) =>
      readHistory(bench(viewer, store), { ...ask, check: false })
    const day = {
      ...{ comparedTs: NOW, orders: 1, markets: 1, runs: 1, unfollowed: 0 },
      ...{ waiting: 0, totals: null, differences: [], more: 0 },
    }
    const days = Array.from({ length: BOOK_DAYS_LISTED + 1 }, (_, n) => ({
      ...day,
      day: new Date(Date.UTC(2026, 10, 20 + n)).toISOString().slice(0, 10),
    }))
    await saveBooksCheck(store, REAL, { days })
    const last = days.at(-1)?.day
    const { books } = valueOf(await on(REAL))
    expect(books).toMatchObject({
      state: "ready",
      agreement: { through: last, comparedThrough: last, except: [] },
      cash: null,
      problem: null,
    })
    expect(
      books?.state === "ready" && books.days.map((one) => one.day)
    ).toEqual(
      days
        .slice(1)
        .map((one) => one.day)
        .reverse()
    )
    expect(valueOf(await on(owner)).books).toEqual({
      ...{ state: "ready", days: [], cash: null, problem: null },
      agreement: null,
    })
    // Bots that share the account share its days, and each has the cash of its own.
    const ether = { ...REAL, botId: "b00001" }
    const cash = {
      ...{ ts: NOW, booked: 40, kalshi: 40 },
      part: { of: 4_000, whole: 10_000 },
    }
    await saveBooksCheck(store, ether, { cash })
    expect(valueOf(await on(ether)).books).toEqual({ ...books, cash })
    expect(valueOf(await on(REAL)).books).toEqual(books)
  })

  it("says so when the check against Kalshi cannot be read, and still reads the rest", async () => {
    const store = breaking(blobStore(), (name) => name.includes("books-check"))
    const history = valueOf(await readHistory(bench(owner, store), ask))
    expect(history.books).toEqual({ state: "unreachable" })
    expect(history.log.state).toBe("ready")
  })

  it("pages back to the first line of the log, each line once, with what its signal cost", async () => {
    const tools = bench()
    const entries: SignalEntry[] = []
    let head = NO_SIGNALS
    // Signal 65 is the newest line of the second page, and its fill stands in the first.
    for (let n = 1; n <= 105; n++) {
      const sent = signal(n)
      if (sent.kind !== "signal") throw new Error("This is no signal.")
      const clientId = `run-1-${String(n).padStart(4, "0")}`
      const { ts } = sent
      const order = {
        clientId,
        book: "bid" as const,
        price: 5_500,
        qty: 100,
        expiresTs: null,
      }
      const line: SignalLine =
        n === 66
          ? {
              kind: "fill",
              ts,
              signal: 65,
              clientId: "run-1-0065",
              price: 5_500,
              qty: 100,
              fee: 0,
              maker: false,
              fillTs: ts,
            }
          : { ...sent, order, refused: null }
      const entry = chainSignal(head, line)
      entries.push(entry)
      head = { seq: entry.seq, hash: entry.hash }
    }
    await appendSignals(tools.store, owner, entries)
    const walk = async () => {
      const pages: number[][] = []
      const paid: unknown[] = []
      let beforeLine: number | null = null
      do {
        const history: BotHistory = valueOf(
          await readHistory(tools, {
            ...ask,
            check: false,
            beforeLine,
            most: 40,
          })
        )
        const { log } = history
        if (log.state !== "ready") throw new Error("The log was not read.")
        pages.push(log.entries.map(({ seq }) => seq))
        paid.push(log.costs.find(({ seq }) => seq === 65)?.paid)
        beforeLine = log.older ?? null
      } while (beforeLine !== null)
      return { pages, paid }
    }
    // Before the bot has said where its log ends, and after.
    for (const said of [false, true]) {
      if (said)
        await writeBotStatus(tools.store, owner, { ...STATUS, signals: head })
      const { pages, paid } = await walk()
      expect(pages.map((page) => page.length)).toEqual([40, 40, 25])
      expect(pages.flat()).toEqual(entries.map(({ seq }) => seq).reverse())
      expect(paid[1]).toBe(5_500)
    }
  })

  it("says that the orders need a database when there is none", async () => {
    const { orders } = valueOf(await readHistory(bench(), ask))
    expect(orders).toEqual({ state: "no_database" })
  })

  it("says so when the database does not answer, and still reads the rest", async () => {
    const tools: BotTools = {
      ...bench(),
      openDb: () => Promise.reject(new Error("no answer")),
    }
    const history = valueOf(await readHistory(tools, ask))
    expect(history.orders).toEqual({ state: "unreachable" })
    expect(history.log.state).toBe("ready")
    expect(history.commands).toEqual({ state: "ready", entries: [] })
  })

  it.each([
    ["with the table of payouts", MIGRATIONS],
    [
      "before that table is there",
      MIGRATIONS.filter(({ tag }) => tag < "0011"),
    ],
  ])(
    "shows a trade as settled at what it paid, %s",
    async (_name, migrations) => {
      const database = await openTestDatabase()
      try {
        await ensureSchema(database.db, migrations)
        const ticker = "KXBTC15M-26DEC281415-15"
        await saveBotHistory(database.db, owner, {
          run: {
            id: "run-1",
            mode: "paper",
            plan: defaultPlan(),
            limits: DEFAULT_LIMITS,
            limitChanges: [],
            startedTs: NOW - HOUR,
            updatedTs: NOW,
            endedTs: null,
            stopReason: null,
            pnl: 0,
            fees: 0,
          },
          // Ten contracts of YES at 30 cents, with a fee of 15 cents.
          fills: [
            {
              id: "fill",
              orderId: "order",
              clientId: "order",
              ticker,
              book: "bid",
              price: 3_000,
              qty: 1_000,
              fee: 150_000,
              ts: NOW - 20 * MINUTE,
              maker: false,
            },
          ],
        })
        const tools = bench(owner, blobStore(), database.db)
        const read = async () => valueOf(await readHistory(tools, ask)).record
        expect(await read()).toMatchObject({
          all: { trades: { settled: 0, waiting: 1 } },
        })

        await notePayouts(tools.store, [
          {
            ticker,
            eventTicker: "KXBTC15M-26DEC281415",
            seriesTicker: "KXBTC15M",
            closeTs: NOW - 7 * MINUTE,
            payout: 4_000,
            settledTs: NOW - MINUTE,
          },
        ])
        // Each contract brought 40 cents: ten cents more than it cost, less the fee.
        const settled = {
          state: "ready",
          all: { trades: { settled: 1, waiting: 0, net: 850_000 } },
        }
        expect(await read()).toMatchObject(settled)
        await copyPayouts(tools.store, database.db)
        expect(await read()).toMatchObject(settled)
      } finally {
        await database.close()
      }
    }
  )

  it("lists every order of a run with its reason, newest first, a page at a time", async () => {
    const database = await openTestDatabase()
    try {
      await ensureSchema(database.db)
      const run = {
        id: "run-1",
        mode: "paper" as const,
        plan: defaultPlan(),
        limits: DEFAULT_LIMITS,
        limitChanges: [
          {
            ts: NOW - 20 * MINUTE,
            limits: { ...DEFAULT_LIMITS, maxOpenOrders: 2 },
          },
        ],
        startedTs: NOW - HOUR,
        updatedTs: NOW,
        endedTs: null,
        stopReason: null,
        pnl: -4_250_000,
        fees: 610_000,
      }
      const orders = Array.from({ length: 130 }, (_, i) => order(i + 1))
      const equity = [
        { ts: NOW - HOUR, pnl: 0 },
        { ts: NOW - 30 * MINUTE, pnl: 2_210_000 },
        { ts: NOW, pnl: -4_250_000 },
      ]
      await saveBotHistory(database.db, owner, { run, orders, equity })
      await saveBotHistory(database.db, owner, {
        run: {
          ...run,
          id: "run-0",
          startedTs: NOW - 5 * HOUR,
          updatedTs: NOW - 4 * HOUR,
          endedTs: NOW - 4 * HOUR,
          stopReason: "expired",
        },
        orders: [order(1, { clientId: "run-0-0001", reason: "An older run" })],
      })
      // Somebody else's run is nobody else's business.
      await addTenant(database.db, member)
      await saveBotHistory(database.db, member, {
        run: { ...run, id: "run-9" },
        orders: [order(1)],
      })
      const tools = bench(owner, blobStore(), database.db)
      await writeBotStatus(tools.store, owner, STATUS)

      const { orders: first, record } = valueOf(await readHistory(tools, ask))
      // Two runs of this owner, 131 orders, and no fill that could have won or lost.
      expect(record).toMatchObject({
        state: "ready",
        mode: "paper",
        all: { orders: { sent: 131 }, trades: { settled: 0, winRate: null } },
        run: { orders: { sent: 130 } },
        // Every run is there, so an older one is never hidden behind a short new one.
        runs: [
          {
            id: "run-1",
            endedTs: null,
            markets: 0,
            sent: 130,
            pnl: -4_250_000,
          },
          { id: "run-0", stopReason: "expired", markets: 0, sent: 1 },
        ],
      })
      if (first.state !== "ready") throw new Error("No orders were read.")
      expect(first.runs.map(({ id }) => id)).toEqual(["run-1", "run-0"])
      // The page shows how the limits of a run changed.
      expect(first.runs[0]).toMatchObject({
        limits: DEFAULT_LIMITS,
        limitChanges: run.limitChanges,
      })
      expect(first.runId).toBe("run-1")
      expect(first.orders).toHaveLength(100)
      expect(first.orders[0]).toEqual(orders[129])
      expect(first.orders[0]?.reason).toBe("Reason number 130")
      expect(first.equity).toEqual(equity)
      expect(first.older).toEqual(expect.any(String))

      const second = valueOf(
        await readHistory(tools, { ...ask, check: false, before: first.older })
      ).orders
      if (second.state !== "ready") throw new Error("No orders were read.")
      expect(second.orders).toHaveLength(30)
      expect(second.orders.at(-1)).toEqual(orders[0])
      expect(second.older).toBeNull()

      const older = valueOf(
        await readHistory(tools, { ...ask, check: false, run: "run-0" })
      ).orders
      expect(older).toMatchObject({
        state: "ready",
        runId: "run-0",
        orders: [{ reason: "An older run" }],
      })

      const unknown = valueOf(
        await readHistory(tools, { ...ask, check: false, run: "run-9" })
      ).orders
      expect(unknown).toMatchObject({ state: "ready", runId: "run-1" })

      // Real money has runs and a record of its own.
      const live = { ...run, id: "l-1", mode: "live" as const }
      await saveBotHistory(database.db, owner, {
        run: live,
        orders: [order(1)],
      })
      const real = valueOf(await readHistory({ ...tools, viewer: REAL }, ask))
      expect(real.orders).toMatchObject({
        runId: "l-1",
        runs: [{ id: "l-1", mode: "live" }],
      })
      expect(real.record).toMatchObject({
        mode: "live",
        all: { orders: { sent: 1 } },
      })
      const paper = valueOf(await readHistory(tools, ask))
      expect(paper.orders).toMatchObject({
        runs: [{ id: "run-1" }, { id: "run-0" }],
      })
      expect(paper.record).toMatchObject({ all: { orders: { sent: 131 } } })
    } finally {
      await database.close()
    }
  })
})
