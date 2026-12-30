import type { Viewer } from "@ktrader/db"
import type * as Db from "@ktrader/db"
import {
  memoryStore,
  readBotControl,
  readOwnTrades,
  writeBotStatus,
} from "@ktrader/db"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { GET as readCards, POST as answerCard } from "../agent/approvals/route"
import { botStatus } from "../../../server/testing/tools"
import { POST as talk } from "../agent/turn/route"
import { POST as mcp } from "../mcp/route"

import { POST as use } from "./[name]/route"
import { GET as list } from "./route"

const { getViewer, getDocuments, getDb, sent } = vi.hoisted(() => ({
  getViewer: vi.fn<typeof Db.getViewer>(),
  getDocuments: vi.fn<typeof Db.getDocuments>(),
  getDb: vi.fn<typeof Db.getDb>(),
  sent: { headers: new Headers() },
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: () => undefined }),
  headers: () => Promise.resolve(sent.headers),
}))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getViewer,
  getDocuments,
  getDb,
}))

const TOKEN = "a-made-up-token-of-forty-letters-0123456"
const owner: Viewer = { userId: "owner", role: "owner" }
const store = { ...memoryStore(), kind: "blob" as const }

beforeEach(() => {
  vi.stubEnv("OWNER_ACCESS_KEY", "a-made-up-key-for-this-test-0123456789")
  vi.stubEnv("OWNER_LOCK", "")
  vi.stubEnv("AGENT_ACCESS_TOKEN", TOKEN)
  getViewer.mockResolvedValue(owner)
  getDocuments.mockReturnValue(store)
  getDb.mockResolvedValue(null)
})
afterEach(() => {
  vi.unstubAllEnvs()
})

function post(body: unknown, headers: Record<string, string> = {}): Request {
  const request = new Request("https://ktrader.test/api", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
  sent.headers = request.headers
  return request
}
const BEARER = { Authorization: `Bearer ${TOKEN}` }
const named = (name: string) => ({ params: Promise.resolve({ name }) })
const START = { side: "real", minutes: null }

it("answers nobody without a session or the token", async () => {
  const WRONG: Record<string, string>[] = [
    {},
    { Authorization: "Bearer wrong" },
    { Authorization: TOKEN },
  ]
  for (const headers of WRONG) {
    expect((await use(post(START, headers), named("bot_start"))).status).toBe(
      401
    )
    expect((await mcp(post({}, headers), named(""))).status).toBe(401)
  }
  vi.stubEnv("AGENT_ACCESS_TOKEN", "short")
  expect(
    (
      await use(
        post(START, { Authorization: "Bearer short" }),
        named("bot_start")
      )
    ).status
  ).toBe(401)
})

it("never lets the token answer a request or talk as the owner", async () => {
  const answer = { id: "id-1", approves: true }
  expect((await answerCard(post(answer, BEARER), named(""))).status).toBe(401)
  const message = { conversation: "c", message: "yes", history: [], shown: [] }
  expect((await talk(post(message, BEARER), named(""))).status).toBe(401)
  expect((await readCards(post({}, BEARER), named(""))).status).toBe(401)
})

it("lets only a page of the app answer, also with nobody locked out", async () => {
  vi.stubEnv("OWNER_ACCESS_KEY", "")
  vi.stubEnv("OWNER_LOCK", "off")
  const answer = { id: "id-1", approves: true }
  expect((await answerCard(post(answer), named(""))).status).toBe(403)
  const message = { conversation: "c", message: "yes", history: [], shown: [] }
  expect((await talk(post(message), named(""))).status).toBe(403)
  expect(
    (
      await answerCard(
        post(answer, { "Sec-Fetch-Site": "same-origin" }),
        named("")
      )
    ).status
  ).toBe(409)
})

it("lists every capability for the token", async () => {
  post({}, BEARER)
  const answer = await list(
    new Request("https://ktrader.test/api/capabilities", { headers: BEARER }),
    named("")
  )
  const { capabilities } = (await answer.json()) as { capabilities: object[] }
  expect(capabilities.length).toBeGreaterThan(30)
})

const rpc = async (method: string, params?: object): Promise<unknown> =>
  (
    await mcp(
      post({ jsonrpc: "2.0", id: 1, method, params }, BEARER),
      named("")
    )
  ).json()

it("speaks the Model Context Protocol", async () => {
  expect(
    await rpc("initialize", { protocolVersion: "2025-06-18" })
  ).toMatchObject({
    result: { protocolVersion: "2025-06-18", serverInfo: { name: "ktrader" } },
  })
  expect(await rpc("tools/list")).toMatchObject({
    result: {
      tools: expect.arrayContaining([
        expect.objectContaining({ name: "bot_start" }),
      ]) as unknown,
    },
  })
  expect(await rpc("nothing")).toMatchObject({ error: { code: -32601 } })
  const quiet = await mcp(
    post({ jsonrpc: "2.0", method: "notifications/initialized" }, BEARER),
    named("")
  )
  expect(quiet.status).toBe(202)
})

it("starts and stops a bot at once for the token, by MCP as by HTTP", async () => {
  const real = { ...owner, side: "real" } as const
  const now = Date.now()
  const status = botStatus("live")
  const shift = { ...status.shift, leaseUntil: now + 60_000 }
  await writeBotStatus(store, real, { ...status, heartbeatTs: now, shift })
  const isOn = async () => (await readBotControl(store, real)).control.enabled
  const started = await rpc("tools/call", {
    name: "bot_start",
    arguments: START,
  })
  expect(JSON.stringify(started)).toContain("Started the bot with real money.")
  expect(await isOn()).toBe(true)
  const stopped = await use(post({ side: "real" }, BEARER), named("bot_stop"))
  expect(await stopped.json()).toMatchObject({ kind: "done" })
  expect(await isOn()).toBe(false)
})

it("only writes down a change to what was recorded, by MCP as by HTTP", async () => {
  const note = {
    ticker: "KXBTC15M-26DEC281430-30",
    contract: "yes",
    cents: 40,
  }
  const asked = await rpc("tools/call", {
    name: "own_price_save",
    arguments: note,
  })
  expect(JSON.stringify(asked)).toContain("waiting for the owner")
  const http = await use(post(note, BEARER), named("own_price_save"))
  expect(await http.json()).toMatchObject({ kind: "asked" })
  const real = { ...owner, side: "real" } as const
  expect(await readOwnTrades(store, real)).toEqual([])
  expect(await rpc("tools/call", { name: "approve" })).toMatchObject({
    result: { isError: true },
  })
})
