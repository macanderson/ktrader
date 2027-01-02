/**
 * The second line of defence, tried on the routes themselves: with the lock
 * on, a request without the owner's session gets 401 from every address that
 * serves the owner, before anything is read or written. The proxy is not part
 * of this test, so each route is shown to hold on its own.
 */
import { glob, readFile } from "node:fs/promises"
import path from "node:path"

import type { DocumentStore, Viewer } from "@ktrader/db"
import type * as Db from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  makeSession,
  SESSION_COOKIE,
  SESSION_MS,
} from "../../lib/owner/session"
import {
  MADE_UP_JOB_SECRET,
  MADE_UP_KEY,
  OTHER_MADE_UP_KEY,
} from "../../lib/owner/testing"

import { GET as getArtifactPaper } from "./artifacts/[id]/paper/route"
import { GET as getArtifactPdf } from "./artifacts/[id]/pdf/route"
import { GET as getArtifactPicture } from "./artifacts/[id]/picture/route"
import { GET as getArtifact } from "./artifacts/[id]/route"
import { GET as getArtifacts, POST as postArtifacts } from "./artifacts/route"
import { GET as getSessionOf } from "./agent/sessions/[id]/route"
import {
  GET as getSessions,
  POST as postSessions,
} from "./agent/sessions/route"
import {
  GET as getAgentSettings,
  POST as postAgentSettings,
} from "./agent/settings/route"
import { GET as getChat } from "./agent/chat/route"
import { POST as postMessage } from "./agent/message/route"
import { POST as postQueue } from "./agent/queue/route"
import { POST as postStop } from "./agent/stop/route"
import { GET as getJob } from "./backtest/jobs/[run]/route"
import { POST as postJob } from "./backtest/jobs/route"
import { GET as getBacktest } from "./backtest/route"
import { POST as postRule } from "./backtest/rules/route"
import { POST as postResult } from "./backtest/runs/[run]/result/route"
import { POST as postRun } from "./backtest/runs/route"
import { GET as getShard } from "./backtest/shards/[dataset]/[shard]/route"
import { GET as getAccounts } from "./bot/accounts/route"
import { GET as getBotActivity } from "./bot/activity/route"
import { POST as postCommand } from "./bot/commands/route"
import { GET as getBotHistory } from "./bot/history/route"
import { GET as getBotMarks } from "./bot/marks/route"
import { GET as getBotReport } from "./bot/report/route"
import { GET as getBotWatch } from "./bot/watch/route"
import { POST as postOwnPrice } from "./bot/own-trades/route"
import { POST as postDeleteRun } from "./bot/runs/delete/route"
import { GET as getBot } from "./bot/route"
import { GET as getBots, POST as postBots } from "./bots/route"
import { GET as getRunOfBot } from "./bots/run/route"
import { GET as getCompared } from "./bots/compare/route"
import { GET as getSummary } from "./bots/summary/route"
import { POST as postCapability } from "./capabilities/[name]/route"
import { GET as getOpenApi } from "./capabilities/openapi/route"
import { GET as getCapabilities } from "./capabilities/route"
import { GET as getCoins } from "./coins/route"
import { GET as getJobs } from "./jobs/health/route"
import { GET as getKalshiCheck } from "./kalshi/check/route"
import { GET as getKalshiKey, POST as postKalshiKey } from "./kalshi/key/route"
import { POST as postMcp } from "./mcp/route"
import { GET as getPage } from "./pages/[name]/route"
import { GET as getHealth } from "./recorder/health/route"
import { GET as getEntries, POST as postEntries } from "./reports/entries/route"
import { GET as getStatementCsv } from "./reports/statement/csv/route"
import { GET as getStatementPdf } from "./reports/statement/pdf/route"
import { POST as postStatementSave } from "./reports/statement/save/route"
import { GET as getStatement } from "./reports/statement/route"
import { POST as signOutEverywhere } from "./session/everywhere/route"
import { GET as getSession } from "./session/route"
import { GET as getSettings, POST as postSettings } from "./settings/route"
import { GET as getStart } from "./start/route"
import { POST as postGapScan } from "./gap-scan/route"
import { GET as getShared } from "./shared/route"
import { POST as postSharedStart } from "./shared/start/route"
import { POST as postSharedStop } from "./shared/stop/route"
import { GET as getSharing, POST as postSharing } from "./sharing/route"
import { POST as postDeleteStrategy } from "./strategies/delete/route"
import { POST as postRestoreStrategy } from "./strategies/restore/route"
import { GET as getResults } from "./strategies/results/route"
import { GET as getVersionRuns } from "./strategies/runs/route"
import { GET as getStream } from "./stream/route"
import { GET as getTrading } from "./trading/route"
import { POST as postOwnAddress } from "./users/own-address/route"
import { GET as getUsers, POST as postUsers } from "./users/route"

const { cookies, headers, getViewer, getDocuments, getDb } = vi.hoisted(() => ({
  cookies:
    vi.fn<
      () => Promise<{ get(name: string): { value: string } | undefined }>
    >(),
  headers: vi.fn<() => Promise<Headers>>(),
  getViewer: vi.fn<typeof Db.getViewer>(),
  getDocuments: vi.fn<typeof Db.getDocuments>(),
  getDb: vi.fn<typeof Db.getDb>(),
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/headers", () => ({ cookies, headers }))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getViewer,
  getDocuments,
  getDb,
}))

const SITE = "https://ktrader.test"
const owner: Viewer = { userId: "owner", role: "owner" }
const SAME_SITE = { "sec-fetch-site": "same-origin" }

let store: DocumentStore

/** The request at hand carries this session cookie, and this Authorization header. */
function carry(session: string | null, authorization: string | null = null) {
  cookies.mockResolvedValue({
    get: (name) =>
      name === SESSION_COOKIE && session !== null
        ? { value: session }
        : undefined,
  })
  headers.mockResolvedValue(
    new Headers(authorization === null ? {} : { authorization })
  )
}

const ownersSession = (): Promise<string> =>
  makeSession(MADE_UP_KEY, Date.now() + SESSION_MS)

const get = (path: string, init: RequestInit = {}): Request =>
  new Request(SITE + path, init)

const post = (
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
): Request =>
  new Request(SITE + path, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  })

const STOP = { kind: "stop" }
const OWN_PRICE = {
  ticker: "KXBTC15M-26DEC281430-30",
  side: "yes",
  price: 5_400,
}

const RUN = { runId: "run-1" }

/** Whoever has the jobs' secret may ask these too. */
const FOR_MONITORS = /\/(?:recorder|jobs)\/health$/

/** The addresses that do not serve the owner, and what they are for. */
const NOT_THE_OWNERS: Record<string, string> = {
  "POST /api/session": "Signing in.",
  "POST /api/session/sign-out": "Signing out.",
  "POST /api/session/email": "Asking for a link to sign in with.",
  "POST /api/session/link": "Signing in with the link of a mail.",
  "POST /api/session/code": "Signing in with the code of a link.",
  "POST /api/session/csp":
    "What a browser blocked. It holds nothing of the owner's.",
}

const REPORT = { params: Promise.resolve({ id: "abc" }) }
/** Every address that serves the owner, asked the way its page asks it. A new route fails the test below until it is here. */
const ROUTES: [string, () => Response | Promise<Response>][] = [
  ["GET /api/artifacts", () => getArtifacts(get("/api/artifacts"))],
  [
    "POST /api/artifacts",
    () =>
      postArtifacts(
        post("/api/artifacts", { do: "delete", id: "abc" }, SAME_SITE)
      ),
  ],
  [
    "GET /api/artifacts/[id]",
    () => getArtifact(get("/api/artifacts/abc"), REPORT),
  ],
  [
    "GET /api/artifacts/[id]/paper",
    () => getArtifactPaper(get("/api/artifacts/abc/paper"), REPORT),
  ],
  [
    "GET /api/artifacts/[id]/pdf",
    () => getArtifactPdf(get("/api/artifacts/abc/pdf"), REPORT),
  ],
  [
    "GET /api/artifacts/[id]/picture",
    () => getArtifactPicture(get("/api/artifacts/abc/picture"), REPORT),
  ],
  ["GET /api/bot", () => getBot()],
  ["GET /api/bot/accounts", () => getAccounts()],
  ["GET /api/bot/activity", () => getBotActivity()],
  ["GET /api/bot/history", () => getBotHistory(get("/api/bot/history"))],
  ["GET /api/bot/marks", () => getBotMarks(get("/api/bot/marks"))],
  ["GET /api/bot/report", () => getBotReport(get("/api/bot/report"))],
  ["GET /api/bot/watch", () => getBotWatch(get("/api/bot/watch"))],
  [
    "POST /api/bot/commands",
    () => postCommand(post("/api/bot/commands", STOP, SAME_SITE)),
  ],
  [
    "POST /api/bot/own-trades",
    () => postOwnPrice(post("/api/bot/own-trades", OWN_PRICE, SAME_SITE)),
  ],
  [
    "POST /api/bot/runs/delete",
    () => postDeleteRun(post("/api/bot/runs/delete", RUN, SAME_SITE)),
  ],
  ["GET /api/backtest", () => getBacktest(get("/api/backtest"))],
  [
    "POST /api/backtest/jobs",
    () => postJob(post("/api/backtest/jobs", {}, SAME_SITE)),
  ],
  [
    "GET /api/backtest/jobs/[run]",
    () =>
      getJob(get("/api/backtest/jobs/run-1"), {
        params: Promise.resolve({ run: "run-1" }),
      }),
  ],
  [
    "POST /api/backtest/rules",
    () => postRule(post("/api/backtest/rules", {}, SAME_SITE)),
  ],
  [
    "POST /api/backtest/runs",
    () => postRun(post("/api/backtest/runs", {}, SAME_SITE)),
  ],
  [
    "POST /api/backtest/runs/[run]/result",
    () =>
      postResult(post("/api/backtest/runs/run-1/result", {}, SAME_SITE), {
        params: Promise.resolve({ run: "run-1" }),
      }),
  ],
  [
    "GET /api/backtest/shards/[dataset]/[shard]",
    () =>
      getShard(get("/api/backtest/shards/set/part"), {
        params: Promise.resolve({ dataset: "set", shard: "part" }),
      }),
  ],
  ["GET /api/bots", () => getBots(get("/api/bots"))],
  [
    "POST /api/bots",
    () => postBots(post("/api/bots", { kind: "nothing" }, SAME_SITE)),
  ],
  ["GET /api/bots/run", () => getRunOfBot(get("/api/bots/run"))],
  ["GET /api/bots/summary", () => getSummary(get("/api/bots/summary"))],
  ["GET /api/bots/compare", () => getCompared(get("/api/bots/compare"))],
  [
    "GET /api/strategies/results",
    () => getResults(get("/api/strategies/results?bot=paper")),
  ],
  [
    "GET /api/strategies/runs",
    () => getVersionRuns(get("/api/strategies/runs")),
  ],
  [
    "POST /api/strategies/delete",
    () =>
      postDeleteStrategy(
        post("/api/strategies/delete", { strategies: ["rule-1"] }, SAME_SITE)
      ),
  ],
  ["GET /api/sharing", () => getSharing(get("/api/sharing"))],
  [
    "POST /api/sharing",
    () =>
      postSharing(
        post(
          "/api/sharing",
          { strategy: "above-98@1", isForAll: true, users: [] },
          SAME_SITE
        )
      ),
  ],
  ["GET /api/shared", () => getShared(get("/api/shared"))],
  [
    "POST /api/shared/start",
    () =>
      postSharedStart(
        post(
          "/api/shared/start",
          { id: "x", money: "paper", mostToLose: 20, confirms: false },
          SAME_SITE
        )
      ),
  ],
  [
    "POST /api/shared/stop",
    () => postSharedStop(post("/api/shared/stop", {}, SAME_SITE)),
  ],
  [
    "POST /api/gap-scan",
    () => postGapScan(post("/api/gap-scan", { isOn: true }, SAME_SITE)),
  ],
  [
    "POST /api/strategies/restore",
    () =>
      postRestoreStrategy(
        post("/api/strategies/restore", { strategies: ["rule-1"] }, SAME_SITE)
      ),
  ],
  ["GET /api/trading", () => getTrading(get("/api/trading"))],
  ["GET /api/agent/sessions", () => getSessions(get("/api/agent/sessions"))],
  [
    "POST /api/agent/sessions",
    () => postSessions(post("/api/agent/sessions", {}, SAME_SITE)),
  ],
  [
    "GET /api/agent/sessions/[id]",
    () =>
      getSessionOf(get("/api/agent/sessions/abc"), {
        params: Promise.resolve({ id: "abc" }),
      }),
  ],
  ["GET /api/agent/settings", () => getAgentSettings()],
  [
    "POST /api/agent/settings",
    () => postAgentSettings(post("/api/agent/settings", {}, SAME_SITE)),
  ],
  ["GET /api/agent/chat", () => getChat(get("/api/agent/chat"))],
  [
    "POST /api/agent/message",
    () => postMessage(post("/api/agent/message", {}, SAME_SITE)),
  ],
  [
    "POST /api/agent/queue",
    () => postQueue(post("/api/agent/queue", {}, SAME_SITE)),
  ],
  [
    "POST /api/agent/stop",
    () => postStop(post("/api/agent/stop", {}, SAME_SITE)),
  ],
  ["GET /api/capabilities", () => getCapabilities()],
  ["GET /api/capabilities/openapi", () => getOpenApi()],
  ["GET /api/coins", () => getCoins(get("/api/coins"))],
  [
    "POST /api/capabilities/[name]",
    () =>
      postCapability(post("/api/capabilities/nothing", {}, SAME_SITE), {
        params: Promise.resolve({ name: "nothing" }),
      }),
  ],
  ["POST /api/mcp", () => postMcp(post("/api/mcp", {}, SAME_SITE))],
  ["GET /api/jobs/health", () => getJobs()],
  ["GET /api/kalshi/check", () => getKalshiCheck(get("/api/kalshi/check"))],
  ["GET /api/kalshi/key", () => getKalshiKey(get("/api/kalshi/key"))],
  [
    "POST /api/kalshi/key",
    () => postKalshiKey(post("/api/kalshi/key", {}, SAME_SITE)),
  ],
  [
    "GET /api/pages/[name]",
    () =>
      getPage(get("/api/pages/account?asked=null"), {
        params: Promise.resolve({ name: "account" }),
      }),
  ],
  ["GET /api/recorder/health", () => getHealth()],
  [
    "GET /api/reports/statement",
    () => getStatement(get("/api/reports/statement")),
  ],
  [
    "GET /api/reports/statement/pdf",
    () => getStatementPdf(get("/api/reports/statement/pdf")),
  ],
  [
    "GET /api/reports/statement/csv",
    () => getStatementCsv(get("/api/reports/statement/csv")),
  ],
  [
    "POST /api/reports/statement/save",
    () => postStatementSave(post("/api/reports/statement/save", {})),
  ],
  ["GET /api/reports/entries", () => getEntries(get("/api/reports/entries"))],
  [
    "POST /api/reports/entries",
    () => postEntries(post("/api/reports/entries", { remove: "entered:x" })),
  ],
  ["GET /api/start", () => getStart()],
  ["GET /api/stream", () => getStream(get("/api/stream"))],
  ["GET /api/session", () => getSession()],
  [
    "POST /api/session/everywhere",
    () => signOutEverywhere(post("/api/session/everywhere", {}, SAME_SITE)),
  ],
  ["GET /api/settings", () => getSettings()],
  [
    "POST /api/settings",
    () =>
      postSettings(post("/api/settings", { values: { risk: 500 } }, SAME_SITE)),
  ],
  ["GET /api/users", () => getUsers()],
  [
    "POST /api/users",
    () =>
      postUsers(
        post("/api/users", { kind: "switch_on", id: "user-1" }, SAME_SITE)
      ),
  ],
  [
    "POST /api/users/own-address",
    () =>
      postOwnAddress(
        post(
          "/api/users/own-address",
          { email: "owner@example.com" },
          SAME_SITE
        )
      ),
  ],
]

beforeEach(() => {
  vi.stubEnv("OWNER_ACCESS_KEY", MADE_UP_KEY)
  vi.stubEnv("CRON_SECRET", MADE_UP_JOB_SECRET)
  store = { ...memoryStore(), kind: "blob" }
  getViewer.mockReset().mockResolvedValue(owner)
  getDocuments.mockReset().mockImplementation(() => store)
  getDb.mockReset().mockResolvedValue(null)
  cookies.mockReset()
  headers.mockReset()
  carry(null)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

/** Refused as a stranger, and nothing of the owner's was looked at. */
async function expectTurnedAway(response: Response, reason = "signed_out") {
  expect(response.status).toBe(401)
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(await response.json()).toMatchObject({ reason })
  expect(getViewer).not.toHaveBeenCalled()
  expect(getDocuments).not.toHaveBeenCalled()
  expect(getDb).not.toHaveBeenCalled()
}

it("asks every route there is but the scheduled jobs", async () => {
  const found: string[] = []
  for await (const file of glob("**/route.ts", { cwd: import.meta.dirname })) {
    const folder = path.dirname(file).split(path.sep).join("/")
    if (folder.startsWith("cron/")) continue
    const source = await readFile(path.join(import.meta.dirname, file), "utf8")
    for (const [, method] of source.matchAll(
      /^export (?:const|async function) ([A-Z]+)\b/gm
    ))
      found.push(`${method} /api/${folder}`)
  }
  expect(
    [...ROUTES.map(([name]) => name), ...Object.keys(NOT_THE_OWNERS)].sort()
  ).toEqual(found.sort())
})

describe("with the lock on", () => {
  it.each(ROUTES)("%s refuses a request without a session", async (_, ask) => {
    await expectTurnedAway(await ask())
  })

  it.each(ROUTES)(
    "%s refuses the session of another key, and one that ran out",
    async (_, ask) => {
      carry(await makeSession(OTHER_MADE_UP_KEY, Date.now() + SESSION_MS))
      await expectTurnedAway(await ask())
      carry(await makeSession(MADE_UP_KEY, Date.now() - 1))
      await expectTurnedAway(await ask())
    }
  )

  it.each(ROUTES.filter(([name]) => !FOR_MONITORS.test(name)))(
    "%s does not take the jobs' secret for a session",
    async (_, ask) => {
      carry(null, `Bearer ${MADE_UP_JOB_SECRET}`)
      await expectTurnedAway(await ask())
    }
  )

  it("answers the owner once they carry their session", async () => {
    carry(await ownersSession())
    for (const [name, ask] of ROUTES.filter(
      // The stream stays open, and Kalshi and Kraken are not asked from a test.
      ([name]) => !/stream|kalshi\/check|start|coins/.test(name)
    )) {
      const answer = await ask()
      expect(answer.status, name).not.toBe(401)
      // A frontend passes it on through a cache that keeps what does not say this.
      expect(answer.headers.get("cache-control"), name).toContain("no-store")
    }
    expect((await getBot()).status).toBe(200)
    expect(await (await getSession()).json()).toEqual({ lock: "locked" })
  })
})

describe("the tokens of the owner's programs, with the lock on", () => {
  const TOKEN = "a-made-up-token-for-programs-0123456789"
  /** The doors made for them: `docs/agent.md`. */
  const FOR_PROGRAMS = /\/api\/(?:capabilities|mcp)/

  it.each(ROUTES.filter(([name]) => !FOR_PROGRAMS.test(name)))(
    "do not open %s",
    async (_, ask) => {
      for (const setting of ["AGENT_ACCESS_TOKEN", "KTRADER_MCP_TOKEN"]) {
        vi.stubEnv(setting, TOKEN)
        carry(null, `Bearer ${TOKEN}`)
        await expectTurnedAway(await ask())
      }
    }
  )

  it("open the list of capabilities, as before", async () => {
    vi.stubEnv("AGENT_ACCESS_TOKEN", TOKEN)
    carry(null, `Bearer ${TOKEN}`)
    expect((await getCapabilities()).status).toBe(200)
  })
})

describe("the token of the widgets, with the lock on", () => {
  const TOKEN = "a-made-up-token-for-widgets-0123456789"
  const SUMMARY = "GET /api/bots/summary"
  beforeEach(() => {
    vi.stubEnv("KTRADER_WIDGET_TOKEN", TOKEN)
  })

  it("opens the summary of the bots", async () => {
    carry(null, `Bearer ${TOKEN}`)
    const response = await getSummary(get("/api/bots/summary"))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      sides: { real: { bots: 1, made: null }, paper: { bots: 1, made: null } },
    })
  })

  it.each(ROUTES.filter(([name]) => name !== SUMMARY))(
    "does not open %s",
    async (_, ask) => {
      carry(null, `Bearer ${TOKEN}`)
      await expectTurnedAway(await ask())
    }
  )

  it("is refused when it is wrong, too short or not set", async () => {
    const ask = () => getSummary(get("/api/bots/summary"))
    carry(null, `Bearer ${TOKEN}0`)
    await expectTurnedAway(await ask())
    for (const setting of ["short", ""]) {
      vi.stubEnv("KTRADER_WIDGET_TOKEN", setting)
      carry(null, `Bearer ${setting}`)
      await expectTurnedAway(await ask())
    }
  })
})

describe("a command for the bot, with the lock on", () => {
  const command = (headers: Record<string, string> = {}) =>
    postCommand(post("/api/bot/commands", STOP, headers))

  const written = async () => (await store.list("", null)).documents

  it("is refused from the owner's own page without a session, and writes nothing", async () => {
    await expectTurnedAway(await command(SAME_SITE))
    await expectTurnedAway(
      await command({ origin: SITE, host: "ktrader.test" })
    )
    expect(await written()).toEqual([])
  })

  it("is refused from a terminal: no Origin, no session", async () => {
    await expectTurnedAway(await command())
    await expectTurnedAway(await command({ "user-agent": "curl/8.5.0" }))
    expect(await written()).toEqual([])
  })

  it("is refused from another site without a session, as a stranger first", async () => {
    await expectTurnedAway(await command({ "sec-fetch-site": "cross-site" }))
    expect(await written()).toEqual([])
  })

  it("is carried out from the owner's page with their session", async () => {
    carry(await ownersSession())
    const response = await command(SAME_SITE)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      entry: { userId: "owner", command: STOP, outcome: { kind: "done" } },
    })
    expect(await written()).not.toEqual([])
  })

  it("is carried out from a terminal that carries the owner's session", async () => {
    carry(await ownersSession())
    expect((await command()).status).toBe(200)
  })

  it("is still refused from another site, even with the owner's session", async () => {
    carry(await ownersSession())
    const elsewhere: Record<string, string>[] = [
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
      { origin: "https://elsewhere.test", host: "ktrader.test" },
      { origin: "null", host: "ktrader.test" },
    ]
    for (const headers of elsewhere) {
      const response = await command(headers)
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ reason: "other_site" })
    }
    expect(getViewer).not.toHaveBeenCalled()
    expect(await written()).toEqual([])
  })
})

describe("a change of the settings, with the lock on", () => {
  it("is refused from another site, even with the owner's session", async () => {
    carry(await ownersSession())
    const response = await postSettings(
      post(
        "/api/settings",
        { values: { risk: 500 } },
        { "sec-fetch-site": "cross-site" }
      )
    )
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ reason: "other_site" })
    expect(getViewer).not.toHaveBeenCalled()
    expect(getDb).not.toHaveBeenCalled()
  })
})

describe("the jobs' health, with the lock on", () => {
  it("answers a monitor that sends the jobs' secret", async () => {
    carry(null, `Bearer ${MADE_UP_JOB_SECRET}`)
    // 503 is its answer while no file storage is connected, as here.
    expect((await getJobs()).status).toBe(503)
  })

  it("answers the owner", async () => {
    carry(await ownersSession())
    const response = await getJobs()
    // The health itself, not the sentence of a store that broke.
    expect(await response.json()).toMatchObject({ ok: false, jobs: {} })
  })

  it("refuses a wrong secret", async () => {
    carry(null, "Bearer wrong")
    await expectTurnedAway(await getJobs())
  })
})

describe("the recorder's health, with the lock on", () => {
  it("answers a monitor that sends the jobs' secret", async () => {
    carry(null, `Bearer ${MADE_UP_JOB_SECRET}`)
    expect((await getHealth()).status).toBe(200)
  })

  it("answers the owner", async () => {
    carry(await ownersSession())
    expect((await getHealth()).status).toBe(200)
  })

  it("refuses a wrong secret, and any secret when none is set", async () => {
    carry(null, "Bearer wrong")
    await expectTurnedAway(await getHealth())
    vi.stubEnv("CRON_SECRET", "")
    carry(null, "Bearer ")
    await expectTurnedAway(await getHealth())
  })
})

describe("with a key that cannot be used", () => {
  beforeEach(() => {
    // Too short to be a key. That shuts the app as a production build without one is shut.
    vi.stubEnv("OWNER_ACCESS_KEY", "too-short-to-be-a-key")
  })

  it.each(ROUTES)(
    "%s refuses everybody and names the setting",
    async (_, ask) => {
      carry(await ownersSession(), `Bearer ${OTHER_MADE_UP_KEY}`)
      const response = await ask()
      const copy = response.clone()
      await expectTurnedAway(response, "locked")
      expect(await copy.text()).toContain("OWNER_ACCESS_KEY")
    }
  )

  it("still shows the recorder's health to the jobs' secret, as the jobs still run", async () => {
    carry(null, `Bearer ${MADE_UP_JOB_SECRET}`)
    expect((await getHealth()).status).toBe(200)
  })
})

describe("without a lock, on a developer's machine", () => {
  beforeEach(() => {
    vi.stubEnv("OWNER_ACCESS_KEY", "")
    cookies.mockReset().mockRejectedValue(new Error("No cookie is read here."))
    headers.mockReset().mockRejectedValue(new Error("No header is read here."))
  })

  it("answers as before, and takes a command from a terminal", async () => {
    expect((await getBot()).status).toBe(200)
    expect((await getSession()).status).toBe(200)
    const response = await postCommand(post("/api/bot/commands", STOP))
    expect(response.status).toBe(200)
  })
})
