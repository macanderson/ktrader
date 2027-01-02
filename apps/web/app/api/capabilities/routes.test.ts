import type { Viewer } from "@ktrader/db"
import type * as Db from "@ktrader/db"
import { CAPABILITIES, NAMES } from "@ktrader/capabilities/registry"
import {
  memoryStore,
  readBotControl,
  readOwnTrades,
  writeBotStatus,
} from "@ktrader/db"
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest"

import {
  listsOften,
  mcpOften,
  programsOften,
} from "../../../server/capabilities/often"
import { MOST_CAPABILITY_BYTES } from "../../../server/http"
import type { Limiter } from "../../../server/limits"
import { botStatus } from "../../../server/testing/tools"
import { readCommands } from "../bot/audit"
import { POST as talk } from "../agent/message/route"
import { POST as mcp } from "../mcp/route"

import { POST as use } from "./[name]/route"
import { GET as openapi } from "./openapi/route"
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
/** An agent says why it makes a change and what it expects. */
const WHY = { reason: "A test of the way in.", expected: "The bot is on." }
const START = { bot: "real", minutes: null, ...WHY }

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

const MESSAGE = {
  id: "m",
  conversation: "c",
  message: "Start the bot",
  history: [],
}

it("never lets the token talk as the owner", async () => {
  expect((await talk(post(MESSAGE, BEARER), named(""))).status).toBe(401)
})

it("lets only a page of the app talk as the owner, also with nobody locked out", async () => {
  vi.stubEnv("OWNER_ACCESS_KEY", "")
  vi.stubEnv("OWNER_LOCK", "off")
  expect((await talk(post(MESSAGE), named(""))).status).toBe(403)
})

/** What is shared with users is for users, so the super user has none of it. */
const THE_OWNERS = NAMES.filter(
  (name) => CAPABILITIES[name].needs !== "shared_strategies"
)

/** The names that each door lists for the token. */
async function listed() {
  const ask = async (get: typeof list) => {
    post({}, BEARER)
    const answer = await get(new Request("https://ktrader.test/api"), named(""))
    return (await answer.json()) as unknown
  }
  const { capabilities } = (await ask(list)) as {
    capabilities: { name: string }[]
  }
  const { paths } = (await ask(openapi)) as { paths: object }
  const { result } = (await rpc("tools/list")) as {
    result: { tools: { name: string }[] }
  }
  return {
    http: capabilities.map(({ name }) => name),
    mcp: result.tools.map(({ name }) => name),
    openapi: Object.keys(paths).map((path) => path.split("/").at(-1)),
  }
}

it("lists every capability for the token, the same at each door", async () => {
  const every = THE_OWNERS
  expect(await listed()).toEqual({ http: every, mcp: every, openapi: every })
})

/** What the server's log says of each use, from here to the end of the test. */
function logOfCalls(): () => object[] {
  const info = vi.spyOn(console, "info").mockReturnValue()
  onTestFinished(() => info.mockRestore())
  return () =>
    info.mock.calls.map(([line]) => {
      const { event, requestId, ...said } = JSON.parse(String(line)) as Record<
        string,
        unknown
      >
      expect([event, requestId]).toEqual(["capability_called", null])
      return said
    })
}

it("lists at no door what the account's features leave out", async () => {
  getViewer.mockResolvedValue({
    userId: "someone",
    role: "member",
    accountId: "someones",
  })
  const open = NAMES.filter((name) =>
    ["signed_in", "shared_strategies"].includes(CAPABILITIES[name].needs)
  )
  expect(await listed()).toEqual({ http: open, mcp: open, openapi: open })
})

describe("who asks too often", () => {
  const DOORS = {
    use: () => use(post({}, BEARER), named("approvals_list")),
    mcp: () => call("tools/call", { name: "approvals_list", arguments: {} }),
    list: () => list(post({}, BEARER), named("")),
    openapi: () => openapi(post({}, BEARER), named("")),
  }
  const line = (capability: string | null, via: string) => ({
    capability,
    via,
    account: "owner",
    outcome: "too_many",
  })
  it.each<[string, Limiter, (keyof typeof DOORS)[], object[]]>([
    ["HTTP", programsOften, ["use"], [line("approvals_list", "http")]],
    ["MCP", mcpOften, ["mcp"], [line("approvals_list", "mcp")]],
    [
      "the lists",
      listsOften,
      ["list", "openapi"],
      [line(null, "http"), line(null, "http")],
    ],
  ])(
    "is held up at %s alone, and that is written down",
    async (_, limiter, held, lines) => {
      getDocuments.mockReturnValue({ ...memoryStore(), kind: "blob" })
      let taken = 0
      while ((await limiter.take("account:owner")).ok) taken++
      expect(taken).toBe(120)
      const logged = logOfCalls()
      for (const [door, ask] of Object.entries(DOORS)) {
        const isHeld = (held as string[]).includes(door)
        expect((await ask()).status, door).toBe(isHeld ? 429 : 200)
      }
      expect(
        logged().filter((one) => "outcome" in one && one.outcome !== "done")
      ).toEqual(lines)
    }
  )
})

it("writes down what is stopped for its size or its form, at both doors", async () => {
  const logged = logOfCalls()
  const large = { cursor: "x".repeat(MOST_CAPABILITY_BYTES) }
  const fromCli = { ...BEARER, "x-ktrader-client": "cli" }
  const answers = [
    await use(post(large, fromCli), named("approvals_list")),
    await use(post([], BEARER), named("approvals_list")),
    await use(post([], BEARER), named("x")),
    await call("tools/call", large),
    await mcp(post([], BEARER), named("")),
    await call("tools/call", {}),
    await call(
      "tools/call",
      { name: "approvals_list" },
      { "MCP-Protocol-Version": "2026-07-28" }
    ),
  ]
  expect(answers.map(({ status }) => status)).toEqual([
    413, 400, 400, 413, 200, 200, 400,
  ])
  const line = (capability: string | null, via: string, outcome: string) => ({
    capability,
    via,
    account: "owner",
    outcome,
  })
  expect(logged()).toEqual([
    line("approvals_list", "cli", "too_large"),
    line("approvals_list", "http", "bad_request"),
    line(null, "http", "bad_request"),
    line(null, "mcp", "too_large"),
    line(null, "mcp", "bad_request"),
    line(null, "mcp", "bad_request"),
    line("approvals_list", "mcp", "bad_request"),
  ])
})

it("takes at both doors what the longest input of a capability may hold", async () => {
  // The plan of `search_set` may have 200,000 letters, and a quote takes two in JSON.
  const input = { plan: '"'.repeat(200_000), reason: "r", expected: "e" }
  const answers = [
    await use(post(input, BEARER), named("search_set")),
    await call("tools/call", { name: "search_set", arguments: input }),
  ]
  for (const answer of answers) {
    expect(answer.status).not.toBe(413)
    // It came as far as the code of the capability, which says what is wrong with the plan.
    expect(await answer.text()).toMatch(/plan/i)
  }
})

const call = (method: string, params?: object, headers = {}) =>
  mcp(
    post({ jsonrpc: "2.0", id: 1, method, params }, { ...BEARER, ...headers }),
    named("")
  )
const rpc = async (method: string, params?: object): Promise<unknown> =>
  (await call(method, params)).json()

it("keeps what is locked from every program: not listed, not done, and written down", async () => {
  const logged = vi.spyOn(console, "info").mockReturnValue()
  // No capability sends money away, so one plays that part here.
  const locked = CAPABILITIES.own_price_save as { effect: string }
  const { effect } = locked
  locked.effect = "money"
  onTestFinished(() => {
    locked.effect = effect
    logged.mockRestore()
  })
  for (const names of Object.values(await listed())) {
    expect(names).not.toContain("own_price_save")
    expect(names).toHaveLength(THE_OWNERS.length - 1)
  }
  const note = {
    ticker: "KXBTC15M-26DEC281500-00",
    contract: "yes",
    cents: 40,
  }
  const real = { ...owner, side: "real" } as const
  const before = await readOwnTrades(store, real)
  const http = await use(post(note, BEARER), named("own_price_save"))
  expect(http.status).toBe(403)
  const refusal = (await http.json()) as object
  expect(refusal).toEqual({
    reason: "person_required",
    error: expect.stringMatching(
      /^Only a signed-in person can do this\..+\.$/
    ) as string,
  })
  // By MCP it reads the same, for the program and for its model.
  const over = { name: "own_price_save", arguments: note }
  expect(await rpc("tools/call", over)).toMatchObject({
    result: {
      isError: true,
      structuredContent: refusal,
      content: [{ type: "text", text: JSON.stringify(refusal) }],
    },
  })
  expect(await readOwnTrades(store, real)).toEqual(before)
  const entry = {
    event: "capability_called",
    requestId: null,
    capability: "own_price_save",
    account: "owner",
    outcome: "person_required",
  }
  expect(
    logged.mock.calls.map(([line]) => JSON.parse(String(line)) as object)
  ).toEqual([
    { ...entry, via: "http" },
    { ...entry, via: "mcp" },
  ])
})

it("leaves a line for a read too, and neither the token nor what was sent in any", async () => {
  const lines: string[] = []
  const levels = ["info", "warn", "error", "log"] as const
  const spies = levels.map((level) =>
    vi
      .spyOn(console, level)
      .mockImplementation((...said) => void lines.push(said.join(" ")))
  )
  await use(post({}, BEARER), named("approvals_list"))
  await use(post({ before: TOKEN }, BEARER), named("approvals_list"))
  await use(post({}, BEARER), named(TOKEN))
  await use(post({}, { Authorization: `Bearer ${TOKEN}0` }), named("x"))
  for (const spy of spies) spy.mockRestore()
  expect(lines.map((line) => JSON.parse(line) as object)).toMatchObject([
    { capability: "approvals_list", via: "http", outcome: "done" },
    { capability: "approvals_list", via: "http" },
    { capability: null, outcome: "no_capability" },
  ])
  expect(lines.join()).not.toContain(TOKEN)
})

it("opens MCP alone with the token that was made for it", async () => {
  const own = "a-made-up-token-for-mcp-0123456789012"
  const headers = { Authorization: `Bearer ${own}` }
  expect((await call("ping", {}, headers)).status).toBe(401)
  vi.stubEnv("KTRADER_MCP_TOKEN", own)
  expect((await call("ping", {}, headers)).status).toBe(200)
  for (const ask of [list, openapi])
    expect((await ask(post({}, headers), named(""))).status).toBe(401)
  expect((await use(post(START, headers), named("bot_start"))).status).toBe(401)
})

describe("the Model Context Protocol without an opening, since 2026-07-28", () => {
  const at = (protocolVersion: string) => ({
    _meta: {
      "io.modelcontextprotocol/protocolVersion": protocolVersion,
      "io.modelcontextprotocol/clientCapabilities": {},
    },
  })
  const NOW = at("2026-07-28")
  const headersOf = (method: string, name?: string) => ({
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
    ...(name && { "Mcp-Name": name }),
  })

  it("says what it speaks, lists the tools and uses one", async () => {
    const found = await call(
      "server/discover",
      NOW,
      headersOf("server/discover")
    )
    expect(await found.json()).toMatchObject({
      result: {
        resultType: "complete",
        supportedVersions: [
          "2026-07-28",
          "2025-11-25",
          "2025-06-18",
          "2025-03-26",
        ],
        capabilities: { tools: {} },
        cacheScope: "private",
      },
    })
    const tools = await call("tools/list", NOW, headersOf("tools/list"))
    expect(await tools.json()).toMatchObject({
      result: {
        resultType: "complete",
        ttlMs: expect.any(Number) as number,
        _meta: {
          "io.modelcontextprotocol/serverInfo": { name: "ktrader" },
        },
      },
    })
    // A name may come in base64.
    const name = `=?base64?${Buffer.from("approvals_list").toString("base64")}?=`
    for (const said of ["approvals_list", name]) {
      const used = await call(
        "tools/call",
        { ...NOW, name: "approvals_list", arguments: {} },
        headersOf("tools/call", said)
      )
      expect(used.status).toBe(200)
      const { result } = (await used.json()) as { result: object }
      expect(result).toMatchObject({ resultType: "complete" })
      expect(result).not.toHaveProperty("isError")
    }
  })

  it.each([
    ["another tool in the header", "tools/call", "bot_start", 400, -32020],
    ["no tool in the header", "tools/call", undefined, 400, -32020],
    ["a method that is gone", "ping", undefined, 404, -32601],
  ])("refuses %s", async (_, method, name, status, code) => {
    const answer = await call(
      method,
      { ...NOW, name: "approvals_list" },
      headersOf(method, name)
    )
    expect(answer.status).toBe(status)
    expect(await answer.json()).toMatchObject({ error: { code } })
  })

  it("names its versions to a client of another one, and what is missing", async () => {
    const other = await call("tools/list", at("2099-01-01"), {
      ...headersOf("tools/list"),
      "MCP-Protocol-Version": "2099-01-01",
    })
    expect(other.status).toBe(400)
    expect(await other.json()).toMatchObject({
      error: {
        code: -32022,
        data: {
          requested: "2099-01-01",
          supported: expect.arrayContaining(["2026-07-28"]) as string[],
        },
      },
    })
    const bare = await call("tools/list", {}, headersOf("tools/list"))
    expect(bare.status).toBe(400)
    expect(await bare.json()).toMatchObject({ error: { code: -32602 } })
  })
})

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
  const stopped = await use(
    post({ bot: "real", ...WHY }, BEARER),
    named("bot_stop")
  )
  expect(await stopped.json()).toMatchObject({ kind: "done" })
  expect(await isOn()).toBe(false)
})

it("changes what is saved at once too, by MCP as by HTTP", async () => {
  const note = {
    ticker: "KXBTC15M-26DEC281430-30",
    contract: "yes",
    cents: 40,
  }
  const real = { ...owner, side: "real" } as const
  const done = await rpc("tools/call", {
    name: "own_price_save",
    arguments: note,
  })
  expect(JSON.stringify(done)).not.toContain("isError")
  expect(await readOwnTrades(store, real)).toHaveLength(1)
  const http = await use(post(note, BEARER), named("own_price_save"))
  expect(await http.json()).toMatchObject({ kind: "done" })
  expect(await rpc("tools/call", { name: "approve" })).toMatchObject({
    result: { isError: true },
  })
})

it("writes down which program it was, by HTTP as by MCP", async () => {
  const real = { ...owner, side: "real" } as const
  const stop = { bot: "real", ...WHY }
  const agents: [Record<string, string>, string][] = [
    [{ "X-Ktrader-Agent": "night watch" }, "night watch"],
    [{ "User-Agent": "python-requests/2.32.3" }, "python-requests"],
    // Its own word goes before that of the program it runs in, and only plain letters stay.
    [{ "X-Ktrader-Agent": "a<b>", "User-Agent": "curl/8" }, "ab"],
    [{ "X-Ktrader-Client": "cli" }, "cli"],
    [{}, "http"],
  ]
  const newest = async () => {
    const list = await readCommands(store, real, 1)
    return list.state === "ready" ? list.entries[0]?.caller : null
  }
  for (const [said, agentId] of agents) {
    await use(post(stop, { ...BEARER, ...said }), named("bot_stop"))
    expect(await newest()).toMatchObject({ kind: "agent", agentId })
  }
  const call = {
    ...{ jsonrpc: "2.0", id: 1, method: "tools/call" },
    params: { name: "bot_stop", arguments: stop },
  }
  await mcp(post(call, { ...BEARER, "User-Agent": "claude-code/2" }), named(""))
  expect(await newest()).toMatchObject({ agentId: "claude-code" })
  await mcp(post(call, BEARER), named(""))
  expect(await newest()).toMatchObject({ agentId: "mcp" })
})
