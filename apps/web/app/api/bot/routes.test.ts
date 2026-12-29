import { DEFAULT_LIMITS, type BotStatus } from "@ktrader/core"
import type { DocumentStore, Viewer } from "@ktrader/db"
import type * as Db from "@ktrader/db"
import {
  activityOf,
  memoryStore,
  NO_SIGNALS,
  writeBotStatus,
} from "@ktrader/db"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type {
  BotActivity,
  BotCommand,
  BotHistory,
  BotReading,
  CommandAnswer,
  Refusal,
} from "../../bot/api"
import { PATHS } from "../../bot/api"
import { MOST_BYTES } from "../../../server/http"
import { loggedLines } from "../../../server/testing"
import { GET as getActivity } from "./activity/route"
import { POST as postCommand } from "./commands/route"
import { GET as getHistory } from "./history/route"
import { GET as getReading } from "./route"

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
const member: Viewer = { userId: "someone", role: "member" }

const STATUS: BotStatus = {
  runId: null,
  heartbeatTs: Date.UTC(2026, 11, 28, 19),
  revision: 0,
  mode: "paper",
  state: "off",
  stopReason: null,
  note: "The bot is switched off.",
  liveAllowed: false,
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
  { kind: "disarm" },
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
  })

  it("refuses somebody who may not use the bot", async () => {
    getViewer.mockResolvedValue(member)
    const response = await history("?check=1")
    expect(response.status).toBe(403)
    expect(((await response.json()) as Refusal).reason).toBe("not_allowed")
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
    for (const kind of ["stop", "disarm"])
      expect((await postCommand(post({ kind }))).status, kind).toBe(200)
  })

  it("refuses every command without file storage", async () => {
    store = memoryStore()
    const response = await postCommand(post({ kind: "arm", forMs: HOUR }))
    expect(response.status).toBe(503)
    expect(((await response.json()) as Refusal).reason).toBe("no_file_storage")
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
