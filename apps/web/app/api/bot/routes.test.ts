import {
  type BotStatus,
  DEFAULT_LIMITS,
  type SignalEntry,
  type SignalLine,
} from "@ktrader/core"
import { findVersion, versionName } from "@ktrader/core/strategy/catalog"
import type { DocumentStore, Viewer } from "@ktrader/db"
import type * as Db from "@ktrader/db"
import {
  activityOf,
  appendSignals,
  chainSignal,
  memoryStore,
  NO_SIGNALS,
  writeBotStatus,
} from "@ktrader/db"
import { startDaySign } from "@ktrader/core/watch/day-sign"
import { startResultSign } from "@ktrader/core/watch/result-sign"
import type { WatchStanding } from "@ktrader/live/gap-sign-standing"
import {
  NO_RESULT_SIGNS,
  resultSignDocuments,
  streamKey,
} from "@ktrader/live/result-signs"
import type { SavedResultStream } from "@ktrader/live/result-signs"
import { NO_SIGNAL_DAYS, signalDaysDocument } from "@ktrader/live/signal-days"
import type { SavedSignalDays } from "@ktrader/live/signal-days"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type {
  Accounts,
  BotActivity,
  BotCommand,
  BotHistory,
  BotReading,
  CommandAnswer,
  OwnTradeList,
  Refusal,
} from "../../bot/api"
import { PATHS } from "../../bot/api"
import { MOST_BYTES } from "../../../server/http"
import { loggedLines } from "../../../server/testing"
import { GET as getAccounts } from "./accounts/route"
import { GET as getActivity } from "./activity/route"
import { POST as postCommand } from "./commands/route"
import { GET as getHistory } from "./history/route"
import { POST as postOwnPrice } from "./own-trades/route"
import { GET as getReport } from "./report/route"
import { GET as getReading } from "./route"
import { GET as getWatch } from "./watch/route"

const { getViewer, getDocuments, getDb } = vi.hoisted(() => ({
  getViewer: vi.fn<typeof Db.getViewer>(),
  getDocuments: vi.fn<typeof Db.getDocuments>(),
  getDb: vi.fn<typeof Db.getDb>(),
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/headers", () => ({
  cookies: () => Promise.reject(new Error("No test reads a cookie.")),
}))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getViewer,
  getDocuments,
  getDb,
}))

const ORIGIN = "https://ktrader.test"
const HOUR = 3_600_000

const owner: Viewer = { userId: "owner", role: "owner" }
const member: Viewer = {
  userId: "someone",
  role: "member",
  accountId: "someones",
}

const signalOf = (
  ticker: string,
  order: Extract<SignalLine, { kind: "signal" }>["order"]
): SignalLine => ({
  ...{ kind: "signal", ts: Date.UTC(2026, 11, 28, 19), runId: "run-1" },
  ...{ ticker, side: "yes", closeTs: Date.UTC(2026, 11, 28, 19, 30) },
  ...{ reason: "Cheap", book: null, model: 0.6, blended: 0.6, index: null },
  quote: {
    ...{ ts: Date.UTC(2026, 11, 28, 19), bid: 5_200, bidQty: 100 },
    ...{ ask: 5_400, askQty: 100 },
  },
  ...{ order, refused: order ? null : "Held back." },
})

const STATUS: BotStatus = {
  runId: null,
  heartbeatTs: Date.UTC(2026, 11, 28, 19),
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
  shift: {
    holder: "shift-1",
    startedTs: Date.UTC(2026, 11, 28, 18),
    endsTs: null,
    leaseUntil: Date.UTC(2026, 11, 28, 19, 2),
  },
  signals: NO_SIGNALS,
  problem: null,
}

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

let store: DocumentStore

beforeEach(() => {
  store = { ...memoryStore(), kind: "blob" }
  getViewer.mockReset().mockResolvedValue(owner)
  getDocuments.mockReset().mockImplementation(() => store)
  getDb.mockReset().mockResolvedValue(null)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const post = (body: unknown, headers: Record<string, string> = {}): Request =>
  new Request(ORIGIN + PATHS.commands, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  })

const report = (query = ""): Promise<Response> =>
  getReport(new Request(ORIGIN + PATHS.report + query))
const history = (query = ""): Promise<Response> =>
  getHistory(new Request(ORIGIN + PATHS.history + query))

describe("GET /api/bot", () => {
  it("answers the owner with the bot as it stands, and is never kept", async () => {
    await writeBotStatus(store, owner, STATUS)
    const response = await getReading()
    expect(response.status).toBe(200)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    const reading = (await response.json()) as BotReading
    expect(reading.status).toEqual(STATUS)
    expect(reading.storage).toBe("blob")
    expect(getViewer).toHaveBeenCalledTimes(1)
  })

  it("refuses somebody who may not use the bot", async () => {
    getViewer.mockResolvedValue(member)
    const response = await getReading()
    expect(response.status).toBe(403)
    expect(((await response.json()) as Refusal).reason).toBe("not_allowed")
  })

  it("reads the documents of whoever asks, and of nobody else", async () => {
    await writeBotStatus(store, { userId: "other", role: "owner" }, STATUS)
    const reading = (await (await getReading()).json()) as BotReading
    expect(reading.status).toBeNull()
  })

  it("is about real money only when the address names it", async () => {
    const real = { ...owner, side: "real" as const }
    await writeBotStatus(store, real, { ...STATUS, mode: "live" })
    const read = async (query: string): Promise<BotReading> =>
      (await (
        await getReading(new Request(ORIGIN + PATHS.reading + query))
      ).json()) as BotReading
    expect(await read("?side=real")).toMatchObject({
      side: "real",
      status: { mode: "live" },
    })
    // A page from before there were two bots names none.
    for (const query of ["", "?side=paper", "?side=Real"])
      expect(await read(query), query).toMatchObject({
        side: "paper",
        status: null,
      })
  })

  it("says so without leaking why when the viewer cannot be told", async () => {
    getViewer.mockRejectedValue(new Error("secret://database is down"))
    const response = await getReading()
    expect(response.status).toBe(503)
    const text = await response.text()
    expect(text).not.toContain("secret")
    expect((JSON.parse(text) as Refusal).reason).toBe("unreachable")
  })
})

describe("GET /api/bot/accounts", () => {
  const REAL = { ...owner, side: "real" as const }
  const now = Date.UTC(2026, 11, 28, 19, 0, 20)
  const held = {
    ticker: "KXBTC15M-26DEC281430-30",
    qty: 1_000_000,
    cost: 6_400_000,
    realized: 0,
    fees: 0,
  }
  const read = async (): Promise<Accounts> =>
    (await (await getAccounts()).json()) as Accounts

  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(now)
  })

  it("counts what is open at what it cost, for each account on its own", async () => {
    await writeBotStatus(store, owner, { ...STATUS, positions: [held] })
    await writeBotStatus(store, REAL, {
      ...STATUS,
      mode: "live",
      cash: 212_400_000,
    })
    const response = await getAccounts()
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect(await response.json()).toMatchObject({
      real: { total: 212_400_000, ts: STATUS.heartbeatTs, isOld: false },
      paper: { total: 1_006_400_000, ts: STATUS.heartbeatTs, isOld: false },
    })
  })

  it("shows no total that nobody has said", async () => {
    // A bot without a key has never asked Kalshi. Its zero is not what the account holds.
    await writeBotStatus(store, REAL, { ...STATUS, mode: "live", cash: 0 })
    const { real, paper } = await read()
    expect(real.total).toBeNull()
    expect(paper).toEqual({ total: null, ts: null, isOld: false })
  })

  it("says how much of the real account the bot cannot use yet", async () => {
    const status = { ...STATUS, cashElsewhere: 300_000_000 }
    await writeBotStatus(store, REAL, { ...status, mode: "live" })
    const { real, paper } = await read()
    expect(real.elsewhere).toBe(300_000_000)
    expect(paper.elsewhere).toBeUndefined()
  })

  it("shows a real account that is empty", async () => {
    const checked = { ...STATUS, positionsCheckedTs: now - 1_000 }
    await writeBotStatus(store, REAL, { ...checked, mode: "live", cash: 0 })
    expect((await read()).real.total).toBe(0)
  })

  it("says which total is old", async () => {
    await writeBotStatus(store, owner, {
      ...STATUS,
      heartbeatTs: now - 61_000,
    })
    expect((await read()).paper).toMatchObject({ isOld: true })
    store = {
      ...store,
      read: () => Promise.reject(new Error("secret://storage is down")),
    }
    expect(await read()).toMatchObject({
      real: { total: null, isOld: true },
      paper: { total: null, isOld: true },
    })
  })

  it("follows the bot with real money while it is started, and else the one on paper", async () => {
    const picky = findVersion("learned-odds@3")
    if (!picky) throw new Error("The catalog has no such version.")
    expect((await read()).signal).toMatchObject({
      side: "paper",
      rule: { every: 60, entry: { minEdge: 1 } },
    })
    const command = async (body: BotCommand): Promise<void> => {
      const response = await postCommand(
        new Request(`${ORIGIN}${PATHS.commands}?side=real`, {
          method: "POST",
          body: JSON.stringify(body),
        })
      )
      expect(response.status).toBe(200)
    }
    getDb.mockResolvedValue(null)
    await command({ kind: "assign", strategy: "version:learned-odds@3" })
    // Assigned is not started.
    expect((await read()).signal.side).toBe("paper")
    await writeBotStatus(store, REAL, {
      ...STATUS,
      mode: "live",
      openEnds: true,
    })
    await command({ kind: "arm", forMs: null })
    expect((await read()).signal).toEqual({
      side: "real",
      rule: picky.rule,
      name: versionName(picky),
    })
  })

  it("refuses somebody who may not use the bot", async () => {
    getViewer.mockResolvedValue(member)
    expect((await getAccounts()).status).toBe(403)
  })
})

describe("GET /api/bot/activity", () => {
  const line = (n: number) => ({
    id: `a-${n}`,
    ts: n,
    level: "info" as const,
    kind: "minute" as const,
    ticker: null,
    text: `Line ${n}`,
  })

  it("answers the owner with the newest line first, and is never kept", async () => {
    await activityOf(owner).save(store, { lines: [line(1), line(2)] })
    const response = await getActivity()
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    const activity = (await response.json()) as BotActivity
    expect(activity).toMatchObject({
      state: "ready",
      lines: [line(2), line(1)],
    })
  })

  it("says that there is none, or that it cannot be read", async () => {
    const read = async () => (await (await getActivity()).json()) as BotActivity
    expect(await read()).toMatchObject({ state: "missing", lines: [] })
    await store.write("bot/owner/activity.json", "{")
    expect(await read()).toMatchObject({ state: "damaged", lines: [] })
  })

  it("refuses somebody who may not use the bot, and says when storage is silent", async () => {
    getViewer.mockResolvedValueOnce(member)
    expect((await getActivity()).status).toBe(403)
    store = {
      ...store,
      read: () => Promise.reject(new Error("secret://storage is down")),
    }
    const response = await getActivity()
    expect(response.status).toBe(503)
    expect(await response.text()).not.toContain("secret")
  })
})

describe("GET /api/bot/history", () => {
  it("answers the owner, with the check only when it is asked for", async () => {
    const without = (await (await history()).json()) as BotHistory
    expect(without.check).toBeNull()
    expect(without.orders).toEqual({ state: "no_database" })
    const response = await history("?check=1")
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    const checked = (await response.json()) as BotHistory
    expect(checked.check).toMatchObject({ ok: true, count: 0 })
    const all = (await (await history("?check=all")).json()) as BotHistory
    expect(all.check).toMatchObject({ ok: true, count: 0 })
  })

  it("takes a choice of contracts, and refuses one that no contract has", async () => {
    expect((await history("?class=currencies&asset=EURUSD")).status).toBe(200)
    const response = await history("?asset=<b>")
    expect(response.status).toBe(400)
    expect(((await response.json()) as Refusal).error).toMatch(/no asset "<b>"/)
  })

  it("sends the lines about orders of every contract beside a narrowed log, for the alert of a buy", async () => {
    const order = {
      ...{ clientId: "a", book: "bid" as const, price: 5_400, qty: 100 },
      expiresTs: null,
    }
    await appendSignals(
      store,
      { ...owner, side: "paper" },
      [
        signalOf("KXBTC15M-26DEC281430-30", order),
        signalOf("KXBTC15M-26DEC281445-45", null),
      ].reduce<SignalEntry[]>(
        (entries, line) => [
          ...entries,
          chainSignal(entries.at(-1) ?? NO_SIGNALS, line),
        ],
        []
      )
    )
    const logOf = async (query: string) => {
      const { log } = (await (await history(query)).json()) as BotHistory
      if (log.state !== "ready") throw new Error("The log was read.")
      return log
    }
    const euro = await logOf("?bot=paper&asset=EURUSD")
    expect(euro.entries).toEqual([])
    expect(euro.orderLines?.map(({ seq }) => seq)).toEqual([1])
    const whole = await logOf("?bot=paper")
    expect(whole.entries).toHaveLength(2)
    expect(whole).not.toHaveProperty("orderLines")
  })

  it("refuses somebody who may not use the bot", async () => {
    getViewer.mockResolvedValue(member)
    const response = await history("?check=1")
    expect(response.status).toBe(403)
    expect(((await response.json()) as Refusal).reason).toBe("not_allowed")
  })
})

describe("GET /api/bot/report", () => {
  it("refuses days and contracts that there are not, and somebody who may not use the bot", async () => {
    for (const [query, says] of [
      ["?from=2026-02-31", /no day 2026-02-31/],
      ["?from=2026-12-30&to=2026-12-01", /after the last day/],
      ["?asset=<b>", /no asset "<b>"/],
    ] as const) {
      const response = await report(query)
      expect(response.status, query).toBe(400)
      expect(((await response.json()) as Refusal).error).toMatch(says)
    }
    getViewer.mockResolvedValue(member)
    expect((await report()).status).toBe(403)
  })

  it("says that there is no database", async () => {
    const response = await report("?from=2026-12-01&to=2026-12-30")
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ state: "no_database" })
  })
})

describe("GET /api/bot/watch", () => {
  const watch = (query = "") =>
    getWatch(new Request(ORIGIN + PATHS.watch + query))
  const streamOf = (
    side: "paper" | "real",
    changes: Partial<SavedResultStream> = {}
  ): SavedResultStream => ({
    side,
    series: "KXETH15M",
    hash: "a".repeat(64),
    version: null,
    has: true,
    seenTs: Date.now(),
    state: startResultSign(),
    rounds: [],
    rang: [],
    doubted: [],
    runs: ["run-1"],
    ...changes,
  })

  it("tells of the signs that the bot has now, and of no other bot's", async () => {
    const streams = [
      streamOf("paper"),
      streamOf("real"),
      streamOf("paper", { series: "KXSOL15M", has: false }),
      streamOf("paper", { series: "KXXRP15M", seenTs: 1 }),
    ]
    await resultSignDocuments.results.save(store, {
      ...NO_RESULT_SIGNS,
      streams: Object.fromEntries(streams.map((one) => [streamKey(one), one])),
    })
    for (const [query, bot] of [
      ["", "paper"],
      ["?bot=real", "real"],
    ] as const) {
      const response = await watch(query)
      expect(response.status).toBe(200)
      const { signs, resultSigns } = (await response.json()) as WatchStanding
      expect(signs).toHaveLength(4)
      expect(resultSigns.map((one) => [one.bot, one.series])).toEqual([
        [bot, "KXETH15M"],
      ])
    }
  })

  it("tells of the signs on trial in the same way", async () => {
    const through = 20_900
    const signOf = (
      side: "paper" | "real",
      series: string,
      lastSeen: number
    ): SavedSignalDays => ({
      ...{ side, series, hash: "a".repeat(64), version: null },
      ...{ sign: startDaySign(), share: 0, lastSeen, alarms: [], runs: [] },
    })
    const streams = [
      signOf("paper", "KXETH15M", through),
      signOf("real", "KXETH15M", through),
      // It has not run for more than a month.
      signOf("paper", "KXSOL15M", through - 31),
    ]
    await signalDaysDocument.save(store, {
      ...NO_SIGNAL_DAYS,
      through,
      streams: Object.fromEntries(streams.map((one) => [streamKey(one), one])),
    })
    const { onTrial } = (await (await watch()).json()) as WatchStanding
    expect(onTrial.fallSigns).toHaveLength(4)
    expect(onTrial.signalDays.map((one) => [one.bot, one.series])).toEqual([
      ["paper", "KXETH15M"],
    ])
  })

  it("refuses somebody who may not read the journal", async () => {
    getViewer.mockResolvedValue(member)
    expect((await watch()).status).toBe(403)
  })
})

describe("POST /api/bot/commands", () => {
  it.each(COMMANDS)(
    "carries out $kind for the owner and writes it down",
    async (command) => {
      const response = await postCommand(post(command))
      expect(response.status).toBe(200)
      expect(response.headers.get("Cache-Control")).toBe("no-store")
      const answer = (await response.json()) as CommandAnswer
      expect(answer.entry).toMatchObject({
        userId: "owner",
        by: "page",
        command,
        outcome: { kind: "done" },
      })
      expect(answer.logged).toBe(true)
      expect(answer.commands).toMatchObject({
        state: "ready",
        entries: [{ id: answer.entry.id }],
      })
    }
  )

  it.each(COMMANDS)(
    "refuses $kind from somebody who may not use the bot, and writes nothing",
    async (command) => {
      getViewer.mockResolvedValue(member)
      const response = await postCommand(post(command))
      expect(response.status).toBe(403)
      expect(((await response.json()) as Refusal).reason).toBe("not_allowed")
      expect((await store.list("", null)).documents).toEqual([])
    }
  )

  it("gives a command to the bot that the address names, and to no other", async () => {
    const arm = (query: string) =>
      postCommand(
        new Request(ORIGIN + PATHS.commands + query, {
          method: "POST",
          body: JSON.stringify({ kind: "arm", forMs: HOUR }),
        })
      )
    const listed = async (query: string): Promise<BotHistory["commands"]> =>
      ((await (await history(query)).json()) as BotHistory).commands
    await writeBotStatus(
      store,
      { ...owner, side: "real" },
      {
        ...STATUS,
        mode: "live",
        heartbeatTs: Date.now(),
        shift: { ...STATUS.shift, leaseUntil: Date.now() + HOUR },
      }
    )
    expect((await arm("?side=real")).status).toBe(200)
    expect(await listed("?side=real")).toMatchObject({
      entries: [{ command: { kind: "arm" } }],
    })
    expect(await listed("")).toMatchObject({ entries: [] })
  })

  it("refuses what is no JSON", async () => {
    const response = await postCommand(post("{ arm"))
    expect(response.status).toBe(400)
    expect(((await response.json()) as Refusal).reason).toBe("bad_request")
  })

  it.each([
    [{ "sec-fetch-site": "cross-site" }],
    [{ "sec-fetch-site": "same-site" }],
    [{ origin: "https://elsewhere.test", host: "ktrader.test" }],
    [{ origin: "null", host: "ktrader.test" }],
  ])("refuses a command that another site sent: %j", async (headers) => {
    const response = await postCommand(post({ kind: "stop" }, headers))
    expect(response.status).toBe(403)
    expect(((await response.json()) as Refusal).reason).toBe("other_site")
    expect(getViewer).not.toHaveBeenCalled()
    expect((await store.list("", null)).documents).toEqual([])
  })

  it.each([
    [{ "sec-fetch-site": "same-origin" }],
    [{ origin: ORIGIN, host: "ktrader.test" }],
    [{ origin: ORIGIN, "x-forwarded-host": "ktrader.test", host: "internal" }],
  ])("takes a command from its own page: %j", async (headers) => {
    const response = await postCommand(post({ kind: "stop" }, headers))
    expect(response.status).toBe(200)
  })

  it("refuses a command that is too large with 413, before it is parsed", async () => {
    const parse = vi.spyOn(JSON, "parse")
    const large = JSON.stringify({ kind: "stop", note: "x".repeat(MOST_BYTES) })
    const response = await postCommand(post(large))
    expect(response.status).toBe(413)
    expect(parse.mock.calls.map(([text]) => text)).not.toContain(large)
    parse.mockRestore()
    expect((await store.list("", null)).documents).toEqual([])
  })

  it("holds up commands that come too often, and never one that stops the bot", async () => {
    const arm = { kind: "arm", forMs: HOUR }
    const statuses: number[] = []
    for (let tries = 0; tries < 31; tries++)
      statuses.push((await postCommand(post(arm))).status)
    expect(statuses.slice(0, 30)).toEqual(Array(30).fill(200))
    expect(statuses[30]).toBe(429)
    expect((await postCommand(post({ kind: "stop" }))).status).toBe(200)
  })

  it("refuses every command without file storage", async () => {
    store = memoryStore()
    const response = await postCommand(post({ kind: "arm", forMs: HOUR }))
    expect(response.status).toBe(503)
    expect(((await response.json()) as Refusal).reason).toBe("no_file_storage")
  })
})

describe("POST /api/bot/own-trades", () => {
  const PRICE = {
    ticker: "KXBTC15M-26DEC281430-30",
    side: "yes",
    price: 5_400,
  }
  const send = (body: unknown, headers: Record<string, string> = {}) =>
    postOwnPrice(
      new Request(ORIGIN + PATHS.ownTrades, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      })
    )

  it("writes the price down, and the history brings it back", async () => {
    const response = await send(PRICE)
    expect(response.status).toBe(200)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    const saved = (await response.json()) as OwnTradeList
    expect(saved).toMatchObject({ state: "ready", trades: [PRICE] })
    const read = (await (await history()).json()) as BotHistory
    expect(read.own).toEqual(saved)
  })

  it("refuses another site and somebody who may not use the bot, and writes nothing", async () => {
    const other = await send(PRICE, { "sec-fetch-site": "cross-site" })
    expect(other.status).toBe(403)
    getViewer.mockResolvedValue(member)
    expect((await send(PRICE)).status).toBe(403)
    expect((await store.list("", null)).documents).toEqual([])
  })
})

describe("the log, when file storage breaks", () => {
  // Made up for these tests. It opens nothing.
  const TOKEN = "made-up-blob-token"
  const ID = { "x-vercel-id": "cle1::made-up" }

  beforeEach(() => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", TOKEN)
    const down = () => Promise.reject(new Error(`403 for ${TOKEN}`))
    store = { ...store, read: down, write: down, compareAndSwap: down }
  })

  it("gets one line with the route, the request and the cause", async () => {
    const lines = loggedLines()
    const response = await getActivity(
      new Request(ORIGIN + PATHS.activity, { headers: ID })
    )
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      reason: "unreachable",
      error: "File storage did not answer. Try again in a moment.",
    })
    expect(lines()).toEqual([
      {
        event: "request_error",
        route: PATHS.activity,
        method: "GET",
        requestId: "cle1::made-up",
        doing: "reading the bot's live log",
        causes: [{ name: "Error", message: "403 for [hidden]" }],
      },
    ])
  })

  it("gets a line for each document that the page does without", async () => {
    const lines = loggedLines()
    const response = await getReading(new Request(ORIGIN + PATHS.reading))
    expect(await response.json()).toMatchObject({
      controlProblem: "unreachable",
      statusUnreachable: true,
    })
    expect(lines().map(({ doing }) => doing)).toEqual([
      "reading the bot's commands",
      "reading the versions of the bot",
      "reading the bot's status",
    ])
  })

  it("gets the cause of a command that was not carried out", async () => {
    const lines = loggedLines()
    const response = await postCommand(post({ kind: "stop" }, ID))
    expect(response.status).toBe(503)
    const failed = lines().find(
      ({ doing }) => doing === 'carrying out the command "stop"'
    )
    expect(failed).toMatchObject({
      route: PATHS.commands,
      requestId: "cle1::made-up",
    })
    expect(JSON.stringify(lines())).not.toContain(TOKEN)
  })
})
